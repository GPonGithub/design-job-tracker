import * as cheerio from "cheerio";
import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// Dribbble Jobs (dribbble.com/jobs) — designer-community job board.
// Listings are server-rendered in the HTML. Pagination via ?page=N.
//
// Each posting is structured as:
//   <li class="job-list-item ...">
//     <a class="job-link" href="/jobs/<id>-<slug>?source=index"></a>
//     <span class="job-board-job-company">Lotum</span>
//     <h4 class="job-title job-board-job-title">Product Designer (UX/UI)</h4>
//     <div class="location-container">Bad Nauheim, Germany</div>
//     <div class="color-deep-blue-sea-light-40">Remote</div>   ← optional
//     ...
//   </li>
//
// Some listings appear duplicated in mobile + desktop layouts (same href,
// different .location-container) — we dedup by URL.

const MAX_PAGES = 5; // ~50 jobs per page; 5 pages caps it at 250 candidates
const FETCH_TIMEOUT_MS = 12_000;

function isDribbbleUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)dribbble\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

async function fetchPage(
  baseUrl: string,
  pageNumber: number
): Promise<string | null> {
  const u = new URL(baseUrl);
  u.pathname = "/jobs";
  if (pageNumber > 1) u.searchParams.set("page", String(pageNumber));
  else u.searchParams.delete("page");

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
      console.warn(`[dribbble] page ${pageNumber} returned HTTP ${res.status}`);
      return null;
    }
    return await res.text();
  } catch (e) {
    console.warn(
      `[dribbble] page ${pageNumber} fetch failed:`,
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
  const seenUrls = new Set<string>();
  let raw = 0;

  $("li.job-list-item").each((_, el) => {
    raw++;
    const $li = $(el);
    const hrefRaw = $li.find("a.job-link").first().attr("href") || "";
    if (!hrefRaw) return;
    // Strip ?source=index and other tracking params; keep the canonical job URL.
    const href = hrefRaw.split("?")[0];
    const absoluteUrl = href.startsWith("http")
      ? href
      : `https://dribbble.com${href.startsWith("/") ? "" : "/"}${href}`;
    if (seenUrls.has(absoluteUrl)) return;
    seenUrls.add(absoluteUrl);

    const title = normalizeWhitespace(
      $li.find("h4.job-board-job-title").first().text()
    );
    const company = normalizeWhitespace(
      $li.find(".job-board-job-company").first().text()
    );
    const locationRaw = normalizeWhitespace(
      $li.find(".location-container").first().text()
    );
    // Some listings have a separate "Remote" badge sibling.
    const remoteHint = $li
      .find(".job-details--mobile, .featured-job-details")
      .find(":contains('Remote')")
      .first()
      .text();
    const remoteInLocation = /\bremote\b/i.test(locationRaw);
    const remoteInHint = /\bremote\b/i.test(remoteHint || "");
    let location: string;
    if (!locationRaw && !remoteInHint) {
      location = "";
    } else if (remoteInLocation) {
      // Already says "Remote" — leave it alone.
      location = locationRaw;
    } else if (locationRaw && remoteInHint) {
      // City listed but a separate Remote tag suggests remote-friendly.
      location = `${locationRaw} (Remote)`;
    } else if (!locationRaw && remoteInHint) {
      location = "Remote";
    } else {
      location = locationRaw;
    }

    if (!title || !company) return;

    // Relevance gate
    const haystack = `${title} ${company}`;
    if (!isRelevantJob(haystack)) return;

    const id = dedupKey(company, title, absoluteUrl);
    jobs.push({
      id,
      title: truncate(title, 160),
      url: absoluteUrl,
      source,
      institution: truncate(company, 100),
      location: truncate(location, 100),
      datePosted: null,
      category: null,
      salary: null,
      applyByDate: null,
    });
  });

  return { jobs, raw };
}

export async function fetchDribbbleJobs(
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
    if (raw === 0) break;
    totalRaw += raw;
    for (const j of jobs) {
      if (seenIds.has(j.id)) continue;
      seenIds.add(j.id);
      allJobs.push(j);
    }
  }

  return { jobs: allJobs, candidateCount: totalRaw };
}

export const dribbbleParser: AggregatorParserConfig = {
  name: "Dribbble Jobs",
  test: isDribbbleUrl,
  fetchJobs: fetchDribbbleJobs,
};
