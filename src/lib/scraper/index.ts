import type { Job, ParserResult, ScrapeResult } from "./types";
import { detectParser, GENERIC_PARSER } from "./parserRegistry";
import { genericExtract } from "./generic";
import { getCached, setCached } from "./cache";
import { dedupKey } from "./normalize";
import { inferWorkModeFromText } from "./workMode";

export type { Job, ScrapeResult } from "./types";
// Back-compat alias for consumers that used the old name.
export type ScrapedJob = Job;

const FETCH_TIMEOUT_MS = 8000;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36 FacultyJobTracker/1.0";

async function fetchWithTimeout(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("text/html") && !ct.includes("xml")) {
      throw new Error(`Non-HTML content-type: ${ct}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Final-stage dedup that takes institution into account. The per-parser
// extract() already dedupes within one page, but this guards against
// (institution, title, url) collisions if a parser hands back the same job
// twice in different shapes.
function dedupeByInstitution(institution: string, jobs: Job[]): Job[] {
  const byKey = new Map<string, Job>();
  for (const j of jobs) {
    const k = dedupKey(institution, j.title, j.url);
    if (!byKey.has(k)) {
      // Infer workMode from the title here so every school-side parser
      // gets the tag automatically — saves touching Workday, PageUp, UC
      // Recruit, Cornerstone, generic, and the five custom parsers.
      // Parsers that already set workMode (none today) win over the
      // inference.
      const workMode = j.workMode ?? inferWorkModeFromText(j.title);
      byKey.set(k, { ...j, id: k, workMode });
    }
  }
  return [...byKey.values()];
}

export type FetchOptions = {
  refresh?: boolean; // bypass cache
  institution?: string; // used for dedup key scoping only
};

export async function fetchCollegeJobs(
  url: string,
  opts: FetchOptions = {}
): Promise<ScrapeResult> {
  if (!url) {
    return {
      jobs: [],
      meta: { parser: "none", cached: false, candidateCount: 0, matchedCount: 0, error: "empty url" },
    };
  }

  const institution = opts.institution ?? "";

  if (!opts.refresh) {
    const cached = getCached(url);
    if (cached) {
      return {
        jobs: cached.jobs,
        meta: {
          parser: cached.parser,
          cached: true,
          candidateCount: -1,
          matchedCount: cached.jobs.length,
          error: null,
        },
      };
    }
  }

  const parser = detectParser(url);

  try {
    let result: ParserResult;
    let usedParserName = parser.name;

    // API parsers (Workday, etc.) do their own network calls and return
    // jobs directly. HTML parsers need us to pre-fetch the page HTML.
    if (parser.fetchJobs) {
      result = await parser.fetchJobs(url);
    } else if (parser.extract) {
      const html = await fetchWithTimeout(url);
      try {
        result = parser.extract(html, url);
      } catch (innerErr) {
        console.warn(
          `[scraper] site parser ${parser.name} threw, falling back to generic:`,
          innerErr
        );
        result = genericExtract(html, url);
        usedParserName = "generic-fallback-after-throw";
      }

      // If a site-specific HTML parser returned nothing, fall through to
      // the generic extractor — the tighter selectors may simply not match
      // this page's structure. We re-use the HTML we already fetched.
      if (parser !== GENERIC_PARSER && result.jobs.length === 0) {
        const fallback = genericExtract(html, url);
        if (fallback.jobs.length > 0) {
          result = fallback;
          usedParserName = `${parser.name}→generic`;
        }
      }
    } else {
      throw new Error(
        `parser ${parser.name} has neither extract nor fetchJobs`
      );
    }

    const jobs = dedupeByInstitution(institution, result.jobs);

    setCached(url, jobs, usedParserName);

    return {
      jobs,
      meta: {
        parser: usedParserName,
        cached: false,
        candidateCount: result.candidateCount,
        matchedCount: jobs.length,
        error: null,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[scraper] failed for ${url}: ${message}`);
    // Don't cache failures — next request will retry.
    return {
      jobs: [],
      meta: {
        parser: parser.name,
        cached: false,
        candidateCount: 0,
        matchedCount: 0,
        error: message,
      },
    };
  }
}

// Back-compat helper used by the route.
export async function fetchCollegeJobsCached(
  url: string,
  opts: FetchOptions = {}
): Promise<Job[]> {
  const result = await fetchCollegeJobs(url, opts);
  return result.jobs;
}

// Re-exports so consumers keep clean imports.
export { detectCategory } from "./detectCategory";
export { extractDate } from "./extractDate";
export { toAbsoluteUrl } from "./normalize";
