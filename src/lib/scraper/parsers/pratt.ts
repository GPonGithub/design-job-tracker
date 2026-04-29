import type { ParserConfig } from "../types";
import { genericExtract } from "../generic";

// NOTE: Selector-tweaked wrapper around `genericExtract`, not a bespoke
// scraper. Falls back to generic via the dispatcher if these selectors miss.
//
// Pratt Institute runs faculty search via Interfolio (apply.interfolio.com/<id>/positions)
// but the landing page on pratt.edu links to the Interfolio postings. The
// Interfolio HTML is SSR-friendly so we can follow those anchors directly.
export const prattParser: ParserConfig = {
  name: "pratt",
  test: (url) => /(^|\.)pratt\.edu$/i.test(safeHost(url)),
  extract: (html, baseUrl) =>
    genericExtract(html, baseUrl, {
      linkSelector:
        "a[href*='interfolio'], a[href*='/jobs/'], a[href*='/careers/'], a[href*='/faculty-positions']",
      containerSelector: "li, tr, .job, .listing, .posting, article, .card, div",
    }),
};

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
