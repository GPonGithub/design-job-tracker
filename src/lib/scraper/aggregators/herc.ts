import * as cheerio from "cheerio";
import { isRelevantJob } from "../keywords";
import { dedupKey, normalizeWhitespace, truncate } from "../normalize";
import { inferWorkModeFromText } from "../workMode";
import type {
  AggregatorJob,
  AggregatorCredentials,
  AggregatorFetchOptions,
  AggregatorParserConfig,
  AggregatorParserResult,
} from "./types";

// HERC Jobs (https://www.hercjobs.org / https://main.hercjobs.org) is the
// Higher Education Recruitment Consortium board. Listings are publicly
// browsable — login is required only to apply, save searches, or get
// personalized recommendations.
//
// We log in anyway (when credentials are provided) so we can:
//   1. Generalize the auth pattern for other login-gated boards (CAA next).
//   2. Pick up any member-only fields HERC may expose for logged-in users.
//   3. Keep the door open for using HERC's "saved jobs" / alerts later.
//
// If credentials are missing or login fails, we fall back to anonymous
// scraping — listings still come through, just without the member context.
//
// Auth flow (reverse-engineered from the login page form):
//   1. GET https://main.hercjobs.org/jobseekers/myaccount/signIn/
//      → sets initial cookies (NAYLOR_AUTH_PKT short token, BTIBROWSERDATA)
//   2. POST https://main.hercjobs.org/jobseekers/myaccount/signIn/
//      Form fields:
//        person_login_email = <username>
//        person_login_password = <password>
//        person_login_attempt = "Sign In"
//        org = "698939"   (HERC's BTI org id, embedded in the form)
//        person_login_password_required = (validation hint, can pass through)
//      → on success NAYLOR_AUTH_PKT swells from ~80 chars to ~700 chars
//        (the new value is the auth token).
//   3. Use the resulting cookie jar for subsequent /jobs?... requests.
//
// Search:
//   GET https://main.hercjobs.org/jobs?keywords=<term>&page=N
//   Server-rendered HTML. Each result is:
//     <div class="card position-relative">
//       <div class="card-body bti-job-search-row" data-job="22084606">
//         .card-title a   → title + relative href to /jobs/<id>/<slug>
//         .card-subtitle  → institution
//         .card-text      → location ("City, State")
// (No posted date in the listing — would require detail-page fetch.)

const HERC_HOSTS = new Set([
  "www.hercjobs.org",
  "hercjobs.org",
  "main.hercjobs.org",
]);
const ORIGIN = "https://main.hercjobs.org";
const SIGNIN_URL = `${ORIGIN}/jobseekers/myaccount/signIn/`;
const SEARCH_URL = `${ORIGIN}/jobs`;
const ORG_ID = "698939";
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGES = 5; // 25 results/page × 5 pages = 125 max per keyword
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) FacultyJobTracker/1.0";

// Same fan-out terms as AcademicCareers — HERC's keyword search is broad,
// so multiple targeted queries surface more relevant matches than one.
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

// Cookie jar — minimal in-memory implementation. We only need to round-trip
// Set-Cookie/Cookie headers, not parse domain rules, since all requests are
// to a single host. fetch() doesn't ship a cookie jar by default in Node.
class CookieJar {
  private store = new Map<string, string>();

  // Update jar from a Set-Cookie response header (or its getSetCookie()
  // equivalent in modern Node fetch).
  ingest(setCookies: string[]) {
    for (const raw of setCookies) {
      // raw looks like "NAME=value; Path=/; HttpOnly; Secure"
      const firstPart = raw.split(";")[0]?.trim();
      if (!firstPart) continue;
      const eq = firstPart.indexOf("=");
      if (eq < 0) continue;
      const name = firstPart.slice(0, eq).trim();
      const value = firstPart.slice(eq + 1).trim();
      if (!name) continue;
      // value may be empty (cookie deletion) — store anyway so we don't
      // resend a stale value on the next request.
      this.store.set(name, value);
    }
  }

  // Render as a single Cookie request header value: "n1=v1; n2=v2".
  toHeader(): string {
    const out: string[] = [];
    for (const [k, v] of this.store) out.push(`${k}=${v}`);
    return out.join("; ");
  }

  has(name: string): boolean {
    return this.store.has(name);
  }
}

// Pull Set-Cookie values out of a Response. Modern Node fetch exposes
// getSetCookie(); fall back to combined header for older runtimes.
function getSetCookies(res: Response): string[] {
  const h = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === "function") return h.getSetCookie();
  const combined = res.headers.get("set-cookie");
  return combined ? [combined] : [];
}

// Session cache — login is expensive (two HTTP round-trips) and the
// resulting cookie jar is reusable across keyword fan-out within a single
// scrape. Key by username so multi-tenant deployments stay isolated.
type Session = { jar: CookieJar; createdAt: number };
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 min — well under typical idle timeout
const sessionCache = new Map<string, Session>();

function getCachedSession(username: string): Session | null {
  const hit = sessionCache.get(username);
  if (!hit) return null;
  if (Date.now() - hit.createdAt > SESSION_TTL_MS) {
    sessionCache.delete(username);
    return null;
  }
  return hit;
}

