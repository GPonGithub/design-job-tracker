import type { AggregatorJob } from "./types";

// Aggregator-side cache. Mirrors src/lib/scraper/cache.ts but stores
// AggregatorJob[] so the type system enforces separation between the
// two pipelines.

export const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

type Entry = {
  fetchedAt: number;
  jobs: AggregatorJob[];
  parser: string;
};

const store = new Map<string, Entry>();

export function getCached(url: string, ttlMs = DEFAULT_TTL_MS): Entry | null {
  const hit = store.get(url);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > ttlMs) return null;
  return hit;
}

export function setCached(
  url: string,
  jobs: AggregatorJob[],
  parser: string
): void {
  store.set(url, { fetchedAt: Date.now(), jobs, parser });
}

export function invalidate(url: string): void {
  store.delete(url);
}

export function clearAll(): void {
  store.clear();
}
