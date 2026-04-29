import type { Job, ParserConfig, ParserResult } from "../types";
import { isRelevantJob } from "../keywords";
import { detectCategory } from "../detectCategory";
import { dedupKey, displayTitle, normalizeWhitespace, truncate } from "../normalize";
import {
  inferWorkModeFromDescription,
  inferWorkModeFromText,
  type WorkMode,
} from "../workMode";

// Workday careers sites are React SPAs backed by a JSON API. Every tenant
// exposes the same endpoint shape:
//
//   POST https://{tenant}.{pod}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs
//
// Hitting the API directly is an order of magnitude faster than rendering
// the page in a headless browser, and works cleanly from a serverless
// function (no Chromium dependency). Downside: undocumented endpoints can
// change. We guard against that by falling back to an empty result on any
// non-2xx, and the dispatcher won't cache failures so the next call retries.
//
// URL shapes in the wild (all seen in the project's Google Sheet):
//   https://newschool.wd1.myworkdayjobs.com/en-US/External
//   https://mica.wd5.myworkdayjobs.com/Faculty?q=ux
//   https://willamette.wd501.myworkdayjobs.com/WillametteUniversityJobs
//   https://academyofartuniversity.wd5.myworkdayjobs.com/Academy_of_Art?q=faculty
//   https://bentley.wd503.myworkdayjobs.com/faculty
//   https://northeastern.wd1.myworkdayjobs.com/en-US/careers/jobs?q=...
//   https://usfca.wd5.myworkdayjobs.com/USF_Full-Time_Faculty
//   https://gvsu.wd1.myworkdayjobs.com/careers

const WORKDAY_HOST_RE = /(^|\.)myworkdayjobs\.com$/i;
const FETCH_TIMEOUT_MS = 10_000;
const PAGE_LIMIT = 20; // per request; Workday rejects limit>20 with HTTP 400 on at least newschool tenant

// Workday's job posting payload (only the fields we care about).
type WorkdayJobPosting = {
  title: string;
  externalPath: string; // e.g. "/en-US/External/job/Foo-Bar_R1234"
  locationsText?: string;
  postedOn?: string; // "Posted 5 Days Ago" / "Posted Yesterday"
  bulletFields?: string[]; // often [job id]
};

type WorkdayResponse = {
  total?: number;
  jobPostings?: WorkdayJobPosting[];
};

type WorkdayUrlParts = {
  host: string; // e.g. "newschool.wd1.myworkdayjobs.com"
  tenant: string; // e.g. "newschool"
  site: string; // e.g. "External"
  searchText: string; // from ?q=
  landingUrl: string; // URL to send as Referer
};

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Parse a Workday careers URL into the bits needed to hit the CXS API.
// The site segment is the first non-language path segment. Language prefixes
// (en-US, en-GB, fr-FR, etc.) are stripped so "/en-US/External" → site=External.
function parseWorkdayUrl(url: string): WorkdayUrlParts | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!WORKDAY_HOST_RE.test(u.hostname.toLowerCase())) return null;

  const host = u.hostname.toLowerCase();
  const tenant = host.split(".")[0];
  if (!tenant) return null;

  const segments = u.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;

  // Drop a leading language code like en-US.
  const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,4})?$/;
  let rest = [...segments];
  if (LANG_RE.test(rest[0])) rest = rest.slice(1);

  const site = rest[0];
  if (!site) return null;

  return {
    host,
    tenant,
    site,
    searchText: (u.searchParams.get("q") ?? "").trim(),
    landingUrl: url,
  };
}

async function postJson(
  url: string,
  body: unknown,
  referer: string
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: "POST",
      headers: {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Referer": referer,
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: "follow",
    });
  } finally {
    clearTimeout(timer);
  }
}

