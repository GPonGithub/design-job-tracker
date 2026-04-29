import type {
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// Chronicle of Higher Education Jobs (https://jobs.chronicle.com).
//
// **Status: not scrapeable without a headless browser.** Verified
// 2026-04-25 — every endpoint we tried (homepage, /rss/, /sitemap.xml,
// /wp-json/) returns HTTP 403 with Cloudflare's "Just a moment…" JS
// challenge page. Cloudflare wants a real browser to solve a JS-based
// proof-of-work before it will hand over real content. This is the same
// blocker that bites us on MassArt, U Michigan, and Stanford on the
// school side.
//
// Bypass paths we considered and rejected for now:
//   1. Spoofing more headers — Cloudflare's challenge is JS-based, not
//      header-based. Headers alone don't get you past it.
//   2. cloudscraper / cf-clearance npm packages — historically unreliable,
//      and Cloudflare actively breaks them.
//   3. Playwright with a long-lived session — works, but adds a
//      heavyweight runtime dependency to every scrape. Worth doing if the
//      Cloudflare-protected sites become high-value, but on a single
//      target it's not worth it yet.
//
// We register the adapter so the host gets matched and the UI can show a
// dedicated card explaining the situation, rather than the generic
// "no adapter matches" error from the dispatcher.

const CHRONICLE_HOSTS = new Set(["jobs.chronicle.com"]);

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

async function fetchChronicleJobs(): Promise<AggregatorParserResult> {
  // Throw so the dispatcher's error path runs and meta.error reflects the
  // real reason. The UI's empty-card message will explain.
  throw new Error(
    "Cloudflare bot challenge blocks server-side scraping. Visit jobs.chronicle.com manually until Playwright support lands."
  );
}

export const chronicleParser: AggregatorParserConfig = {
  name: "Chronicle of Higher Education Jobs",
  test: (url) => CHRONICLE_HOSTS.has(safeHost(url)),
  fetchJobs: fetchChronicleJobs,
};
