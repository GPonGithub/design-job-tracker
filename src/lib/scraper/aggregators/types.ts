// Aggregator-side types. Deliberately kept SEPARATE from the school-side
// types in src/lib/scraper/types.ts so the two pipelines can evolve
// independently. School-side scrapes one institution's career page and
// returns Job[]. Aggregator-side scrapes a board (HigherEdJobs, AICAD,
// Chronicle, etc.) and returns AggregatorJob[] with per-job institution +
// location metadata that the school-side doesn't have.
//
// Reuse what's reasonable to share — LlmDecision is identical in shape and
// imported from the school-side types so a future LLM filter pass on
// aggregator jobs can use the same prompt + cache.

import type { LlmDecision } from "../types";
export type { LlmDecision };

export type AggregatorJob = {
  // Stable dedup key used by the cache and UI. Built from
  // (source, institution, title, url) by the parser.
  id: string;

  // The actual posting.
  title: string;
  url: string;

  // The aggregator the listing was found on (e.g. "HigherEdJobs"). This is
  // the human-readable name from the Job Sites sheet, NOT a domain. UI
  // uses this for grouping.
  source: string;

  // Institution from the listing — the school the user would actually
  // apply to. Aggregators surface this; we never have to guess.
  institution: string;

  // "City, ST" or longer. Empty string if unknown.
  location: string;

  // ISO date "YYYY-MM-DD" if known. Null if not.
  datePosted: string | null;

  // Optional richer metadata the aggregator may provide.
  category: string | null; // e.g. "Digital Arts"
  salary: string | null;
  applyByDate: string | null; // ISO date

  // LLM relevance pass — same shape as school-side. Populated only when
  // the optional ?llm=1 path is enabled.
  _llm?: LlmDecision | null;

  // True when this URL was first seen by the cadence/history tracker
  // within the last 7 days. Mirrors the school-side Job.isNew. Undefined
  // when the route didn't compute it — UI treats undefined as "not new".
  isNew?: boolean;

  // Work-mode tag rendered under the job title: remote, hybrid, onsite.
  // Mirrors school-side Job.workMode.
  workMode?: "remote" | "hybrid" | "onsite";
};

// Per-aggregator scrape result. Mirrors ParserResult on the school side.
export type AggregatorParserResult = {
  jobs: AggregatorJob[];
  candidateCount: number;
};

// Optional credentials passed through from the Job Sites sheet (cols G/H).
// Adapters that need to authenticate (HERC, CAA) read these; adapters that
// don't (HigherEdJobs, AICAD, AcademicCareers) ignore them. Plaintext in
// memory only — never logged, never persisted by the adapter framework.
export type AggregatorCredentials = {
  username: string;
  password: string;
};

export type AggregatorFetchOptions = {
  credentials?: AggregatorCredentials;
};

// Per-aggregator parser config. Aggregators are always API-backed or
// server-rendered HTML, so the contract is just `fetchJobs`. The third
// `options` arg lets the dispatcher hand credentials through to adapters
// that need them.
export type AggregatorParserConfig = {
  name: string; // matches the "Name" column in the Job Sites sheet
  test: (url: string) => boolean;
  fetchJobs: (
    url: string,
    sourceName: string,
    options?: AggregatorFetchOptions
  ) => Promise<AggregatorParserResult>;
};

// One row from the "Job Sites" sheet, with its scraped jobs attached.
// Mirrors School on the college-side, intentionally with a different
// shape so the two tabs render distinctly.
export type JobSite = {
  id: string; // == name (sheet column B)
  name: string; // sheet column B
  baseUrl: string; // sheet column C
  specificUrl: string; // sheet column D — preferred URL for scraping
  secondaryUrl: string; // sheet column E
  instructions: string; // sheet column F (notes for future adapters)
  usefulness: string; // sheet column A — "1" or "2"
  requiresLogin: boolean; // derived from presence of column G/H
  jobs: AggregatorJob[];
  _meta?: AggregatorScrapeMeta;
};

export type AggregatorScrapeMeta = {
  parser: string;
  cached: boolean;
  candidateCount: number;
  matchedCount: number;
  error: string | null;
};

export type AggregatorScrapeResult = {
  jobs: AggregatorJob[];
  meta: AggregatorScrapeMeta;
};
