import * as cheerio from "cheerio";
import type { Job, ParserConfig, ParserResult } from "../types";
import { isRelevantJob } from "../keywords";
import { detectCategory } from "../detectCategory";
import { extractDate } from "../extractDate";
import {
  dedupKey,
  displayTitle,
  normalizeWhitespace,
  toAbsoluteUrl,
  truncate,
} from "../normalize";

// PageUp hosts careers sites for many universities at careers.pageuppeople.com
// under path segments like {tenant}/{sub}/{lang}/filter/... The default
// /filter/ listing only returns the ~40 most recently-updated postings,
// which means older tenure-track roles drop off the first page and become
// invisible even though they're still open. See CSU East Bay job 549632
// (Assistant Professor of Art and Design, Graphic Design + Interaction
// Design) which was live for months but scraper-invisible.
//
// PageUp's ?search-keyword= filter is fuzzy — returns any job with metadata
// vaguely matching the term — so we fan out a small set of targeted
// searches and dedupe by job ID, then run everything through the shared
// isRelevantJob() filter. Each PageUp school costs ~8 HTTP requests on a
// cold cache; results are cached for 6 hours alongside the rest.

const PAGEUP_HOST_RE = /(^|\.)pageuppeople\.com$/i;
const FETCH_TIMEOUT_MS = 10_000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36 FacultyJobTracker/1.0";

// Deliberately small list. Each term matches broadly on PageUp's side, so
// we get good coverage without hammering the site. An empty term gets the
// default recent-jobs listing, covering anything posted in the last ~month.
const PAGEUP_SEARCH_TERMS = [
  "",           // default listing — catches the most recent postings
  "interaction",
  "ux",
  "experience",
  "media",
  "game",
  "digital",
  "hci",
];

type PageUpUrlParts = {
  host: string;       // e.g. "careers.pageuppeople.com"
  pathPrefix: string; // e.g. "/873/eb/en-us"
  landingUrl: string; // original URL, used as Referer
};

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Extract the tenant/sub/lang prefix from a PageUp URL. Examples:
//   https://careers.pageuppeople.com/873/eb/en-us/filter/?... -> "/873/eb/en-us"
//   https://careers.pageuppeople.com/530/cc/en-us/listing/    -> "/530/cc/en-us"
function parsePageUpUrl(url: string): PageUpUrlParts | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!PAGEUP_HOST_RE.test(u.hostname.toLowerCase())) return null;

  const segs = u.pathname.split("/").filter(Boolean);
  // Expect at least [tenant, sub, lang] before /filter/ or /listing/
  if (segs.length < 3) return null;
  const pathPrefix = "/" + segs.slice(0, 3).join("/");
  return {
    host: u.hostname.toLowerCase(),
    pathPrefix,
    landingUrl: url,
  };
}

async function fetchHtml(url: string, referer: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml",
        "Referer": referer,
      },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// PageUp job URLs: "/873/eb/en-us/job/NNNNN/slug" → "NNNNN"
function extractJobId(href: string): string | null {
  const m = href.match(/\/job\/(\d+)\//);
  return m ? m[1] : null;
}

async function fetchPageUpJobs(url: string): Promise<ParserResult> {
  const parts = parsePageUpUrl(url);
  if (!parts) return { jobs: [], candidateCount: 0 };

  const byJobId = new Map<string, Job>();
  let candidateCount = 0;

  for (const term of PAGEUP_SEARCH_TERMS) {
    const searchUrl = `https://${parts.host}${parts.pathPrefix}/filter/?search-keyword=${encodeURIComponent(term)}`;

    let html: string;
    try {
      html = await fetchHtml(searchUrl, parts.landingUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[pageup] search "${term || "(empty)"}" on ${parts.pathPrefix} failed: ${msg}`
      );
      continue;
    }

    const $ = cheerio.load(html);
    const anchors = $('a[href*="/job/"]');
    candidateCount += anchors.length;

    anchors.each((_, el) => {
      const $a = $(el);
      const href = $a.attr("href") || "";
      const anchorText = normalizeWhitespace($a.text());
      if (!anchorText) return;

      const jobId = extractJobId(href);
      if (!jobId || byJobId.has(jobId)) return;

      const absolute = toAbsoluteUrl(`https://${parts.host}`, href);
      if (!absolute) return;

      const $parent = $a
        .closest("article, li, tr, .job, .listing, .posting, div")
        .first();
      const nearText = normalizeWhitespace(($parent.text() || "").slice(0, 600));
      const combined = `${anchorText} ${nearText}`;

      // Shared relevance gate: must carry both a field keyword AND a role
      // noun (enforced by isRelevantJob post-noise-reduction change).
      if (!isRelevantJob(combined)) return;

      const title = truncate(displayTitle(anchorText), 160);
      const category = detectCategory(combined);
      const datePosted = extractDate(nearText);

      // Outer dispatcher rekeys with institution before caching.
      byJobId.set(jobId, {
        id: jobId,
        title,
        url: absolute,
        datePosted,
        category,
      });
    });
  }

  return { jobs: [...byJobId.values()], candidateCount };
}

export const pageupParser: ParserConfig = {
  name: "pageup",
  test: (url) => PAGEUP_HOST_RE.test(safeHost(url)),
  fetchJobs: fetchPageUpJobs,
};
