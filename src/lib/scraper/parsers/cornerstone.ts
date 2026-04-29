import type { Job, ParserConfig, ParserResult } from "../types";
import { isRelevantJob } from "../keywords";
import { detectCategory } from "../detectCategory";
import { dedupKey, displayTitle, normalizeWhitespace, truncate } from "../normalize";

// Cornerstone OnDemand (CSOD) hosts careers sites for many universities at
// {tenant}.csod.com/ux/ats/careersite/{siteId}/home?c={clientCode}. Schools
// in the project's sheet that use CSOD:
//
//   artcenter.csod.com     — ArtCenter College of Design
//   seattleu.csod.com      — Cornish / Seattle U
//   otis.csod.com          — Otis College of Art and Design
//   fhda.csod.com          — Foothill-De Anza Community College District
//                            (shared tenant for both De Anza and Foothill)
//
// The page is a React SPA — the generic cheerio parser sees an empty shell.
// Behind the scenes the app POSTs to a JSON search endpoint:
//
//   POST https://{tenant}.csod.com/services/x/career-site/v1/search
//
// The endpoint requires:
//   1. Bearer token (JWT) embedded in the landing page HTML as
//      `csod.context.token`. Short-lived (~1h) so we grab a fresh one on
//      each scrape.
//   2. Session cookies (AWSALB, ASP.NET_SessionId, cscx) set by loading
//      the landing page. The token alone returns 401.
//   3. Body shape: { CareerSiteId, CultureName, CultureId, PageNumber, PageSize }
//      where PageNumber is 1-based (NOT 0-based — this is the subtle trap
//      that swallowed two hours of debugging). Omitting PageSize returns
//      only facet counts; omitting PageNumber returns 0 requisitions.
//
// Response: { data: { totalCount, requisitions: [{ requisitionId,
//   displayJobTitle, postingEffectiveDate, locations: [...] }] } }
//
// Detail URL format:
//   https://{tenant}.csod.com/ux/ats/careersite/{siteId}/job/{requisitionId}?c={clientCode}

const CSOD_HOST_RE = /(^|\.)csod\.com$/i;
const FETCH_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 20;
const MAX_PAGES = 10; // safety cap: 200 jobs/tenant

type CsodUrlParts = {
  host: string;       // e.g. "artcenter.csod.com"
  tenant: string;     // e.g. "artcenter"
  siteId: number;     // e.g. 7
  clientCode: string; // e.g. "artcenter" (from ?c=)
  landingUrl: string; // full URL to send as Referer
};

type CsodLocation = {
  city?: string;
  state?: string;
  country?: string;
};

type CsodRequisition = {
  requisitionId: number;
  displayJobTitle: string;
  postingEffectiveDate?: string; // "4/7/2026"
  locations?: CsodLocation[];
};

type CsodSearchResponse = {
  status?: number;
  data?: {
    totalCount?: number;
    requisitions?: CsodRequisition[];
  };
};

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Parse: https://{tenant}.csod.com/ux/ats/careersite/{siteId}/home?c={clientCode}
function parseCsodUrl(url: string): CsodUrlParts | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!CSOD_HOST_RE.test(u.hostname.toLowerCase())) return null;

  const host = u.hostname.toLowerCase();
  const tenant = host.split(".")[0];
  if (!tenant) return null;

  // Path should contain /careersite/{siteId}/
  const siteMatch = u.pathname.match(/\/careersite\/(\d+)\//i);
  if (!siteMatch) return null;
  const siteId = parseInt(siteMatch[1], 10);
  if (!Number.isFinite(siteId)) return null;

  // Client code from ?c=; fall back to tenant (usually identical).
  const clientCode = u.searchParams.get("c") || tenant;

  return {
    host,
    tenant,
    siteId,
    clientCode,
    landingUrl: url,
  };
}

// "MM/dd/yyyy" → "yyyy-MM-dd". Returns null on any parsing trouble.
function normalizePostingDate(s: string | undefined): string | null {
  if (!s) return null;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const month = m[1].padStart(2, "0");
  const day = m[2].padStart(2, "0");
  return `${m[3]}-${month}-${day}`;
}

