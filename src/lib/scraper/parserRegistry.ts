import type { ParserConfig } from "./types";
import { genericExtract } from "./generic";
import { workdayParser } from "./parsers/workday";
import { pageupParser } from "./parsers/pageup";
import { ucRecruitParser } from "./parsers/ucRecruit";
import { cornerstoneParser } from "./parsers/cornerstone";
import { risdParser } from "./parsers/risd";
import { newSchoolParser } from "./parsers/newschool";
import { svaParser } from "./parsers/sva";
import { saicParser } from "./parsers/saic";
import { prattParser } from "./parsers/pratt";
import { itpParser } from "./parsers/itp";

export const GENERIC_PARSER: ParserConfig = {
  name: "generic",
  test: () => true,
  extract: (html, baseUrl) => genericExtract(html, baseUrl),
};

// Order matters: most specific first, generic last.
//
// Platform-detecting parsers (Workday, PageUp, UC Recruit) come BEFORE
// the domain-keyed parsers because several schools have their primary URL
// on a shared hosted platform rather than their own domain (e.g. Parsons
// on newschool.wd1.myworkdayjobs.com, CSU East Bay on careers.pageuppeople.com,
// UCSB + UC Berkeley Extension on UC Recruit). Without platform-first
// ordering, those URLs would never match a domain-specific parser and
// would fall through to the generic cheerio parser, which can't see
// JS-rendered content and doesn't know about platform-specific
// title layouts (UC Recruit puts titles in sibling cells).
export const PARSERS: ParserConfig[] = [
  workdayParser,
  pageupParser,
  ucRecruitParser,
  cornerstoneParser,
  itpParser,
  risdParser,
  newSchoolParser,
  svaParser,
  saicParser,
  prattParser,
  GENERIC_PARSER,
];

export function detectParser(url: string): ParserConfig {
  for (const p of PARSERS) {
    try {
      if (p.test(url)) return p;
    } catch {
      // swallow — bad URL or test function; keep looking
    }
  }
  return GENERIC_PARSER;
}
