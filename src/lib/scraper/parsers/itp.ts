import * as cheerio from "cheerio";
import type { Job, ParserConfig, ParserResult } from "../types";
import { isRelevantJob, looksLikeJobTitle } from "../keywords";
import { detectCategory } from "../detectCategory";
import {
  dedupKey,
  displayTitle,
  normalizeWhitespace,
  toAbsoluteUrl,
  truncate,
} from "../normalize";

// ITP NYU's opportunities board (itp.nyu.edu/opportunities) is a WordPress
// blog used by NYU's Interactive Telecommunications Program to broadcast
// teaching jobs at OTHER schools — Nebraska, UCLA, CUNY, Adelphi,
// Malmö, etc. Historically it's an extremely valuable listserv-style
// signal for design/media-arts teaching roles industry-wide.
//
// BUT the board preserves every post back to 2014 — 150 posts on the
// Teaching category alone, with ~90 of them from 2014–2015. The generic
// cheerio parser happily matched them all, burying current openings under
// a decade of archived content. This parser filters by post date to
// surface only the last six months.
//
// How: every post URL follows the WordPress default
//   /opportunities/YYYY/MM/DD/slug/
// shape — confirmed 357 out of 357 hits on the teaching page. Parsing the
// date from the URL is faster and more reliable than extracting <time>
// elements (which this theme doesn't consistently expose) or scraping
// per-post dates.

const ITP_HOST_RE = /(^|\.)itp\.nyu\.edu$/i;
const POST_PATH_RE =
  /\/opportunities\/(\d{4})\/(\d{2})\/(\d{2})\/[a-z0-9-]+\/?$/i;

// Age cutoff. Six calendar months back from today — computed in extract()
// so it stays fresh across long-lived server processes.
const MAX_AGE_MONTHS = 6;

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Turn `/opportunities/2025/10/13/some-slug/` into Date(2025-10-13).
// Returns null for any URL that isn't a post detail page (archive pages,
// category pages, paging links, etc.).
function parsePostDate(url: string): Date | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const m = path.match(POST_PATH_RE);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const monthIdx = parseInt(m[2], 10) - 1;
  const day = parseInt(m[3], 10);
  if (!Number.isFinite(year) || !Number.isFinite(monthIdx) || !Number.isFinite(day)) {
    return null;
  }
  const d = new Date(year, monthIdx, day);
  return Number.isNaN(d.getTime()) ? null : d;
}

function extractItpJobs(html: string, baseUrl: string): ParserResult {
  const $ = cheerio.load(html);
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - MAX_AGE_MONTHS);

  const byKey = new Map<string, Job>();
  let candidateCount = 0;

  // Only look at anchors whose href is an ITP post detail URL. This
  // naturally excludes category pages, archive month-indexes, sidebar
  // widgets, etc. — all of which have different URL shapes.
  $("a[href]").each((_, el) => {
    const $a = $(el);
    const href = $a.attr("href") || "";
    const absolute = toAbsoluteUrl(baseUrl, href);
    if (!absolute) return;

    const postDate = parsePostDate(absolute);
    if (!postDate) return;
    candidateCount++;

    // Drop posts older than the cutoff — this is the entire reason this
    // parser exists instead of falling through to generic.
    if (postDate < cutoff) return;

    const anchorText = normalizeWhitespace($a.text());
    if (!anchorText) return;
    if (!looksLikeJobTitle(anchorText)) return;

    const $parent = $a
      .closest("article, li, .post, .entry, div")
      .first();
    const nearText = normalizeWhitespace(
      ($parent.text() || "").slice(0, 600)
    );
    const combined = `${anchorText} ${nearText}`;
    if (!isRelevantJob(combined)) return;

    const title = truncate(displayTitle(anchorText), 160);
    const category = detectCategory(combined);
    // URL-derived date is much more reliable than anything we could pull
    // from the page body; use it directly.
    const datePosted = postDate.toISOString().slice(0, 10);

    const key = dedupKey("", title, absolute);
    if (byKey.has(key)) return;

    byKey.set(key, {
      id: key,
      title,
      url: absolute,
      datePosted,
      category,
    });
  });

  return { jobs: [...byKey.values()], candidateCount };
}

export const itpParser: ParserConfig = {
  name: "itp",
  test: (url) => ITP_HOST_RE.test(safeHost(url)),
  extract: extractItpJobs,
};
