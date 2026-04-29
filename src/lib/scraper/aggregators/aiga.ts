import * as cheerio from "cheerio";
import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import { renderPage } from "../playwright";
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// AIGA Design Jobs — designcareers.aiga.org (Web Scribble platform).
// Pure SPA: static fetch returns ~200KB of HTML with zero job data; the
// listings are populated post-load via JS. We render with headless
// Chromium via the shared `renderPage` helper.
//
// Rendered structure (each listing):
//   <li class="panel card ... search-item" data-id="...">
//     <h2 class="h6">
//       <a href="https://designcareers.aiga.org/job/<slug>"
//          class="js-item-job-url">Senior Designer</a>
//     </h2>
//     <div class="location my-05">
//       <div class="small"><i building-icon/> Lippincott</div>
//       <div class="small"><i map-pin-icon/> New York, New York (Hybrid)</div>
//     </div>
//     <table>...</table>
//   </li>
//
// The location text often carries a workMode marker in parens:
// "(On-site)" / "(Hybrid)" / "(Remote)" — extract it.

const RENDER_TIMEOUT_MS = 25_000;

function isAigaUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)aiga\.org$/i.test(u.hostname);
  } catch {
    return false;
  }
}

function parseWorkMode(
  text: string
): "remote" | "hybrid" | "onsite" | undefined {
  const t = (text || "").toLowerCase();
  if (/\(\s*remote\s*\)/.test(t)) return "remote";
  if (/\(\s*hybrid\s*\)/.test(t)) return "hybrid";
  if (/\(\s*on[-\s]*site\s*\)/.test(t)) return "onsite";
  return undefined;
}

// Strip the "(Hybrid)" / "(Remote)" suffix from a location string for
// cleaner display. The workMode tag carries the modality separately.
function stripModalitySuffix(loc: string): string {
  return loc
    .replace(/\(\s*(remote|hybrid|on[-\s]*site)\s*\)/gi, "")
    .trim()
    .replace(/[\s,]+$/, "");
}

export async function fetchAigaJobs(
  url: string,
  sourceName: string
): Promise<AggregatorParserResult> {
  let html = "";
  try {
    html = await renderPage(url, {
      // Wait for the JS to populate at least one job listing in the DOM.
      waitForSelector: "li.search-item",
      timeoutMs: RENDER_TIMEOUT_MS,
    });
  } catch (e) {
    console.warn(
      `[aiga] render failed:`,
      e instanceof Error ? e.message : String(e)
    );
    return { jobs: [], candidateCount: 0 };
  }

  const $ = cheerio.load(html);
  const jobs: AggregatorJob[] = [];
  const seenIds = new Set<string>();
  let raw = 0;

  $("li.search-item").each((_, el) => {
    raw++;
    const $li = $(el);
    const $a = $li.find("a.js-item-job-url").first();
    if (!$a.length) return;

    const href = $a.attr("href") || "";
    if (!href) return;
    const absoluteUrl = href.startsWith("http")
      ? href
      : `https://designcareers.aiga.org${href.startsWith("/") ? "" : "/"}${href}`;

    const title = normalizeWhitespace($a.text());
    if (!title) return;

    // Inside .location, there are two .small divs: company first, location second.
    const $smalls = $li.find(".location .small");
    const company = normalizeWhitespace($smalls.eq(0).text());
    const locationRaw = normalizeWhitespace($smalls.eq(1).text());
    const workMode = parseWorkMode(locationRaw);
    const location = stripModalitySuffix(locationRaw);

    if (!company) return;

    // Relevance gate
    const haystack = `${title} ${company}`;
    if (!isRelevantJob(haystack)) return;

    const id = dedupKey(company, title, absoluteUrl);
    if (seenIds.has(id)) return;
    seenIds.add(id);

    jobs.push({
      id,
      title: truncate(title, 160),
      url: absoluteUrl,
      source: sourceName,
      institution: truncate(company, 100),
      location: truncate(location, 100),
      datePosted: null,
      category: null,
      salary: null,
      applyByDate: null,
      workMode,
    });
  });

  return { jobs, candidateCount: raw };
}

export const aigaParser: AggregatorParserConfig = {
  name: "AIGA Design Jobs",
  test: isAigaUrl,
  fetchJobs: fetchAigaJobs,
};
