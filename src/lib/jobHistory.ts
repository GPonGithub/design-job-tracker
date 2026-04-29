// Job posting cadence/history tracking.
//
// Each scrape compares the URLs it's about to surface against a rolling
// history kept in the "Job History" sheet tab. URLs we've never seen
// before get a row written with FirstSeenAt = now; URLs we HAVE seen
// retain their original FirstSeenAt (we don't update on subsequent
// sightings — keeps the schema simple and avoids per-request sheet
// writes for "still around" cases).
//
// The UI flag `isNew` is decided per-job by `isJobRecent()`:
//   1. Prefer the parser-extracted post date (Job.datePosted). That's
//      the source-of-truth — the actual day the school listed the job.
//      Anything posted within the last RECENT_WINDOW_MS is "new".
//   2. When datePosted is null (some scrapers can't extract one), fall
//      back to the URL's FirstSeenAt from the history tab. Same window.
// The policy lives in this file (RECENT_WINDOW_MS) so it can be tuned
// in one place; the routes just call isJobRecent().
//
// Two practical notes:
//
//   1. We bypass the LLM filter for history bookkeeping — only URLs that
//      survived all filters and would be shown to the user get recorded.
//      That avoids writing thousands of rows for jobs the regex/LLM
//      already deemed irrelevant.
//
//   2. There's a benign race if two requests arrive simultaneously and
//      both miss the same URL in cache — they'll both append the same
//      row. We don't dedupe in the sheet (would require a read-modify-
//      write transaction Google Sheets doesn't natively support); the
//      duplicate just means the URL appears twice with very close
//      timestamps. Reads pick the earliest as canonical.

import {
  appendRows,
  ensureSheetExists,
  readRange,
  JOB_HISTORY_TAB,
} from "./googleSheets";

// 30-day window. Aligns with the typical academic posting lifecycle —
// search committees often review for a month before screening starts,
// so a posting within the last 30 days is one you can still meaningfully
// react to.
export const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
// Back-compat alias for any external callers that still reference the
// older name. New code should use RECENT_WINDOW_MS.
export const NEW_WINDOW_MS = RECENT_WINDOW_MS;

// Cache the full history map between requests for a short window so a
// rapid sequence of scrapes (or two endpoints both consulting history
// in the same wall-clock second) doesn't redundantly hit Sheets.
const HISTORY_CACHE_TTL_MS = 60 * 1000;

type HistoryCache = {
  map: Map<string, number>; // url → firstSeenAt (ms since epoch)
  fetchedAt: number;
};

let cache: HistoryCache | null = null;

function normalizeUrl(url: string): string {
  // Cheap normalization that matches the existing dedupKey logic in
  // src/lib/scraper/normalize.ts: lowercase, strip trailing slashes.
  return (url || "").trim().toLowerCase().replace(/\/+$/, "");
}

export async function getJobHistory(): Promise<Map<string, number>> {
  const now = Date.now();
  if (cache && now - cache.fetchedAt < HISTORY_CACHE_TTL_MS) {
    return cache.map;
  }
  await ensureSheetExists(JOB_HISTORY_TAB);
  let rows: string[][] = [];
  try {
    rows = await readRange(`${JOB_HISTORY_TAB}!A2:B100000`);
  } catch (err) {
    // Tab newly created (no rows) — return empty map.
    console.warn(
      "[jobHistory] read failed (probably empty tab):",
      err instanceof Error ? err.message : err
    );
  }
  const map = new Map<string, number>();
  for (const row of rows) {
    const url = normalizeUrl(row[0] ?? "");
    if (!url) continue;
    const ts = Date.parse(row[1] ?? "");
    if (!Number.isFinite(ts)) continue;
    // Keep the earliest timestamp for any duplicates — see race-note above.
    const existing = map.get(url);
    if (existing == null || ts < existing) map.set(url, ts);
  }
  cache = { map, fetchedAt: now };
  return map;
}

// Append rows for URLs we've never seen before. Returns the count
// written so callers can log/debug. Invalidates the cache so the next
// read sees the new entries.
export async function recordNewUrls(
  newRows: Array<{ url: string; firstSeenAt: number }>
): Promise<number> {
  if (newRows.length === 0) return 0;
  await ensureSheetExists(JOB_HISTORY_TAB);
  const values = newRows.map((r) => [
    r.url,
    new Date(r.firstSeenAt).toISOString(),
  ]);
  await appendRows(`${JOB_HISTORY_TAB}!A:B`, values);
  // Update cache in place so subsequent same-request reads see them.
  if (cache) {
    for (const r of newRows) {
      const k = normalizeUrl(r.url);
      if (!cache.map.has(k)) cache.map.set(k, r.firstSeenAt);
    }
  }
  return newRows.length;
}

// Helper: is a URL currently within the "new" window based on when WE
// first saw it? Used as the fallback when the parser couldn't extract
// a real post date. Returns false when the URL isn't tracked.
export function isUrlNew(
  history: Map<string, number>,
  url: string,
  nowMs = Date.now()
): boolean {
  const ts = history.get(normalizeUrl(url));
  if (ts == null) return true; // unrecorded → caller will record it now
  return nowMs - ts < RECENT_WINDOW_MS;
}

// Decide whether a job should be flagged "new" in the UI. The actual
// post-date the parser extracted is the preferred signal; when null,
// fall back to when our tracker first encountered the URL. Either
// signal needs to be within RECENT_WINDOW_MS for the flag to fire.
export function isJobRecent(
  datePosted: string | null | undefined,
  firstSeenAt: number | null | undefined,
  nowMs = Date.now()
): boolean {
  if (datePosted) {
    const t = Date.parse(datePosted);
    if (Number.isFinite(t)) return nowMs - t < RECENT_WINDOW_MS;
  }
  if (firstSeenAt != null) {
    return nowMs - firstSeenAt < RECENT_WINDOW_MS;
  }
  return false;
}

// Combined helper most route handlers want: given a list of URLs, look
// each up in the history map (or assign it a fresh FirstSeenAt if
// unseen) and report back. The routes then plug each job's
// firstSeenAt into isJobRecent() along with the parser-extracted post
// date to decide isNew. Doesn't write — leaves that to the caller so
// writes can be batched at the end of the request.
export type AnnotatedUrl = {
  url: string;
  firstSeenAt: number;
};

export function annotateUrls(
  history: Map<string, number>,
  urls: string[],
  nowMs = Date.now()
): {
  annotated: AnnotatedUrl[];
  toWrite: Array<{ url: string; firstSeenAt: number }>;
} {
  const annotated: AnnotatedUrl[] = [];
  const toWrite: Array<{ url: string; firstSeenAt: number }> = [];
  // De-dupe URLs in this batch so we don't queue two writes for the
  // same URL appearing in two different schools.
  const queued = new Set<string>();
  for (const raw of urls) {
    const k = normalizeUrl(raw);
    if (!k) continue;
    const existing = history.get(k);
    if (existing != null) {
      annotated.push({ url: raw, firstSeenAt: existing });
    } else {
      annotated.push({ url: raw, firstSeenAt: nowMs });
      if (!queued.has(k)) {
        queued.add(k);
        toWrite.push({ url: k, firstSeenAt: nowMs });
      }
    }
  }
  return { annotated, toWrite };
}

// For tests / cache-busting.
export function _resetHistoryCache() {
  cache = null;
}
