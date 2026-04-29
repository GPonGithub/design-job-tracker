import { NextRequest, NextResponse } from "next/server";
import {
  readRange,
  SOURCE_TAB,
  LINKEDIN_TAB,
  SAVED_TAB,
} from "@/lib/googleSheets";
import { fetchCollegeJobs } from "@/lib/scraper";
import { classifyCandidates } from "@/lib/scraper/llmFilter";
import type { Job, ScrapeMeta } from "@/lib/scraper/types";
import {
  matchConnectionsForSchool,
  type ConnectionMatch,
  type LinkedInConnection,
} from "@/lib/connections";
import {
  annotateUrls,
  getJobHistory,
  isJobRecent,
  recordNewUrls,
} from "@/lib/jobHistory";

export const revalidate = 0;
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export type School = {
  id: string;
  name: string;
  shortCode?: string;
  url: string;
  location: string;
  region: string;
  category: string;
  priority: string; // col C
  programType: string; // col A
  jobs: Job[];
  // LinkedIn 1st-degree connections currently working at this school
  // (matched against the LINKEDIN_TAB sheet via the fuzzy matcher in
  // src/lib/connections.ts). Empty array if no connections uploaded
  // or no matches found. Sorted by last name.
  connections: ConnectionMatch[];
  _meta?: ScrapeMeta; // only populated when ?debug=1
};

// Read all LinkedIn connections from the sheet. Returns an empty list
// rather than throwing if the tab doesn't exist yet (first-time use).
async function readConnections(): Promise<LinkedInConnection[]> {
  try {
    const rows = await readRange(`${LINKEDIN_TAB}!A2:H10000`);
    if (rows.length === 0) return [];
    const out: LinkedInConnection[] = [];
    for (const row of rows) {
      const c: LinkedInConnection = {
        firstName: (row[0] ?? "").trim(),
        lastName: (row[1] ?? "").trim(),
        url: (row[2] ?? "").trim(),
        email: (row[3] ?? "").trim(),
        company: (row[4] ?? "").trim(),
        position: (row[5] ?? "").trim(),
        connectedOn: (row[6] ?? "").trim(),
      };
      if (c.firstName || c.lastName || c.url || c.company) out.push(c);
    }
    return out;
  } catch (err) {
    // If the tab simply doesn't exist yet, that's not an error — just
    // means the user hasn't uploaded their CSV. Log and return empty.
    console.warn(
      "[/api/schools] LinkedIn Connections tab read failed (probably not uploaded yet):",
      err instanceof Error ? err.message : err
    );
    return [];
  }
}

function isHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  return /^https?:\/\//i.test(value.trim());
}

// Read the Saved Job Opportunities tab and bucket each row by lowercased
// institution name. Used below to inject manually-saved jobs onto the
// matching company card — so jobs added via the "+ Save by URL" modal
// (and any other save path) appear on a card with the Save button already
// in the green/saved state.
//
// SAVED_TAB column layout (matches /api/save-job):
//   A: Date saved | B: Institution | C: Short code | D: Title | E: Category
//   F: URL        | G: Location    | H: Region     | I: Date posted | J: Work mode
async function readSavedJobsByInstitution(): Promise<
  Map<string, Job[]>
> {
  const map = new Map<string, Job[]>();
  let rows: string[][] = [];
  try {
    rows = await readRange(`${SAVED_TAB}!A2:Z`);
  } catch {
    return map; // tab may not exist yet
  }
  for (const row of rows) {
    const institution = (row[1] ?? "").toString().trim();
    const title = (row[3] ?? "").toString().trim();
    const url = (row[5] ?? "").toString().trim();
    if (!institution || !url || !title) continue;

    const category = (row[4] ?? "").toString().trim() || null;
    const location = (row[6] ?? "").toString().trim() || undefined;
    const datePosted = (row[8] ?? "").toString().trim() || null;
    const wmRaw = (row[9] ?? "").toString().trim().toLowerCase();
    let workMode: "remote" | "hybrid" | "onsite" | undefined;
    if (wmRaw === "remote") workMode = "remote";
    else if (wmRaw === "hybrid") workMode = "hybrid";
    else if (wmRaw === "on-site" || wmRaw === "onsite") workMode = "onsite";

    const job: Job = {
      id: url,
      title,
      url,
      datePosted,
      category,
      workMode,
      location,
    };
    const key = institution.toLowerCase();
    const arr = map.get(key) ?? [];
    arr.push(job);
    map.set(key, arr);
  }
  return map;
}

