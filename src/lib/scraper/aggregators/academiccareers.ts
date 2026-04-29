import * as cheerio from "cheerio";
import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import { inferWorkModeFromText } from "../workMode";
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// AcademicCareers (https://academiccareers.com) is a search-driven faculty
// aggregator. Unlike HigherEdJobs (one big category we can request) and
// AICAD (small enough to dump all jobs), AcademicCareers expects you to
// query by keyword. The sheet's instructions explicitly say to fan out
// across UX/Interaction/Experience design terms.
//
// Approach (mirrors the PageUp adapter's keyword fan-out):
//   - For each keyword in KEYWORDS, GET /jobs/?q=<term>&page=N for N=1..MAX_PAGES
//   - Parse server-rendered HTML with cheerio. Each result is an
//     <article class="listing-item__jobs"> with these key bits:
//       .media-heading.listing-item__title a   → title + detail URL
//       .listing-item__info--item-company       → institution
//       .listing-item__info--item-location      → location
//       .listing-item__date                     → posted date "Apr 25, 2026"
//       .listing-item__employment-type          → "Full time" / "Part time"
//   - Stop paginating when a page returns zero matching listings (the
//     site keeps showing the page with empty content past the last result).
//   - Dedup across keyword searches by detail URL — AcademicCareers
//     surfaces the same posting under multiple terms and we don't want
//     to count it twice.

const AC_HOSTS = new Set([
  "academiccareers.com",
  "www.academiccareers.com",
  "academiccareersonline.com",
  "www.academiccareersonline.com",
]);

const SEARCH_BASE = "https://academiccareers.com/jobs/";
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGES = 5; // 100 results per term × 6 terms = ~600 candidates max
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0";

// Search terms the user explicitly listed in the sheet's instructions
// column ("UX Design", "Interaction Design", "Experience Design and
// similar"), expanded with a few near-synonyms that surface adjacent
// programs the regex filter would otherwise miss at the source.
const KEYWORDS = [
  "UX Design",
  "Interaction Design",
  "Experience Design",
  "Interactive Media",
  "Digital Design",
  "Game Design",
];

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

async function fetchSearchPage(
  term: string,
  page: number
): Promise<string | null> {
  const params = new URLSearchParams();
  params.set("q", term);
  if (page > 1) params.set("page", String(page));
  const url = `${SEARCH_BASE}?${params.toString()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
      },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(
        `[academiccareers] HTTP ${res.status} term="${term}" page=${page}`
      );
      return null;
    }
    return await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[academiccareers] fetch failed term="${term}" page=${page}: ${msg}`
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// "Apr 25, 2026" → "2026-04-25". Returns null on parse trouble.
const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

function parsePostedDate(s: string | undefined): string | null {
  if (!s) return null;
  const m = s.trim().match(/^([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{4})$/);
  if (!m) return null;
  const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
  if (!month) return null;
  const day = m[2].padStart(2, "0");
  return `${m[3]}-${month}-${day}`;
}

type ParsedListing = {
  title: string;
  url: string;
  institution: string;
  location: string;
  datePosted: string | null;
};

function parseListings(html: string): ParsedListing[] {
  const $ = cheerio.load(html);
  const out: ParsedListing[] = [];
  $("article.listing-item__jobs").each((_, el) => {
    const $el = $(el);
    const $titleLink = $el.find(".media-heading.listing-item__title a").first();
    const title = normalizeWhitespace($titleLink.text());
    const url = ($titleLink.attr("href") || "").trim();
    if (!title || !url) return;

    const institution = normalizeWhitespace(
      $el.find(".listing-item__info--item-company").first().text()
    );
    const location = normalizeWhitespace(
      $el.find(".listing-item__info--item-location").first().text()
    );
    const datePosted = parsePostedDate(
      normalizeWhitespace($el.find(".listing-item__date").first().text())
    );
    out.push({ title, url, institution, location, datePosted });
  });
  return out;
}

async function fetchAcademicCareersJobs(
  _url: string,
  sourceName: string
): Promise<AggregatorParserResult> {
  const byKey = new Map<string, AggregatorJob>();
  let candidateCount = 0;

  // Fan-out keyword searches in parallel — each keyword's pages are
  // sequential (so we can stop early on empty results), but the keywords
  // themselves run concurrently.
  await Promise.all(
    KEYWORDS.map(async (term) => {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const html = await fetchSearchPage(term, page);
        if (!html) break;
        const listings = parseListings(html);
        if (listings.length === 0) break;
        candidateCount += listings.length;

        for (const r of listings) {
          // Final relevance filter — even keyword-targeted searches return
          // false positives (e.g. "Web Strategy & Experience" Director
          // hit the "Experience Design" search). The keyword set in
          // ../keywords.ts is what defines our actual interest.
          const haystack = `${r.title} ${r.institution}`;
          if (!isRelevantJob(haystack)) continue;

          const title = truncate(r.title, 200);
          const id = dedupKey(r.institution, title, r.url);
          if (byKey.has(id)) continue;

          byKey.set(id, {
            id,
            title,
            url: r.url,
            source: sourceName,
            institution: r.institution,
            location: r.location,
            datePosted: r.datePosted,
            category: null, // search results don't expose category
            salary: null,
            applyByDate: null,
            workMode: inferWorkModeFromText(title),
          });
        }
      }
    })
  );

  return { jobs: [...byKey.values()], candidateCount };
}

export const academicCareersParser: AggregatorParserConfig = {
  name: "AcademicCareers",
  test: (url) => AC_HOSTS.has(safeHost(url)),
  fetchJobs: fetchAcademicCareersJobs,
};
