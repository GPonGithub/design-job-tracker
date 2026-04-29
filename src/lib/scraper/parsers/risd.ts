import type { ParserConfig } from "../types";
import { genericExtract } from "../generic";

// NOTE: This is a selector-tweaked wrapper around `genericExtract`, not a
// bespoke per-site scraper. It runs the same cheerio-based extraction logic
// as the generic parser with a tighter link/container/title selector set.
// If RISD's page structure ever changes significantly, this will silently
// fall back to the generic parser via the dispatcher.
//
// RISD uses careers.risd.edu and risd.edu. Anchors that link to actual posting
// detail pages typically carry "/postings/" or "/jobs/" in the path. Narrow
// the link selector and container to reduce false positives from side nav.
export const risdParser: ParserConfig = {
  name: "risd",
  test: (url) => /(^|\.)risd\.edu$/i.test(safeHost(url)),
  extract: (html, baseUrl) =>
    genericExtract(html, baseUrl, {
      linkSelector:
        "a[href*='/postings/'], a[href*='/jobs/'], a[href*='/faculty/'], a[href*='/positions/']",
      containerSelector: "tr, li, .posting, .job, .listing, article, .card, div",
      titleSelector: "h1, h2, h3, h4, .posting-title, .job-title, .title",
    }),
};

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
