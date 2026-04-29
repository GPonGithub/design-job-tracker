// Decision produced by the optional LLM relevance pass. Populated when
// ANTHROPIC_API_KEY is configured and the llmFilter has been run. `null`
// means "LLM was enabled but this job wasn't classified" (batch error,
// etc). Undefined means the LLM pass wasn't run at all.
export type LlmDecision = {
  relevant: boolean;
  confidence: number; // 0..1
  roleType: string; // e.g. "tenure-track assistant prof", "adjunct", "lecturer pool"
  rationale: string; // one-sentence reason
  // Work modality inferred from the candidate's title + institution +
  // location. Set when the model is confident enough to commit; left
  // undefined when there's no clear signal (preferable to guessing).
  // Falls back behind any parser-extracted workMode in the routes.
  workMode?: "remote" | "hybrid" | "onsite";
};

export type Job = {
  id: string;
  title: string;
  url: string;
  datePosted: string | null;
  category: string | null;
  _llm?: LlmDecision | null;
  // True when this URL was first seen by the cadence/history tracker
  // within the last 7 days. The UI uses this to highlight fresh
  // postings (orange "View Job Posting" button vs the default yellow).
  // Undefined when the route didn't compute it — UI treats undefined
  // as "not new".
  isNew?: boolean;
  // Work-mode tag rendered under the job title in the UI: remote,
  // hybrid, or onsite. Undefined when the source didn't expose enough
  // signal to tell — UI hides the tag in that case.
  workMode?: "remote" | "hybrid" | "onsite";
  // Job-specific location (city, state/country). Populated when the
  // source exposes it: Workday returns `locationsText` per posting,
  // generic HTML parsers can extract from the job's neighborhood text.
  // Undefined when not available — UI hides the location field in
  // that case. NOT the company HQ — that's school.location.
  location?: string;
};

export type ScrapeMeta = {
  parser: string;
  cached: boolean;
  candidateCount: number;
  matchedCount: number;
  error: string | null;
};

export type ScrapeResult = {
  jobs: Job[];
  meta: ScrapeMeta;
};

export type ParserResult = {
  jobs: Job[];
  candidateCount: number;
};

// A ParserConfig is everything a site-specific parser needs to contribute.
// Two flavors are supported:
//
//   HTML parsers (the default, used by generic + RISD/SVA/SAIC/Pratt/NewSchool):
//     Provide `extract(html, baseUrl)`. The dispatcher fetches the HTML and
//     hands it in. Use this for server-rendered sites where cheerio selectors
//     can see the real content.
//
//   API parsers (used by Workday):
//     Provide `fetchJobs(url)` that makes its own network call (typically to
//     a JSON endpoint) and returns candidate jobs directly. The dispatcher
//     will skip the HTML pre-fetch when this is present. Use this for
//     JS-rendered platforms where the DOM is empty until client-side JS runs.
//
// Exactly one of `extract` or `fetchJobs` must be provided. If both are set,
// `fetchJobs` wins.
export type ParserConfig = {
  name: string;
  test: (url: string) => boolean;
  extract?: (html: string, baseUrl: string) => ParserResult;
  fetchJobs?: (url: string) => Promise<ParserResult>;
};
