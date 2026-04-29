import * as cheerio from "cheerio";
import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// AAM JobHQ — American Alliance of Museums career board, hosted on the
// Naylor BTI (careerwebsite.com) platform. URL: https://aam-us-jobs.careerwebsite.com
//
// Each posting is structured roughly as:
//   <div role="button" id="{Slug}-at-{Company}">
//     <input name="job_Position" value="..." />
//     <input name="job_company" value="..." />
//     <input name="job_Location" value="..." />
//     <div class="job-title"><a href="/job/{slug}/{id}/">Exhibition Designer</a></div>
//     <div class="job-company-row">Frist Art Museum</div>
//     <div class="job-location">Nashville, Tennessee, United States
//       <span class="workplace-location">(on-site)</span>
//     </div>
//     <div class="job-posted-date">12 days ago</div>
//   </div>
//
// **Pagination limitation**: 105 total jobs at time of writing, but the
// /job/search/ page only renders the first 25 in static HTML. Pagination
// is AJAX-only via setPagination(N) → searchJobs(N) → POST. URL query
// params (?page=N / ?p=N / ?start=N) are ignored. So we capture the
// most recent 25-30 — biased toward latest postings, which is what the
// user actually wants. Full coverage would need Playwright.

const FETCH_TIMEOUT_MS = 12_000;

function isAamUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /aam-us-jobs\.careerwebsite\.com/i.test(u.hostname);
  } catch {
    return false;
  }
}

// AAM displays relative dates like "12 days ago", "1 month ago", "Yesterday".
function parsePostedDate(text: string): string | null {
  const t = (text || "").toLowerCase().trim();
  if (!t) return null;
  const now = Date.now();
  const day = 1000 * 60 * 60 * 24;

  if (t === "today") return new Date(now).toISOString().slice(0, 10);
  if (t === "yesterday") return new Date(now - day).toISOString().slice(0, 10);

  const m = t.match(/^(\d+)\s+(day|week|month|year)s?\s+ago$/);
  if (m) {
    const n = parseInt(m[1], 10);
    const mult = m[2] === "day" ? 1 : m[2] === "week" ? 7 : m[2] === "month" ? 30 : 365;
    return new Date(now - n * mult * day).toISOString().slice(0, 10);
  }
  return null;
}

// AAM's workplace-location text is "(on-site)" / "(remote)" / "(hybrid)".
function parseWorkMode(
  text: string
): "remote" | "hybrid" | "onsite" | undefined {
  const t = (text || "").toLowerCase();
  if (/\(\s*remote\s*\)/.test(t)) return "remote";
  if (/\(\s*hybrid\s*\)/.test(t)) return "hybrid";
  if (/\(\s*on[\s-]*site\s*\)/.test(t)) return "onsite";
  return undefined;
}

async function fetchSearchPage(baseUrl: string): Promise<string | null> {
  const u = new URL(baseUrl);
  u.pathname = "/job/search/";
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
      console.warn(`[aam] /job/search/ returned HTTP ${res.status}`);
      return null;
    }
    return await res.text();
  } catch (e) {
    console.warn(
      `[aam] fetch failed:`,
      e instanceof Error ? e.message : String(e)
    );
    return null;
  }
}

export async function fetchAamJobs(
  url: string,
  sourceName: string
): Promise<AggregatorParserResult> {
  const html = await fetchSearchPage(url);
  if (!html) return { jobs: [], candidateCount: 0 };

  const $ = cheerio.load(html);
  const jobs: AggregatorJob[] = [];
  const seenIds = new Set<string>();
  let raw = 0;

  // Each job's title link tells us where the listing lives. Walk to its
  // ancestors for sibling fields.
  $("div.job-title a[href*='/job/']").each((_, el) => {
    const $a = $(el);
    const href = $a.attr("href") || "";
    if (!href || /\/(search|alerts)\//.test(href)) return;
    raw++;

    const absoluteUrl = href.startsWith("http")
      ? href
      : `https://aam-us-jobs.careerwebsite.com${href.startsWith("/") ? "" : "/"}${href}`;

    // Walk up to the surrounding job container — usually a div with
    // role="button" or .job-results-row. The hidden inputs are right
    // there, which give us the cleanest values.
    const $row = $a.closest("[role='button'], .job-results-row");
    const scope = $row.length ? $row : $a.parent().parent().parent();

    // Prefer hidden-input values when present — Naylor BTI populates them
    // for analytics tracking and they're already cleaned.
    const titleFromInput = scope.find("input[name='job_Position']").val();
    const companyFromInput = scope.find("input[name='job_company']").val();
    const locationFromInput = scope.find("input[name='job_Location']").val();

    const title = normalizeWhitespace(
      (typeof titleFromInput === "string" && titleFromInput) || $a.text()
    );
    const company = normalizeWhitespace(
      (typeof companyFromInput === "string" && companyFromInput) ||
        scope.find(".job-company-row").first().text()
    );
    const location = normalizeWhitespace(
      (typeof locationFromInput === "string" && locationFromInput) ||
        scope.find(".job-location").first().text().replace(/\([^)]*\)/g, "")
    );
    const workMode = parseWorkMode(
      scope.find(".workplace-location").first().text() ||
        scope.find(".job-location").first().text()
    );
    const datePosted = parsePostedDate(
      scope.find(".job-posted-date").first().text()
    );

    if (!title || !company) return;

    // Relevance gate
    const haystack = `${title} ${company}`;
    if (!isRelevantJob(haystack)) return;

    const id = dedupKey(company, title, absoluteUrl);
    if (seenIds.has(id)) return;
    seenIds.add(id);

    jobs.push({
      id,
      title: truncate(title, 160),
      url: absoluteUrl,
      source: sourceName,
      institution: truncate(company, 100),
      location: truncate(location, 100),
      datePosted,
      category: null,
      salary: null,
      applyByDate: null,
      workMode,
    });
  });

  return { jobs, candidateCount: raw };
}

export const aamParser: AggregatorParserConfig = {
  name: "AAM JobHQ",
  test: isAamUrl,
  fetchJobs: fetchAamJobs,
};
