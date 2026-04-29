import { isRelevantJob } from "../keywords";
import { detectCategory } from "../detectCategory";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import {
  inferWorkModeFromText,
  workModeFromHigherEdJobs,
} from "../workMode";
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// HigherEdJobs (https://www.higheredjobs.com) is the canonical higher-ed
// faculty aggregator. The search result page (.../faculty/search.cfm?...)
// is a JS-rendered shell that POSTs to a JSON endpoint to load listings.
// We bypass the shell and call that endpoint directly — much simpler than
// running Playwright and gets us structured data we'd otherwise have to
// parse out of HTML.
//
// Endpoint:
//   POST https://www.higheredjobs.com/assets/api/searchResults.cfc
//   form-encoded body: method=getResults&JobCatCodeList=<id>&sortBy=0&AllCatsReturned=true
//   Optional filters that mirror the search.cfm query string:
//     filterPositionType=1   (full-time only — ignored server-side; client filters)
//     filterInstStateCode=CA (state code restriction)
//
// Response shape (subset we use):
//   {
//     success: 1,
//     data: {
//       ARYSEARCHJOBS: [
//         { JobCode, JobTitle, InstName, InstCity, InstStateCode,
//           DatePosted (ISO), JobCatDesc, Salary, ApplyByDate?, ... }
//       ]
//     }
//   }
//
// Detail URL format (per the front-end JS):
//   https://www.higheredjobs.com/details.cfm?JobCode={JobCode}&Title={url-encoded title}

const HEJ_HOST_RE = /(^|\.)higheredjobs\.com$/i;
const SEARCH_ENDPOINT =
  "https://www.higheredjobs.com/assets/api/searchResults.cfc";
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0";

// Title strings come back HTML-escaped (e.g. "3D Animation &amp; Game Design").
// The dataset is small enough that a hand-rolled decoder is sufficient and
// avoids pulling in `he` or another dep just for this.
function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#8211;/g, "–")
    .replace(/&#8212;/g, "—")
    .replace(/&#8217;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"');
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Pull the JobCat number out of the URL's query string. The sheet stores
// pre-filtered URLs like
//   https://www.higheredjobs.com/faculty/search.cfm?JobCat=230&CatName=Digital+Arts
// We rely on JobCat to scope the API call. Without it we'd be asking the
// API for the entire site, which is too noisy to be useful.
function parseJobCat(url: string): number | null {
  try {
    const u = new URL(url);
    const raw = u.searchParams.get("JobCat");
    if (!raw) return null;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function parseStateFilter(url: string): string | null {
  try {
    const u = new URL(url);
    return u.searchParams.get("filterInstStateCode") || null;
  } catch {
    return null;
  }
}

type HejJob = {
  JobCode: number;
  JobTitle: string;
  InstName: string;
  InstCity?: string;
  InstStateCode?: string;
  DatePosted?: string; // ISO 8601
  JobCatDesc?: string;
  Salary?: string;
  ApplyByDate?: string; // ISO 8601
  RemoteType?: number;
};

type HejResponse = {
  success: number;
  data?: { ARYSEARCHJOBS?: HejJob[] };
};

async function postSearch(jobCat: number): Promise<HejJob[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const body = new URLSearchParams({
      method: "getResults",
      JobCatCodeList: String(jobCat),
      sortBy: "0",
      AllCatsReturned: "true",
    });
    const res = await fetch(SEARCH_ENDPOINT, {
      method: "POST",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain, */*",
        "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: `https://www.higheredjobs.com/faculty/search.cfm?JobCat=${jobCat}`,
      },
      body: body.toString(),
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(`[higheredjobs] search HTTP ${res.status} JobCat=${jobCat}`);
      return [];
    }
    const data = (await res.json()) as HejResponse;
    if (data.success !== 1) {
      console.warn(`[higheredjobs] search returned success!=1 JobCat=${jobCat}`);
      return [];
    }
    return data.data?.ARYSEARCHJOBS ?? [];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[higheredjobs] search failed JobCat=${jobCat}: ${msg}`);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function buildDetailUrl(job: HejJob): string {
  return `https://www.higheredjobs.com/details.cfm?JobCode=${job.JobCode}&Title=${encodeURIComponent(job.JobTitle)}`;
}

// "2026-04-23T16:46:02.333Z" → "2026-04-23"; null on parse trouble.
function isoToDate(s: string | undefined): string | null {
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function buildLocation(job: HejJob): string {
  const parts: string[] = [];
  if (job.InstCity) parts.push(job.InstCity);
  if (job.InstStateCode) parts.push(job.InstStateCode);
  return parts.join(", ");
}

async function fetchHigherEdJobs(
  url: string,
  sourceName: string
): Promise<AggregatorParserResult> {
  const jobCat = parseJobCat(url);
  if (!jobCat) {
    console.warn(
      `[higheredjobs] no JobCat in URL — refusing to scrape unscoped: ${url}`
    );
    return { jobs: [], candidateCount: 0 };
  }

  const stateFilter = parseStateFilter(url); // optional client-side filter
  const raw = await postSearch(jobCat);

  const byKey = new Map<string, AggregatorJob>();
  let candidateCount = 0;

  for (const r of raw) {
    candidateCount++;

    const rawTitle = decodeHtmlEntities(normalizeWhitespace(r.JobTitle || ""));
    if (!rawTitle) continue;

    // Optional state filter — JobCat=230 returns all of US, and the user
    // sometimes prefers to scope to CA via the URL.
    if (stateFilter && r.InstStateCode !== stateFilter) continue;

    const institution = decodeHtmlEntities(
      normalizeWhitespace(r.InstName || "")
    );
    const location = buildLocation(r);

    // The JobCat=230 (Digital Arts) category is already pretty tight, but
    // it does sweep in pure visual-art and ceramics adjuncts. Run our
    // existing keyword filter against the title + institution + category
    // to drop the obvious off-topic ones; the LLM second pass will catch
    // the subtle cases.
    const haystack = `${rawTitle} ${institution} ${r.JobCatDesc ?? ""}`;
    if (!isRelevantJob(haystack)) continue;

    const detailUrl = buildDetailUrl(r);
    const title = truncate(rawTitle, 200);
    const id = dedupKey(institution, title, detailUrl);
    if (byKey.has(id)) continue;

    // Combine API and title signals. HEJ's RemoteType=1 ("onsite") is
    // the dominant value and seems to be the default/unset state, not
    // a strong "definitely onsite" claim. So when the title carries
    // explicit remote/hybrid markers like "(Online/Remote)" or
    // "Asynchronous", we trust the title; otherwise the API wins.
    const apiMode = workModeFromHigherEdJobs(r.RemoteType);
    const titleMode = inferWorkModeFromText(rawTitle);
    const workMode =
      titleMode === "remote" || titleMode === "hybrid"
        ? titleMode
        : (apiMode ?? titleMode);

    byKey.set(id, {
      id,
      title,
      url: detailUrl,
      source: sourceName,
      institution,
      location,
      datePosted: isoToDate(r.DatePosted),
      category: r.JobCatDesc ?? detectCategory(rawTitle),
      salary: r.Salary?.trim() ? r.Salary : null,
      applyByDate: isoToDate(r.ApplyByDate),
      workMode,
    });
  }

  return { jobs: [...byKey.values()], candidateCount };
}

export const higherEdJobsParser: AggregatorParserConfig = {
  name: "HigherEdJobs",
  test: (url) => HEJ_HOST_RE.test(safeHost(url)),
  fetchJobs: fetchHigherEdJobs,
};