// Normalize a URL for cross-source dedup: lowercase + strip trailing slash.
function normalizeUrlForDedup(u: string): string {
  return u.toLowerCase().trim().replace(/\/+$/, "");
}

export async function GET(req: NextRequest) {
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  const debug = req.nextUrl.searchParams.get("debug") === "1";

  // LLM second-pass flags:
  //   ?llm=1         — run LLM filter, drop jobs it says aren't relevant
  //   ?llm=1&llmRelaxed=1 — run LLM filter, keep everything (annotate only)
  //   (default)      — regex-only, no LLM calls (fastest + free)
  // If ANTHROPIC_API_KEY is missing, the filter degrades to a no-op
  // regardless of these flags.
  const llm = req.nextUrl.searchParams.get("llm") === "1";
  const llmRelaxed = req.nextUrl.searchParams.get("llmRelaxed") === "1";

  try {
    // Design-tracker sheet column layout (set 2026-04-27):
    //   A: Name
    //   B: Active (filter: only include rows where B === "1")
    //   C: Sector
    //   D: Jobs Listing Page (single URL, no separate primary/fallback)
    //   E: Location
    //   F: Open Job Posting (a known active job URL — UI-only for now)
    //   G: Actions (CRM-style notes — UI-only)
    //   H: LinkedIn Contacts (manual contact names — UI-only)
    //   I: Phone number — UI-only
    //   J: Notes — UI-only
    // Read a generous range so newly-added rows appear automatically.
    const rows = await readRange(`${SOURCE_TAB}!A2:J100`);

    const baseSchools = rows
      .map((row) => {
        const name = (row[0] ?? "").toString().trim();
        const active = (row[1] ?? "").toString().trim();
        const sector = (row[2] ?? "").toString().trim();
        const url = (row[3] ?? "").toString().trim();
        const location = (row[4] ?? "").toString().trim();

        return {
          id: name,
          name,
          url: isHttpUrl(url) ? url : "",
          location,
          region: "", // design-tracker sheet has no region column
          category: sector,
          priority: active, // re-using existing field name; UI shows "1"=active
          programType: "",
        };
      })
      .filter((s) => s.name && s.url && s.priority === "1");

    // Read LinkedIn connections in parallel with the scrape. Cheap (one
    // sheet read) and lets us attach `connections[]` per school below
    // without paying for a sequential round-trip.
    const connectionsP = readConnections();

    // First pass: scrape each school. Jobs here have already passed the
    // regex relevance filter; nothing is LLM-annotated yet.
    const withJobs: School[] = await Promise.all(
      baseSchools.map(async (s) => {
        const result = await fetchCollegeJobs(s.url, {
          refresh,
          institution: s.name,
        });
        return {
          ...s,
          jobs: result.jobs,
          connections: [] as ConnectionMatch[],
          ...(debug ? { _meta: result.meta } : {}),
        };
      })
    );

    // Attach LinkedIn matches now that both the school list and the
    // connection snapshot are ready.
    const allConnections = await connectionsP;
    if (allConnections.length > 0) {
      for (const school of withJobs) {
        school.connections = matchConnectionsForSchool(
          school.name,
          allConnections
        );
      }
    }

    // Optional LLM second pass across ALL schools at once. Batching here
    // rather than per-school keeps HTTP round-trips and token overhead low —
    // a typical refresh sends ~30 candidates total, which is 3 batches of 10.
    if (llm) {
      // Build a flat candidate list with back-pointers into the school array.
      type FlatCand = { schoolIdx: number; jobIdx: number };
      const flat: FlatCand[] = [];
      const candInputs: Array<{
        title: string;
        institution: string;
        url: string;
        regexPassed: boolean;
      }> = [];
      for (let si = 0; si < withJobs.length; si++) {
        const school = withJobs[si];
        for (let ji = 0; ji < school.jobs.length; ji++) {
          flat.push({ schoolIdx: si, jobIdx: ji });
          candInputs.push({
            title: school.jobs[ji].title,
            institution: school.name,
            url: school.jobs[ji].url,
            regexPassed: true,
          });
        }
      }

      const decisions = await classifyCandidates(candInputs);

      // Annotate each job with its decision, and (unless relaxed) drop jobs
      // the LLM says aren't relevant.
      for (let si = 0; si < withJobs.length; si++) {
        const keep: Job[] = [];
        for (let ji = 0; ji < withJobs[si].jobs.length; ji++) {
          // Find this job's position in the flat array.
          const flatIdx = flat.findIndex(
            (f) => f.schoolIdx === si && f.jobIdx === ji
          );
          const decision = flatIdx >= 0 ? decisions[flatIdx] : null;
          const original = withJobs[si].jobs[ji];
          // Parser-set workMode wins (it had structured-field or
          // detail-fetch evidence); fall back to LLM-inferred workMode
          // when the parser left it blank.
          const job: Job = {
            ...original,
            _llm: decision ?? null,
            workMode: original.workMode ?? decision?.workMode,
          };
          if (decision && !decision.relevant && !llmRelaxed) continue;
          keep.push(job);
        }
        withJobs[si].jobs = keep;
      }
    }

    // Cadence / history pass — annotate each surviving job with isNew
    // (was the URL first seen within the last 7 days?) and write any
    // new URLs to the Job History sheet so subsequent scrapes can
    // distinguish them from existing postings. Runs AFTER the LLM
    // filter so we only record URLs that actually surface to the user.
    try {
      const history = await getJobHistory();
      const allUrls: string[] = [];
      for (const school of withJobs) {
        for (const j of school.jobs) allUrls.push(j.url);
      }
      const { annotated, toWrite } = annotateUrls(history, allUrls);
      // Walk in the same order so we can assign back without rebuilding.
      // Recency policy: prefer the parser-extracted post date when
      // available; fall back to FirstSeenAt for sources that don't
      // expose one. Both checked against the 30-day window.
      let cursor = 0;
      for (const school of withJobs) {
        for (let i = 0; i < school.jobs.length; i++) {
          const job = school.jobs[i];
          school.jobs[i] = {
            ...job,
            isNew: isJobRecent(job.datePosted, annotated[cursor].firstSeenAt),
          };
          cursor++;
        }
      }
      // Fire-and-forget the write so we don't pay sheet write latency
      // on every page load. Errors are logged but don't fail the
      // request — at worst the job re-flags as new on the next scrape.
      if (toWrite.length > 0) {
        recordNewUrls(toWrite).catch((err) =>
          console.warn("[/api/schools] history write failed:", err)
        );
      }
    } catch (err) {
      console.warn(
        "[/api/schools] history annotation skipped:",
        err instanceof Error ? err.message : err
      );
    }

    // Inject manually-saved jobs onto matching company cards. Runs AFTER
    // the LLM filter and history pass so manually-saved jobs are exempt
    // from both — they're already user-curated and we don't want to
    // re-classify them or flag them as "new" on every page load.
    //
    // Matching is by lowercased institution name. Dedup is by normalized
    // URL so a scraped job + a manual save of the same URL only renders
    // once.
    try {
      const savedByInst = await readSavedJobsByInstitution();
      if (savedByInst.size > 0) {
        for (const school of withJobs) {
          const savedForThis = savedByInst.get(school.name.toLowerCase());
          if (!savedForThis || savedForThis.length === 0) continue;
          const existingUrls = new Set(
            school.jobs.map((j) => normalizeUrlForDedup(j.url))
          );
          for (const sj of savedForThis) {
            if (existingUrls.has(normalizeUrlForDedup(sj.url))) continue;
            school.jobs.push(sj);
            existingUrls.add(normalizeUrlForDedup(sj.url));
          }
        }
      }
    } catch (err) {
      console.warn(
        "[/api/schools] saved-job injection skipped:",
        err instanceof Error ? err.message : err
      );
    }

    return NextResponse.json({
      schools: withJobs,
      refreshed: refresh,
      llmApplied: llm,
    });
  } catch (err) {
    console.error("GET /api/schools failed:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: "Failed to load schools.", detail: message },
      { status: 500 }
    );
  }
}
