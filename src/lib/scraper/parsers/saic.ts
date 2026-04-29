import type { ParserConfig } from "../types";
import { genericExtract } from "../generic";

// NOTE: Selector-tweaked wrapper around `genericExtract`, not a bespoke
// scraper. Falls back to generic via the dispatcher if these selectors miss.
//
// School of the Art Institute of Chicago posts via its own site plus an
// Interfolio-hosted faculty search that typically links out with "apply.interfolio"
// URLs. Here we focus on the saic.edu landing pages.
export const saicParser: ParserConfig = {
  name: "saic",
  test: (url) => /(^|\.)saic\.edu$/i.test(safeHost(url)),
  extract: (html, baseUrl) =>
    genericExtract(html, baseUrl, {
      linkSelector:
        "a[href*='/careers/'], a[href*='/faculty-positions'], a[href*='/jobs/'], a[href*='interfolio']",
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
