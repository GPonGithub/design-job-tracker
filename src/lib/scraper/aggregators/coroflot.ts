import * as cheerio from "cheerio";
import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// Coroflot — design-specific job board (industrial / interaction /
// exhibition / brand). Listings live at https://www.coroflot.com/design-jobs
// with pagination via ?page_number=N. As of 2026-04-28 the site has
// ~74 jobs total across 3 pages (25, 25, 24). No login required.
//
// Each posting on the page is structured like:
//   <li data-c-asset-id="<id>">
//     <a href="/design-jobs/<slug>" data-job-id="<id>">
//       <div class="logo_block">...</div>
//       <div class="inner_full_wrap">
//         <em class="new">New</em>      ← or <em>Apr 24</em>
//         <div class="details">
//           <div class="company_name">VCNY Home</div>
//           <div class="job_title">Technical Designer</div>
//         </div>
//         <span class="loc">North Bergen, NJ</span>
//       </div>
//     </a>
//   </li>
//
// We fetch up to MAX_PAGES, stop early when a page returns 0 listings,
// then run each title through the regex relevance filter. The route's
// optional LLM pass picks up from there.

const MAX_PAGES = 6; // generous ceiling; site is currently 3 pages
const FETCH_TIMEOUT_MS = 12_000;

// Match coroflot.com/design-jobs (with optional query string).
function isCoroflotUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)coroflot\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

// Parse Coroflot's date badges: "New", "Apr 24", "yesterday", etc.
// Returns ISO YYYY-MM-DD string or null.
function parsePostedBadge(text: string): string | null {
  const t = text.toLowerCase().trim();
  if (!t) return null;
  if (t === "new") {
    // Treat "New" as today.
    const d = new Date();
    return d.toISOString().slice(0, 10);
  }
  // "Apr 24" — month abbreviation + day
  const m = t.match(
    /^(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(\d{1,2})$/i
  );
  if (m) {
    const months: Record<string, number> = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
    };
    const monthIdx = months[m[1].toLowerCase()];
    const day = parseInt(m[2], 10);
    if (monthIdx === undefined || isNaN(day)) return null;
    const now = new Date();
    let year = now.getFullYear();
    // If the date would be in the future, assume previous year.
    const candidate = new Date(year, monthIdx, day);
    if (candidate.getTime() > now.getTime() + 1000 * 60 * 60 * 24 * 2) {
      year -= 1;
    }
    const iso = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return iso;
  }
  return null;
}

async function fetchPage(
  baseUrl: string,
  pageNumber: number
): Promise<string | null> {
  const u = new URL(baseUrl);
  // Always hit /design-jobs regardless of what the sheet sent us; Coroflot
  // 301s /jobs to /design-jobs and we want to bypass that round-trip.
  u.pathname = "/design-jobs";
  if (pageNumber > 1) u.searchParams.set("page_number", String(pageNumber));
  else u.searchParams.delete("page_number");

  try {
    const res = await fetch(u.toString(), {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(
        `[coroflot] page ${pageNumber} returned HTTP ${res.status}`
      );
      return null;
    }
    return await res.text();
  } catch (e) {
    console.warn(
      `[coroflot] page ${pageNumber} fetch failed:`,
      e instanceof Error ? e.message : String(e)
    );
    return null;
  }
}

function extractFromPage(
  html: string,
  source: string
): { jobs: AggregatorJob[]; raw: number } {
  const $ = cheerio.load(html);
  const jobs: AggregatorJob[] = [];
  let raw = 0;

  // Each posting is an <a data-job-id="..."> inside a <li>.
  $("a[data-job-id]").each((_, el) => {
    raw++;
    const $a = $(el);
    const url = $a.attr("href") || "";
    if (!url) return;
    const absoluteUrl = url.startsWith("http")
      ? url
      : `https://www.coroflot.com${url.startsWith("/") ? "" : "/"}${url}`;

    const title = normalizeWhitespace($a.find(".job_title").first().text());
    const institution = normalizeWhitespace(
      $a.find(".company_name").first().text()
    );
    const location = normalizeWhitespace($a.find(".loc").first().text());
    const badge = normalizeWhitespace($a.find("em").first().text());
    const datePosted = parsePostedBadge(badge);

    if (!title || !institution) return;

    // Relevance gate: keyword filter against title + institution
    // (institution context helps when a company explicitly says
    // "Exhibition Designer" only in their name).
    const haystack = `${title} ${institution}`;
    if (!isRelevantJob(haystack)) return;

    const id = dedupKey(institution, title, absoluteUrl);
    jobs.push({
      id,
      title: truncate(title, 160),
      url: absoluteUrl,
      source,
      institution: truncate(institution, 100),
      location: truncate(location, 100),
      datePosted,
      category: null,
      salary: null,
      applyByDate: null,
    });
  });

  return { jobs, raw };
}

export async function fetchCoroflotJobs(
  url: string,
  sourceName: string
): Promise<AggregatorParserResult> {
  const allJobs: AggregatorJob[] = [];
  let totalRaw = 0;
  const seenIds = new Set<string>();

  for (let page = 1; page <= MAX_PAGES; page++) {
    const html = await fetchPage(url, page);
    if (!html) break;
    const { jobs, raw } = extractFromPage(html, sourceName);
    if (raw === 0) break; // empty page — past the end
    totalRaw += raw;
    for (const j of jobs) {
      if (seenIds.has(j.id)) continue;
      seenIds.add(j.id);
      allJobs.push(j);
    }
  }

  return { jobs: allJobs, candidateCount: totalRaw };
}

export const coroflotParser: AggregatorParserConfig = {
  name: "Coroflot",
  test: isCoroflotUrl,
  fetchJobs: fetchCoroflotJobs,
};