async function fetchLandingPage(
  parts: CsodUrlParts
): Promise<{ token: string; cookieHeader: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(parts.landingUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0",
        "Accept": "text/html,application/xhtml+xml",
      },
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(
        `[cornerstone] landing HTTP ${res.status} for ${parts.tenant}/${parts.siteId}`
      );
      return null;
    }

    // Extract Set-Cookie values (Node's fetch exposes getSetCookie() on
    // Headers; if unavailable, fall back to the combined header).
    const setCookies: string[] =
      typeof (res.headers as unknown as { getSetCookie?: () => string[] })
        .getSetCookie === "function"
        ? (res.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : (() => {
            const raw = res.headers.get("set-cookie");
            return raw ? [raw] : [];
          })();

    const cookieHeader = setCookies
      .map((c) => c.split(";")[0])
      .filter(Boolean)
      .join("; ");

    const html = await res.text();
    const tokenMatch = html.match(/"token":"([^"]+)"/);
    if (!tokenMatch) {
      console.warn(
        `[cornerstone] no token in landing page for ${parts.tenant}/${parts.siteId}`
      );
      return null;
    }

    return { token: tokenMatch[1], cookieHeader };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[cornerstone] landing fetch failed: ${msg}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function postSearch(
  parts: CsodUrlParts,
  token: string,
  cookieHeader: string,
  pageNumber: number
): Promise<CsodSearchResponse | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://${parts.host}/services/x/career-site/v1/search`,
      {
        method: "POST",
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`,
          "Cookie": cookieHeader,
          "Referer": parts.landingUrl,
          "Origin": `https://${parts.host}`,
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0",
        },
        body: JSON.stringify({
          CareerSiteId: parts.siteId,
          CultureName: "en-US",
          CultureId: 1,
          PageNumber: pageNumber, // 1-based!
          PageSize: PAGE_SIZE,
        }),
        signal: controller.signal,
        redirect: "follow",
      }
    );
    if (!res.ok) {
      console.warn(
        `[cornerstone] ${parts.tenant}/${parts.siteId} search HTTP ${res.status} page=${pageNumber}`
      );
      return null;
    }
    return (await res.json()) as CsodSearchResponse;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[cornerstone] search failed for ${parts.tenant}/${parts.siteId}: ${msg}`
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildDetailUrl(parts: CsodUrlParts, requisitionId: number): string {
  return `https://${parts.host}/ux/ats/careersite/${parts.siteId}/job/${requisitionId}?c=${encodeURIComponent(parts.clientCode)}`;
}

async function fetchCornerstoneJobs(url: string): Promise<ParserResult> {
  const parts = parseCsodUrl(url);
  if (!parts) return { jobs: [], candidateCount: 0 };

  const auth = await fetchLandingPage(parts);
  if (!auth) return { jobs: [], candidateCount: 0 };

  const byKey = new Map<string, Job>();
  let candidateCount = 0;

  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await postSearch(parts, auth.token, auth.cookieHeader, page);
    if (!response || !response.data) break;

    const reqs = response.data.requisitions ?? [];
    if (reqs.length === 0) break;
    candidateCount += reqs.length;

    for (const r of reqs) {
      const rawTitle = normalizeWhitespace(r.displayJobTitle || "");
      if (!rawTitle) continue;

      const detailUrl = buildDetailUrl(parts, r.requisitionId);

      // Build a location string for the relevance haystack so location-only
      // keyword matches still benefit from keyword filtering.
      const loc = (r.locations ?? [])
        .map((l) =>
          [l.city, l.state, l.country].filter(Boolean).join(" ")
        )
        .filter(Boolean)
        .join(" ");
      const haystack = `${rawTitle} ${loc}`;

      if (!isRelevantJob(haystack)) continue;

      const title = truncate(displayTitle(rawTitle), 160);
      const category = detectCategory(rawTitle);
      const datePosted = normalizePostingDate(r.postingEffectiveDate);

      const key = dedupKey("", title, detailUrl);
      if (byKey.has(key)) continue;

      // Click-through points to the public career portal (the sheet URL),
      // NOT the per-requisition detail URL. CSOD detail URLs 302-redirect
      // to /common/restrictedarea.aspx (SAML SSO) for unauthenticated users,
      // which makes them unusable from the dashboard. Sending users to the
      // career portal lets them search by title and reach the real posting.
      // detailUrl is still used above for dedup so identically-titled jobs
      // remain distinguishable.
      byKey.set(key, {
        id: key,
        title,
        url: parts.landingUrl,
        datePosted,
        category,
      });
    }

    // Stop when we've fetched everything the server says exists.
    const total = response.data.totalCount;
    if (typeof total === "number" && candidateCount >= total) break;
  }

  return { jobs: [...byKey.values()], candidateCount };
}

export const cornerstoneParser: ParserConfig = {
  name: "cornerstone",
  test: (url) => CSOD_HOST_RE.test(safeHost(url)),
  fetchJobs: fetchCornerstoneJobs,
};
