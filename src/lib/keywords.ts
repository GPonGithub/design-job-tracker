// Stage 4: moved to ./scraper/keywords. Re-export preserved for callers that
// still import from "@/lib/keywords".
export * from "./scraper/keywords";
export { normalizeLower as normalize } from "./scraper/normalize";