// "Posted Yesterday" / "Posted 5 Days Ago" / "Posted 30+ Days Ago" → ISO date.
// Workday exposes the literal string, not a real timestamp, so we approximate
// relative to today's date. Good enough for "is this recent?" filtering.
function parsePostedOn(postedOn: string | undefined): string | null {
  if (!postedOn) return null;
  const s = postedOn.toLowerCase();
  const now = new Date();
  const toIso = (d: Date) => d.toISOString().slice(0, 10);

  if (s.includes("today")) return toIso(now);
  if (s.includes("yesterday")) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return toIso(d);
  }
  const m = s.match(/(\d+)\+?\s+days?\s+ago/);
  if (m) {
    const days = parseInt(m[1], 10);
    const d = new Date(now);
    d.setDate(d.getDate() - days);
    return toIso(d);
  }
  const m2 = s.match(/(\d+)\+?\s+(months?|weeks?)\s+ago/);
  if (m2) {
    const n = parseInt(m2[1], 10);
    const unit = m2[2];
    const d = new Date(now);
    if (unit.startsWith("week")) d.setDate(d.getDate() - n * 7);
    else d.setMonth(d.getMonth() - n);
    return toIso(d);
  }
  return null;
}

function buildDetailUrl(parts: WorkdayUrlParts, externalPath: string): string {
  if (!externalPath) return "";
  // Workday job detail pages live at `{lang?}/{site}{externalPath}` — NOT at
  // the host root. Using only the externalPath yields a "Page not found" on
  // every tenant. We reconstruct the prefix from the landing URL's pathname,
  // stripping any trailing "/jobs" search-index segment that a few tenants
  // (e.g. Northeastern: /en-US/careers/jobs) tack on.
  try {
    const u = new URL(parts.landingUrl);
    const segs = u.pathname.split("/").filter(Boolean);
    if (segs.length > 0 && segs[segs.length - 1].toLowerCase() === "jobs") {
      segs.pop();
    }
    const prefix = segs.length > 0 ? "/" + segs.join("/") : "";
    return `https://${parts.host}${prefix}${externalPath}`;
  } catch {
    return `https://${parts.host}${externalPath}`;
  }
}

// Safety cap on pagination. 10 pages × 20 items = 200 jobs per tenant, which
// covers every school in the current sheet. Protects against runaway loops if
// `data.total` disagrees with `jobPostings.length`.
const MAX_PAGES = 10;

