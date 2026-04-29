import type { ParserConfig } from "../types";
import { genericExtract } from "../generic";

// NOTE: Selector-tweaked wrapper around `genericExtract`, not a bespoke
// scraper. Falls back to generic via the dispatcher if these selectors miss.
//
// School of Visual Arts. HR pages typically live under /hr/employment/ and
// individual postings under /careers/ or /employment/. Narrow accordingly.
export const svaParser: ParserConfig = {
  name: "sva",
  test: (url) => /(^|\.)sva\.edu$/i.test(safeHost(url)),
  extract: (html, baseUrl) =>
    genericExtract(html, baseUrl, {
      linkSelector:
        "a[href*='/employment/'], a[href*='/careers/'], a[href*='/faculty/'], a[href*='/jobs/']",
      containerSelector: "li, tr, .job, .posting, .listing, article, div",
    }),
};

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
