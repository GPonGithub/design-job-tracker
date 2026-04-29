import * as cheerio from "cheerio";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";

// Hard negatives mirrored from src/lib/scraper/keywords.ts but applied as
// a single regex for speed. The full keyword filter is too strict for
// TEA's curated board, but we still want to drop sales/HR/fab roles.
const HARD_NEGATIVE_RE =
  /\b(sales\s+(designer|engineer)|business\s+development|account\s+(executive|manager)|marketing\s+(manager|designer)|people\s+operations|talent\s+acquisition|receptionist|office\s+manager|bookkeeper|operations\s+manager|fabricator|shop\s+technician|production\s+manager|exhibit\s+production\s+manager|welder|metalworker|carpenter|solutions\s+architect)\b/i;
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// TEA Job Board — Themed Entertainment Association
// https://www.teaconnect.org/jobs
//
// Drupal-based site. Each listing renders as a `.views-row` with these
// fields (`.views-field-*`):
//   field-logo, field-post (date), title (job title + link), field-summary,
//   field-job-type, field-job-location, view-node (more-info button)
//
// **Limitation**: there's no separate "company" field on the listing —
// the employer is named inside the summary text. We do a best-effort
// extraction from the first sentence ("Since YYYY, Liseberg has been..."
// → "Liseberg") and fall back to an empty institution when that fails.
// User can click through to the detail page for the full picture.

const FETCH_TIMEOUT_MS = 12_000;

function isTeaUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)teaconnect\.org$/i.test(u.hostname);
  } catch {
    return false;
  }
}

// Best-effort: pull the employer from the opening of the summary text.
function extractCompanyFromSummary(summary: string): string {
  const t = (summary || "").trim();
  if (!t) return "";
  // "Since YYYY, Liseberg has been..." or "Founded in YYYY, Acme is..."
  let m = t.match(
    /^(?:Since|Founded in|Established in)\s+\d{4}\s*,?\s+([A-Z][a-zA-Z0-9&'’\- ]{1,60}?)\s+(?:is|has|was|will|have|brings|operates)/
  );
  if (m && m[1]) return m[1].trim();
  // "Acme Studios is the leading..." (proper-noun start)
  m = t.match(
    /^([A-Z][a-zA-Z0-9&'’\- ]{1,60}?)\s+(?:is|are)\s+(?:a|an|the|hiring|seeking|looking)/
  );
  if (m && m[1]) return m[1].trim();
  // "About Acme: We are..."
  m = t.match(/^About\s+([A-Z][a-zA-Z0-9&'’\- ]{1,60}?)[:.]/);
  if (m && m[1]) return m[1].trim();
  return "";
}

// TEA dates are in "DD Mon YYYY" form: "24 Mar 2026".
function parsePostedDate(text: string): string | null {
  const t = (text || "").trim();
  if (!t) return null;
  const m = t.match(
    /^(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+(\d{4})$/i
  );
  if (!m) return null;
  const months: Record<string, number> = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
  };
  const day = parseInt(m[1], 10);
  const monthIdx = months[m[2].toLowerCase()];
  const year = parseInt(m[3], 10);
  if (isNaN(day) || monthIdx === undefined || isNaN(year)) return null;
  return `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

async function fetchJobsPage(baseUrl: string): Promise<string | null> {
  const u = new URL(baseUrl);
  u.pathname = "/jobs";
  try {
    const res = await fetch(u.toString(), {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(`[tea] /jobs returned HTTP ${res.status}`);
      return null;
    }
    return await res.text();
  } catch (e) {
    console.warn(
      `[tea] fetch failed:`,
      e instanceof Error ? e.message : String(e)
    );
    return null;
  }
}

export async function fetchTeaJobs(
  url: string,
  sourceName: string
): Promise<AggregatorParserResult> {
  const html = await fetchJobsPage(url);
  if (!html) return { jobs: [], candidateCount: 0 };

  const $ = cheerio.load(html);
  const jobs: AggregatorJob[] = [];
  const seenIds = new Set<string>();
  let raw = 0;

  // Each listing is a .views-row inside the jobs view container.
  $(".view-jobs .views-row").each((_, el) => {
    raw++;
    const $row = $(el);

    const $titleLink = $row.find(".views-field-title a").first();
    const titleText = normalizeWhitespace($titleLink.text());
    const hrefRaw = $titleLink.attr("href") || "";
    if (!titleText || !hrefRaw) return;

    const href = hrefRaw.trim();
    const absoluteUrl = href.startsWith("http")
      ? href
      : `https://www.teaconnect.org${href.startsWith("/") ? "" : "/"}${href}`;

    const location = normalizeWhitespace(
      $row.find(".views-field-field-job-location").first().text()
    );
    const summary = normalizeWhitespace(
      $row.find(".views-field-field-summary").first().text()
    );
    const company = extractCompanyFromSummary(summary);
    const datePosted = parsePostedDate(
      normalizeWhitespace($row.find(".views-field-field-post").first().text())
    );

    // No keyword gate for TEA. The board is small (~10 jobs) and
    // pre-curated by TEA membership — every posting is at a themed-
    // entertainment / experiential / immersive company by definition.
    // Titles often use vocabulary our keyword list doesn't know
    // ("Experience Consultant", "New Business Director", "Project
    // Management Lecturer in Themed Experience Creative") so a strict
    // regex would over-prune. The LLM second pass disambiguates.
    // Still drop hard-negative roles though — sales / fab / admin.
    if (HARD_NEGATIVE_RE.test(titleText.toLowerCase())) return;

    const id = dedupKey(company || sourceName, titleText, absoluteUrl);
    if (seenIds.has(id)) return;
    seenIds.add(id);

    jobs.push({
      id,
      title: truncate(titleText, 160),
      url: absoluteUrl,
      source: sourceName,
      institution: company ? truncate(company, 100) : "(see posting)",
      location: truncate(location, 100),
      datePosted,
      category: null,
      salary: null,
      applyByDate: null,
    });
  });

  return { jobs, candidateCount: raw };
}

export const teaParser: AggregatorParserConfig = {
  name: "TEA Job Board",
  test: isTeaUrl,
  fetchJobs: fetchTeaJobs,
};