async function login(creds: AggregatorCredentials): Promise<CookieJar | null> {
  const jar = new CookieJar();

  // Step 1 — GET signin page to seed cookies (NAYLOR_AUTH_PKT short token).
  try {
    const initRes = await fetch(SIGNIN_URL, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });
    if (!initRes.ok) {
      console.warn(`[herc] login init HTTP ${initRes.status}`);
      return null;
    }
    jar.ingest(getSetCookies(initRes));
  } catch (err) {
    console.warn(
      `[herc] login init failed: ${err instanceof Error ? err.message : err}`
    );
    return null;
  }

  // Step 2 — POST credentials. The form expects URL-encoded body.
  try {
    const body = new URLSearchParams();
    body.set("person_login_email", creds.username);
    body.set("person_login_password", creds.password);
    body.set("person_login_attempt", "Sign In");
    body.set("org", ORG_ID);
    body.set("person_login_password_required", "You must enter a password.");

    const postRes = await fetch(SIGNIN_URL, {
      method: "POST",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: jar.toHeader(),
        Referer: SIGNIN_URL,
        Origin: ORIGIN,
      },
      body: body.toString(),
      redirect: "follow",
    });
    if (!postRes.ok) {
      console.warn(`[herc] login POST HTTP ${postRes.status}`);
      return null;
    }
    jar.ingest(getSetCookies(postRes));

    // Verify by fetching the account page — a logged-in session lands on
    // the welcome page; a failed login lands back on signIn/index.cfm.
    const checkRes = await fetch(`${ORIGIN}/jobseekers/myaccount/`, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        Cookie: jar.toHeader(),
      },
      redirect: "follow",
    });
    if (!checkRes.ok) {
      console.warn(`[herc] post-login check HTTP ${checkRes.status}`);
      return null;
    }
    jar.ingest(getSetCookies(checkRes));
    const html = await checkRes.text();
    if (!/sign.?out|welcome[^<]{0,40}/i.test(html)) {
      console.warn(
        `[herc] login appears to have failed (no Sign Out / Welcome marker)`
      );
      return null;
    }

    return jar;
  } catch (err) {
    console.warn(
      `[herc] login POST failed: ${err instanceof Error ? err.message : err}`
    );
    return null;
  }
}

async function fetchSearchPage(
  term: string,
  page: number,
  jar: CookieJar | null
): Promise<string | null> {
  const params = new URLSearchParams();
  params.set("keywords", term);
  if (page > 1) params.set("page", String(page));
  const url = `${SEARCH_URL}?${params.toString()}`;

  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "text/html,application/xhtml+xml",
  };
  if (jar) headers.Cookie = jar.toHeader();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
      redirect: "follow",
    });
    if (!res.ok) {
      console.warn(`[herc] HTTP ${res.status} term="${term}" page=${page}`);
      return null;
    }
    if (jar) jar.ingest(getSetCookies(res));
    return await res.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[herc] fetch failed term="${term}" page=${page}: ${msg}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type ParsedListing = {
  jobId: string;
  title: string;
  url: string;
  institution: string;
  location: string;
};

function parseListings(html: string): ParsedListing[] {
  const $ = cheerio.load(html);
  const out: ParsedListing[] = [];
  $(".bti-job-search-row").each((_, el) => {
    const $el = $(el);
    const jobId = ($el.attr("data-job") || "").trim();
    const $titleLink = $el.find(".card-title a").first();
    const titleText = normalizeWhitespace($titleLink.text());
    let href = ($titleLink.attr("href") || "").trim();
    if (!titleText || !href) return;
    if (href.startsWith("/")) href = `${ORIGIN}${href}`;
    const institution = normalizeWhitespace(
      $el.find(".card-subtitle").first().text()
    );
    const location = normalizeWhitespace(
      $el.find(".card-text").first().text()
    );
    out.push({ jobId, title: titleText, url: href, institution, location });
  });
  return out;
}

async function fetchHercJobs(
  _url: string,
  sourceName: string,
  options?: AggregatorFetchOptions
): Promise<AggregatorParserResult> {
  // Auth (best-effort — we still scrape if login fails, since listings
  // are public anyway).
  let jar: CookieJar | null = null;
  if (options?.credentials?.username && options?.credentials?.password) {
    const u = options.credentials.username;
    const cached = getCachedSession(u);
    if (cached) {
      jar = cached.jar;
    } else {
      jar = await login(options.credentials);
      if (jar) sessionCache.set(u, { jar, createdAt: Date.now() });
    }
  }

  const byKey = new Map<string, AggregatorJob>();
  let candidateCount = 0;

  // Fan-out keyword searches — keyword loop sequential per term to honor
  // pagination's "stop on empty page" rule, but keywords run concurrently.
  await Promise.all(
    KEYWORDS.map(async (term) => {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const html = await fetchSearchPage(term, page, jar);
        if (!html) break;
        const listings = parseListings(html);
        if (listings.length === 0) break;
        candidateCount += listings.length;

        for (const r of listings) {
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
            datePosted: null, // not exposed on the listing card
            category: null,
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

export const hercParser: AggregatorParserConfig = {
  name: "HERC Jobs",
  test: (url) => HERC_HOSTS.has(safeHost(url)),
  fetchJobs: fetchHercJobs,
};
