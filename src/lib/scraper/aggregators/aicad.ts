import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import { inferWorkModeFromText, workModeFromNiceboard } from "../workMode";
import type {
  AggregatorJob,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// AICAD Job Board (https://jobs.aicad.org) is hosted on Niceboard, a
// SaaS job-board platform. The board is a Vue.js SPA that fetches its
// listings from `/api/jobs` with a fully-populated filters payload —
// the API rejects partial requests with `{ success: false, error: "validation" }`.
//
// The board is small (currently ~5 active jobs as of 2026-04-25) and
// trends toward admin/executive postings; faculty hits will be sparse but
// 100% on-target when they do appear (every employer is an art/design
// school in the AICAD consortium).
//
// Endpoint:
//   GET https://jobs.aicad.org/api/jobs?<full filter set>
// Filter shape (all required, even when empty — that's what the validator wants):
//   company=all
//   jobtype=[]  category=[]  secondary_category=[]  tags=[]
//   city=[]  state=[]  country=[]
//   remote_ok=false  remote_only=false
//   salary_timeframe=  salary_min=  salary_max=
//   keyword=
//   custom_fields={}
//   limit=100  page=1  sortby=newest
//
// Response (subset):
//   { jobs: [ { id, slug, title, location_name, company_name, company_slug,
//              published_at, expires_on, category: {name, slug},
//              jobtype: {name, slug}, salary_min, salary_max,
//              salary_currency, anonymity_enabled, ... } ],
//     count: <total> }
//
// Detail URL format (from the front-end's getJobLink):
//   anon-disabled: /job/{id}-{slug}-{company_slug}
//   anon-enabled:  /job/{id}-{slug}

const AICAD_HOSTS = new Set(["jobs.aicad.org"]);
const API_PATH = "/api/jobs";
const FETCH_TIMEOUT_MS = 15_000;
const PAGE_LIMIT = 100; // AICAD has ~5 jobs total today; one page covers it.
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0";

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

type NiceboardCategory = { id: number; name: string; slug: string };
type NiceboardJobtype = { id: number; name: string; slug: string };

type NiceboardJob = {
  id: number;
  uid: string;
  title: string;
  slug: string;
  location_name?: string;
  company_name?: string;
  company_slug?: string;
  anonymity_enabled?: boolean;
  published_at?: string;
  expires_on?: string;
  category?: NiceboardCategory | null;
  jobtype?: NiceboardJobtype | null;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string;
  salary_timeframe?: string | null;
  is_remote?: boolean;
  remote_only?: boolean;
};

type NiceboardResponse = {
  jobs?: NiceboardJob[];
  count?: number;
};

function buildSearchUrl(origin: string): string {
  // The Niceboard validator demands every filter, even empty. Encoding the
  // empty arrays as JSON strings is what the front-end does and what gets
  // accepted server-side.
  const params = new URLSearchParams();
  params.set("company", "all");
  params.set("jobtype", "[]");
  params.set("category", "[]");
  params.set("secondary_category", "[]");
  params.set("tags", "[]");
  params.set("city", "[]");
  params.set("state", "[]");
  params.set("country", "[]");
  params.set("remote_ok", "false");
  params.set("remote_only", "false");
  params.set("salary_timeframe", "");
  params.set("salary_min", "");
  params.set("salary_max", "");
  params.set("keyword", "");
  params.set("custom_fields", "{}");
  params.set("limit", String(PAGE_LIMIT));
  params.set("page", "1");
  params.set("sortby", "newest");
  return `${origin}${API_PATH}?${params.toString()}`;
}

async function fetchListings(origin: string): Promise<NiceboardJob[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(buildSearchUrl(origin), {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, text/plain, */*",
        Referer: `${origin}/`,
      },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(`[aicad] search HTTP ${res.status}`);
      return [];
    }
    const data = (await res.json()) as NiceboardResponse;
    if (!Array.isArray(data.jobs)) {
      console.warn(`[aicad] search returned no jobs array`);
      return [];
    }
    return data.jobs;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[aicad] search failed: ${msg}`);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function buildDetailUrl(origin: string, j: NiceboardJob): string {
  const base = `${origin}/job/`;
  if (!j.anonymity_enabled && j.company_slug) {
    return `${base}${j.id}-${j.slug}-${j.company_slug}`;
  }
  return `${base}${j.id}-${j.slug}`;
}

function isoToDate(s: string | undefined): string | null {
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

// Render salary as a short user-facing string. Returns null if the post
// didn't disclose a salary, which is the common case.
function formatSalary(j: NiceboardJob): string | null {
  if (j.salary_min == null && j.salary_max == null) return null;
  const cur = j.salary_currency || "USD";
  const fmt = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
  if (j.salary_min != null && j.salary_max != null) {
    return `${fmt(j.salary_min)}–${fmt(j.salary_max)} ${cur}`;
  }
  const single = j.salary_min ?? j.salary_max;
  return single != null ? `${fmt(single)} ${cur}` : null;
}

async function fetchAicadJobs(
  url: string,
  sourceName: string
): Promise<AggregatorParserResult> {
  // Origin = scheme + host. We accept any AICAD URL since the API path is
  // fixed. Future: if we extend to other Niceboard-hosted boards, this
  // adapter becomes "niceboard" and the host check becomes a list.
  let origin: string;
  try {
    const u = new URL(url);
    origin = `${u.protocol}//${u.host}`;
  } catch {
    return { jobs: [], candidateCount: 0 };
  }

  const raw = await fetchListings(origin);
  const byKey = new Map<string, AggregatorJob>();
  let candidateCount = 0;

  for (const r of raw) {
    candidateCount++;

    const rawTitle = normalizeWhitespace(r.title || "");
    if (!rawTitle) continue;

    const institution = normalizeWhitespace(r.company_name || "");
    const location = r.location_name || "";

    // Niceboard surfaces a category field (e.g. "Faculty", "Executive",
    // "Administrative"). We pass it through the keyword filter alongside
    // the title — many faculty hits will have generic titles where the
    // category provides the disambiguating signal.
    const haystack = `${rawTitle} ${institution} ${r.category?.name ?? ""}`;
    if (!isRelevantJob(haystack)) continue;

    const detailUrl = buildDetailUrl(origin, r);
    const title = truncate(rawTitle, 200);
    const id = dedupKey(institution, title, detailUrl);
    if (byKey.has(id)) continue;

    const workMode =
      workModeFromNiceboard(r.is_remote, r.remote_only) ??
      inferWorkModeFromText(rawTitle);

    byKey.set(id, {
      id,
      title,
      url: detailUrl,
      source: sourceName,
      institution,
      location,
      datePosted: isoToDate(r.published_at),
      category: r.category?.name ?? null,
      salary: formatSalary(r),
      applyByDate: isoToDate(r.expires_on),
      workMode,
    });
  }

  return { jobs: [...byKey.values()], candidateCount };
}

export const aicadParser: AggregatorParserConfig = {
  name: "AICAD Job Board",
  test: (url) => AICAD_HOSTS.has(safeHost(url)),
  fetchJobs: fetchAicadJobs,
};
