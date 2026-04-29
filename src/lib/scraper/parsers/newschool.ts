import type { ParserConfig } from "../types";
import { genericExtract } from "../generic";

// NOTE: This is a selector-tweaked wrapper around `genericExtract`, not a
// bespoke scraper. It only matches the `newschool.edu` domain.
// Parsons' PRIMARY career URL in the sheet is on myworkdayjobs.com, which is
// JS-rendered and invisible to cheerio — that URL is handled by the Workday
// adapter (see parsers/workday.ts) and won't reach this parser.
//
// Parsons / The New School posts on careers.newschool.edu and occasionally
// on Interfolio. Posting detail URLs tend to contain "/job/" or numeric IDs.
export const newSchoolParser: ParserConfig = {
  name: "newschool",
  test: (url) => /(^|\.)newschool\.edu$/i.test(safeHost(url)),
  extract: (html, baseUrl) =>
    genericExtract(html, baseUrl, {
      linkSelector:
        "a[href*='/job/'], a[href*='/jobs/'], a[href*='/positions/'], a[href*='/position/']",
      containerSelector: "li, tr, .job, .posting, article, .card, div",
    }),
};

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
