import * as cheerio from "cheerio";
import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import { inferWorkModeFromText } from "../workMode";
import type {
  AggregatorJob,
  AggregatorFetchOptions,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// CAA Career Center (https://careercenter.collegeart.org) is the College
// Art Association's job board. Same Naylor BTI platform as HERC, same
// selectors. Listings are publicly browsable — login is NOT required to
// see jobs (we verified this by curling /jobs unauthenticated and getting
// 25 cards back).
//
// The sheet has username + password in cols G/H, but CAA's login redirects
// to a separate SSO domain (account.collegeart.org) which would require
// an OAuth-style multi-redirect handshake to automate. Since none of the
// listing fields we care about are member-gated, we skip login and scrape
// anonymously. If a future need arises (saved-search alerts, member-only
// filters), the auth path can be added — but the listing scrape works
// without it today.
//
// CAA's board is small (~175 jobs across 7 pages) and curated for the
// art/design world. It's NOT search-driven the way HERC is — most jobs
// here are studio art / art history. We pull all pages and let the regex
// filter narrow to design-relevant.
//
// Markup mirrors HERC exactly:
//   <div class="card position-relative">
//     <div class="card-body bti-job-search-row" data-job="22227804">
//       .card-title a   → title + relative href to /jobs/<id>/<slug>
//       .card-subtitle  → institution / employer
//       .card-text      → location ("City, State")

const CAA_HOSTS = new Set(["careercenter.collegeart.org"]);
const ORIGIN = "https://careercenter.collegeart.org";
const SEARCH_URL = `${ORIGIN}/jobs`;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGES = 10; // safety cap; 7-8 pages is the typical board size
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0";

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

async function fetchPage(page: number): Promise<string | null> {
  const url = page > 1 ? `${SEARCH_URL}?page=${page}` : SEARCH_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
      },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(`[caa] HTTP ${res.status} page=${page}`);
      return null;
    }
    return await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[caa] fetch failed page=${page}: ${msg}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type ParsedListing = {
  jobId: string;
  title: string;
  url: string;
  institution: string;
  location: string;
};

function parseListings(html: string): ParsedListing[] {
  const $ = cheerio.load(html);
  const out: ParsedListing[] = [];
  $(".bti-job-search-row").each((_, el) => {
    const $el = $(el);
    const jobId = ($el.attr("data-job") || "").trim();
    const $titleLink = $el.find(".card-title a").first();
    const title = normalizeWhitespace($titleLink.text());
    let href = ($titleLink.attr("href") || "").trim();
    if (!title || !href) return;
    if (href.startsWith("/")) href = `${ORIGIN}${href}`;
    const institution = normalizeWhitespace(
      $el.find(".card-subtitle").first().text()
    );
    const location = normalizeWhitespace(
      $el.find(".card-text").first().text()
    );
    out.push({ jobId, title, url: href, institution, location });
  });
  return out;
}

async function fetchCaaJobs(
  _url: string,
  sourceName: string,
  // Credentials accepted for symmetry with the framework but ignored —
  // see comment at top of file for why CAA is scraped anonymously.
  _options?: AggregatorFetchOptions
): Promise<AggregatorParserResult> {
  const byKey = new Map<string, AggregatorJob>();
  let candidateCount = 0;

  for (let page = 1; page <= MAX_PAGES; page++) {
    const html = await fetchPage(page);
    if (!html) break;
    const listings = parseListings(html);
    if (listings.length === 0) break;
    candidateCount += listings.length;

    for (const r of listings) {
      const haystack = `${r.title} ${r.institution}`;
      if (!isRelevantJob(haystack)) continue;

      const title = truncate(r.title, 200);
      const id = dedupKey(r.institution, title, r.url);
      if (byKey.has(id)) continue;

      byKey.set(id, {
        id,
        title,
        url: r.url,
        source: sourceName,
        institution: r.institution,
        location: r.location,
        datePosted: null,
        category: null,
        salary: null,
        applyByDate: null,
        workMode: inferWorkModeFromText(title),
      });
    }
  }

  return { jobs: [...byKey.values()], candidateCount };
}

export const caaParser: AggregatorParserConfig = {
  name: "College Art Association Career Center",
  test: (url) => CAA_HOSTS.has(safeHost(url)),
  fetchJobs: fetchCaaJobs,
};
