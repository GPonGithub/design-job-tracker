// Dispatcher for aggregator-side scraping. Mirrors src/lib/scraper/index.ts
// for the school-side, but with a separate type system so the two
// pipelines stay decoupled.

import type {
  AggregatorJob,
  AggregatorCredentials,
  AggregatorParserConfig,
  AggregatorScrapeResult,
} from "./types";
import { coroflotParser } from "./coroflot";
import { dribbbleParser } from "./dribbble";
import { aamParser } from "./aam";
import { teaParser } from "./tea";
import { aigaParser } from "./aiga";
import { getCached, setCached } from "./cache";

// Registered adapters, in priority order. The first matching `test()` wins.
// As new design-firm aggregators come online (Communication Arts, Indeed
// RSS, AIGA via Playwright), add them here. The faculty-era adapters
// (HigherEdJobs, HERC, AcademicCareers, CAA, AICAD, Chronicle) live in
// this folder for reference but are NOT registered — they'd never fire on
// a design-firm URL anyway.
const AGGREGATOR_PARSERS: AggregatorParserConfig[] = [
  coroflotParser,
  dribbbleParser,
  aamParser,
  teaParser,
  aigaParser,
];

const NULL_PARSER: AggregatorParserConfig = {
  name: "unsupported",
  test: () => false,
  fetchJobs: async () => ({ jobs: [], candidateCount: 0 }),
};

function detectAggregatorParser(url: string): AggregatorParserConfig {
  for (const p of AGGREGATOR_PARSERS) {
    if (p.test(url)) return p;
  }
  return NULL_PARSER;
}

export type FetchAggregatorOptions = {
  refresh?: boolean; // bypass cache
  credentials?: AggregatorCredentials;
};

export async function fetchAggregatorJobs(
  url: string,
  sourceName: string,
  opts: FetchAggregatorOptions = {}
): Promise<AggregatorScrapeResult> {
  if (!url) {
    return {
      jobs: [],
      meta: {
        parser: "none",
        cached: false,
        candidateCount: 0,
        matchedCount: 0,
        error: "empty url",
      },
    };
  }

  // Skip cache lookups for credentialed requests — different users could
  // see different result sets, and we don't want to cross-contaminate.
  if (!opts.refresh && !opts.credentials) {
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

  const parser = detectAggregatorParser(url);
  if (parser === NULL_PARSER) {
    return {
      jobs: [],
      meta: {
        parser: "unsupported",
        cached: false,
        candidateCount: 0,
        matchedCount: 0,
        error: `no aggregator adapter matches ${url}`,
      },
    };
  }

  try {
    const result = await parser.fetchJobs(url, sourceName, {
      credentials: opts.credentials,
    });
    // Don't cache credentialed responses — see note above re cross-user
    // result mixing.
    if (!opts.credentials) {
      setCached(url, result.jobs, parser.name);
    }
    return {
      jobs: result.jobs,
      meta: {
        parser: parser.name,
        cached: false,
        candidateCount: result.candidateCount,
        matchedCount: result.jobs.length,
        error: null,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[aggregators] ${parser.name} failed for ${url}: ${message}`);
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

export type { AggregatorJob };
