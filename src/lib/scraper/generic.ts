import * as cheerio from "cheerio";
import { isRelevantJob, looksLikeJobTitle } from "./keywords";
import type { Job } from "./types";
import {
  dedupKey,
  displayTitle,
  normalizeWhitespace,
  toAbsoluteUrl,
  truncate,
} from "./normalize";
import { detectCategory } from "./detectCategory";
import { extractDate } from "./extractDate";

function looksLikePostingUrl(url: string): boolean {
  const lower = url.toLowerCase();
  const junk = [
    "facebook.com",
    "twitter.com",
    "x.com/",
    "linkedin.com",
    "instagram.com",
    "youtube.com",
    "/login",
    "/signin",
    "/sign-in",
  ];
  return !junk.some((j) => lower.includes(j));
}

export type GenericOptions = {
  containerSelector?: string; // where to look for a job's neighborhood text
  linkSelector?: string; // which anchors are candidate job links
  titleSelector?: string; // preferred heading selector inside a container
};

export function genericExtract(
  html: string,
  baseUrl: string,
  options: GenericOptions = {}
): { jobs: Job[]; candidateCount: number } {
  const $ = cheerio.load(html);

  const containerSelector =
    options.containerSelector ??
    "li, article, tr, .job, .listing, .posting, .position, .card, div";
  const linkSelector = options.linkSelector ?? "a[href]";
  const titleSelector =
    options.titleSelector ?? "h1, h2, h3, h4, .title, .job-title, .posting-title";

  const candidates = $(linkSelector);
  const candidateCount = candidates.length;

  const byKey = new Map<string, Job>();

  candidates.each((_, el) => {
    const $a = $(el);
    const href = $a.attr("href") ?? "";
    const anchorText = normalizeWhitespace($a.text());
    if (!anchorText) return;

    // Reject anchors that are obviously not job titles (URL-strings, mailto,
    // too-short labels, etc.) BEFORE we look at surrounding context — if
    // we pull in parent-container text for a URL-anchor, the surrounding
    // text may match our keyword filter for unrelated reasons.
    if (!looksLikeJobTitle(anchorText)) return;

    const $parent = $a.closest(containerSelector).first();
    const nearText = normalizeWhitespace(($parent.text() || "").slice(0, 600));
    const combined = `${anchorText} ${nearText}`;

    if (!isRelevantJob(combined)) return;

    const absolute = toAbsoluteUrl(baseUrl, href);
    if (!absolute || !looksLikePostingUrl(absolute)) return;

    const headingText = normalizeWhitespace(
      $parent.find(titleSelector).first().text()
    );
    const rawTitle =
      (headingText && headingText.length > anchorText.length
        ? headingText
        : anchorText) || anchorText;

    const title = truncate(displayTitle(rawTitle), 160);
    const category = detectCategory(combined);
    const datePosted = extractDate(nearText);

    // Dedup at construction time. Institution is supplied later (still unique
    // within one page scrape, so empty string is OK here).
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