async function fetchWorkdayJobs(url: string): Promise<ParserResult> {
  const parts = parseWorkdayUrl(url);
  if (!parts) {
    return { jobs: [], candidateCount: 0 };
  }

  const apiUrl = `https://${parts.host}/wday/cxs/${parts.tenant}/${parts.site}/jobs`;

  // We deliberately do NOT forward `parts.searchText` (the ?q= from the
  // landing URL). Workday's server-side search narrows results to the literal
  // query — e.g. ?q=ux hides every "interaction design" role even if it's a
  // perfect match for our keyword list. Instead we fetch the full tenant job
  // list and let the shared `isRelevantJob()` filter do the narrowing,
  // matching the HTML-parser behavior. Cost: a few extra API requests per
  // tenant. Benefit: no false negatives from the URL's query.

  const byKey = new Map<string, Job>();
  let candidateCount = 0;
  let offset = 0;

  for (let page = 0; page < MAX_PAGES; page++) {
    const body = {
      appliedFacets: {},
      limit: PAGE_LIMIT,
      offset,
      searchText: "",
    };

    let data: WorkdayResponse;
    try {
      const res = await postJson(apiUrl, body, parts.landingUrl);
      if (!res.ok) {
        console.warn(
          `[workday] ${parts.tenant}/${parts.site} returned HTTP ${res.status} at offset ${offset}`
        );
        break;
      }
      data = (await res.json()) as WorkdayResponse;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[workday] fetch failed for ${apiUrl}: ${message}`);
      break;
    }

    const postings = data.jobPostings ?? [];
    if (postings.length === 0) break;
    candidateCount += postings.length;

    for (const p of postings) {
      const rawTitle = normalizeWhitespace(p.title || "");
      if (!rawTitle) continue;

      const detailUrl = buildDetailUrl(parts, p.externalPath || "");
      if (!detailUrl) continue;

      // Relevance gate: same keyword filter the HTML path uses.
      const haystack = `${rawTitle} ${p.locationsText ?? ""}`;
      if (!isRelevantJob(haystack)) continue;

      const title = truncate(displayTitle(rawTitle), 160);
      const category = detectCategory(title);
      const datePosted = parsePostedOn(p.postedOn);

      // Dedup keyed on ("", title, url) at this stage; the outer dispatcher
      // will rekey with institution before caching.
      const key = dedupKey("", title, detailUrl);
      if (byKey.has(key)) continue;

      byKey.set(key, {
        id: key,
        title,
        url: detailUrl,
        datePosted,
        category,
        location: normalizeWhitespace(p.locationsText ?? "") || undefined,
      });
    }

    offset += postings.length;
    if (typeof data.total === "number" && offset >= data.total) break;
  }

  // Enrich each job with workMode. Try title-keyword inference first
  // (free, instant), and for jobs that come back unknown, fetch the
  // Workday detail JSON in parallel to get the description and a
  // possible structured remoteType field. This catches MICA-style
  // postings where the title says "Adjunct Faculty, UX Design" but the
  // description hammers "asynchronous online" repeatedly.
  const jobs = [...byKey.values()];
  const needsEnrichment: Array<{
    job: Job;
    detailJsonUrl: string;
  }> = [];
  for (const j of jobs) {
    const titleMode = inferWorkModeFromText(j.title);
    if (titleMode) {
      j.workMode = titleMode;
      continue;
    }
    // Build the detail JSON URL by inserting the wday/cxs prefix into
    // the browser URL. Browser path: ".../{site}/job/{loc}/{slug}_{id}".
    // JSON path: ".../wday/cxs/{tenant}/{site}/job/{loc}/{slug}_{id}".
    const detailJsonUrl = browserUrlToDetailJson(parts, j.url);
    if (detailJsonUrl) {
      needsEnrichment.push({ job: j, detailJsonUrl });
    }
  }

  if (needsEnrichment.length > 0) {
    await Promise.all(
      needsEnrichment.map(async ({ job, detailJsonUrl }) => {
        const mode = await fetchWorkdayDetailWorkMode(parts, detailJsonUrl);
        if (mode) job.workMode = mode;
      })
    );
  }

  return { jobs, candidateCount };
}

// Insert /wday/cxs/{tenant} between the host and the rest of the
// browser-facing job URL to get the JSON detail endpoint.
function browserUrlToDetailJson(
  parts: WorkdayUrlParts,
  browserUrl: string
): string | null {
  try {
    const u = new URL(browserUrl);
    let path = u.pathname;
    // Strip leading "/{lang}" if present (e.g. "/en-US/...").
    path = path.replace(/^\/[a-z]{2}-[A-Z]{2}/, "");
    return `https://${parts.host}/wday/cxs/${parts.tenant}${path}`;
  } catch {
    return null;
  }
}

const DETAIL_FETCH_TIMEOUT_MS = 8_000;

async function fetchWorkdayDetailWorkMode(
  parts: WorkdayUrlParts,
  jsonUrl: string
): Promise<WorkMode | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DETAIL_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(jsonUrl, {
      headers: {
        Accept: "application/json",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0",
        Referer: parts.landingUrl,
      },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) return undefined;
    const data: { jobPostingInfo?: { remoteType?: string; jobDescription?: string } } =
      await res.json();
    const ji = data.jobPostingInfo ?? {};

    // Workday's structured remoteType is a free-text string when set
    // (e.g. "Remote", "Hybrid", "On-site"). Many tenants leave it empty.
    if (ji.remoteType) {
      const rt = ji.remoteType.toLowerCase();
      if (rt.includes("remote")) return "remote";
      if (rt.includes("hybrid")) return "hybrid";
      if (rt.includes("on-site") || rt.includes("onsite") || rt.includes("on site")) {
        return "onsite";
      }
    }

    // Description fallback. Strip HTML tags to plain text first.
    const desc = (ji.jobDescription ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    return inferWorkModeFromDescription(desc);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export const workdayParser: ParserConfig = {
  name: "workday",
  test: (url) => WORKDAY_HOST_RE.test(safeHost(url)),
  fetchJobs: fetchWorkdayJobs,
};
