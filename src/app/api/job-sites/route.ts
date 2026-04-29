import { NextRequest } from "next/server";
import { readRange, JOB_SITES_TAB } from "@/lib/googleSheets";
import { fetchAggregatorJobs } from "@/lib/scraper/aggregators";
import type {
  AggregatorJob,
  JobSite,
  AggregatorScrapeMeta,
  AggregatorCredentials,
} from "@/lib/scraper/aggregators/types";
import { classifyCandidates } from "@/lib/scraper/llmFilter";
import {
  annotateUrls,
  getJobHistory,
  isJobRecent,
  recordNewUrls,
} from "@/lib/jobHistory";

export const revalidate = 0;
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function isHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  return /^https?:\/\//i.test(value.trim());
}

// Streaming /api/job-sites — emits NDJSON so the client can render each
// aggregator card as soon as it's done scraping, instead of waiting for
// the slowest source (HERC). Three message types:
//
//   { "type": "manifest", "sites": [<JobSite stub>, ...] }
//     — first message. All sites in sheet order, jobs[] empty. Lets the
//       client lay out cards immediately and show per-card pending states.
//
//   { "type": "site", "site": <JobSite> }
//     — emitted whenever one site finishes scraping (and LLM filtering, if
//       enabled). Replaces the matching stub in the manifest.
//
//   { "type": "done" }
//     — terminal. Client clears the global loading state.
//
// Query params: ?refresh=1, ?debug=1, ?llm=1, ?llmRelaxed=1 — same as
// before. ?stream=0 falls back to the old single-shot JSON response (kept
// for curl/debug ergonomics — UI always uses streaming).
//
// Sheet column layout (Job Sites tab):
//   A — Usefullness ("1"/"2" scrape, blank skip)
//   B — Name (used as JobSite.name and AggregatorJob.source)
//   C — Base URL (homepage; fallback when D/E are empty)
//   D — Specific URL (preferred; pre-filtered)
//   E — Secondary URL (alternate filter; unioned with D)
//   F — Instructions (notes; not parsed)
//   G — Username (login-gated sites)
//   H — Password (ditto)

type SiteRow = {
  id: string;
  name: string;
  baseUrl: string;
  specificUrl: string;
  secondaryUrl: string;
  instructions: string;
  usefulness: string;
  requiresLogin: boolean;
  credentials?: AggregatorCredentials;
};

function makeStub(s: SiteRow): JobSite {
  return {
    id: s.id,
    name: s.name,
    baseUrl: s.baseUrl,
    specificUrl: s.specificUrl,
    secondaryUrl: s.secondaryUrl,
    instructions: s.instructions,
    usefulness: s.usefulness,
    requiresLogin: s.requiresLogin,
    jobs: [],
  };
}

async function processSite(
  s: SiteRow,
  opts: {
    refresh: boolean;
    llm: boolean;
    llmRelaxed: boolean;
    debug: boolean;
    history: Map<string, number>;
    pendingHistoryWrites: Array<{ url: string; firstSeenAt: number }>;
  }
): Promise<JobSite> {
  const stub = makeStub(s);

  if (s.usefulness !== "1" && s.usefulness !== "2") return stub;

  const filteredUrls = [s.specificUrl, s.secondaryUrl].filter((u) =>
    isHttpUrl(u)
  );
  const urls =
    filteredUrls.length > 0
      ? filteredUrls
      : isHttpUrl(s.baseUrl)
        ? [s.baseUrl]
        : [];

  if (urls.length === 0) return stub;

  const byKey = new Map<string, AggregatorJob>();
  const metas: AggregatorScrapeMeta[] = [];
  for (const url of urls) {
    const r = await fetchAggregatorJobs(url, s.name, {
      refresh: opts.refresh,
      credentials: s.credentials,
    });
    metas.push(r.meta);
    for (const j of r.jobs) {
      if (!byKey.has(j.id)) byKey.set(j.id, j);
    }
  }

  let jobs = [...byKey.values()];

  // Optional LLM second pass — done per-site here (rather than across all
  // sites at once) so we can stream each result as it's ready. The LLM
  // filter batches internally so the round-trip count stays low.
  if (opts.llm && jobs.length > 0) {
    const decisions = await classifyCandidates(
      jobs.map((j) => ({
        title: j.title,
        institution: j.institution,
        location: j.location,
        url: j.url,
        regexPassed: true,
      }))
    );
    const kept: AggregatorJob[] = [];
    for (let i = 0; i < jobs.length; i++) {
      const d = decisions[i];
      const original = jobs[i];
      // Parser-set workMode wins; LLM workMode fills in only when the
      // adapter couldn't tell from structured fields or title text.
      const job: AggregatorJob = {
        ...original,
        _llm: d ?? null,
        workMode: original.workMode ?? d?.workMode,
      };
      if (d && !d.relevant && !opts.llmRelaxed) continue;
      kept.push(job);
    }
    jobs = kept;
  }

  const meta: AggregatorScrapeMeta = {
    parser: metas.map((m) => m.parser).join(","),
    cached: metas.every((m) => m.cached),
    candidateCount: metas.reduce(
      (a, m) => a + (m.candidateCount > 0 ? m.candidateCount : 0),
      0
    ),
    matchedCount: jobs.length,
    error: metas.find((m) => m.error)?.error ?? null,
  };

  // Cadence / history pass — annotate each surviving job and accumulate
  // unseen URLs into the shared write buffer. Done after the LLM filter
  // so we only record URLs that actually surface to the user.
  // Recency policy: parser-extracted post date when available, else
  // fall back to when our tracker first saw the URL. 30-day window.
  const { annotated, toWrite } = annotateUrls(
    opts.history,
    jobs.map((j) => j.url)
  );
  for (let i = 0; i < jobs.length; i++) {
    jobs[i] = {
      ...jobs[i],
      isNew: isJobRecent(jobs[i].datePosted, annotated[i].firstSeenAt),
    };
  }
  opts.pendingHistoryWrites.push(...toWrite);

  // Always include _meta — payload is tiny (5 fields) and the UI uses
  // the .error field to explain Cloudflare blocks, login failures, etc.
  return { ...stub, jobs, _meta: meta };
}

export async function GET(req: NextRequest) {
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  const debug = req.nextUrl.searchParams.get("debug") === "1";
  const llm = req.nextUrl.searchParams.get("llm") === "1";
  const llmRelaxed = req.nextUrl.searchParams.get("llmRelaxed") === "1";
  const stream = req.nextUrl.searchParams.get("stream") !== "0";

  let baseSites: SiteRow[];
  try {
    const rows = await readRange(`${JOB_SITES_TAB}!A2:H30`);

    // Resolve aggregator credentials with env vars taking precedence
    // over sheet cells. Production should set HERC_USERNAME/HERC_PASSWORD
    // (and any future XYZ_USERNAME/XYZ_PASSWORD) so the sheet doesn't
    // need to carry plaintext secrets. Sheet creds remain the local-dev
    // fallback for backward compatibility.
    function envCreds(name: string): { user: string; pass: string } | null {
      // Normalize "HERC Jobs" → "HERC", "College Art Association Career
      // Center" → "COLLEGE_ART_ASSOCIATION_CAREER_CENTER".
      const slug = name
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
      // Try the full slug first, then the leading word as a shorthand
      // ("HERC_USERNAME" works for "HERC Jobs").
      const candidates = [slug, slug.split("_")[0]];
      for (const k of candidates) {
        const u = process.env[`${k}_USERNAME`];
        const p = process.env[`${k}_PASSWORD`];
        if (u && p) return { user: u, pass: p };
      }
      return null;
    }

    baseSites = rows
      .map((row) => {
        const usefulness = (row[0] ?? "").toString().trim();
        const name = (row[1] ?? "").toString().trim();
        const baseUrl = (row[2] ?? "").toString().trim();
        const specificUrl = (row[3] ?? "").toString().trim();
        const secondaryUrl = (row[4] ?? "").toString().trim();
        const instructions = (row[5] ?? "").toString().trim();
        const sheetUser = (row[6] ?? "").toString().trim();
        const sheetPass = (row[7] ?? "").toString().trim();

        const env = envCreds(name);
        const userName = env?.user ?? sheetUser;
        const password = env?.pass ?? sheetPass;
        const hasCreds = Boolean(userName && password);

        return {
          id: name,
          name,
          baseUrl,
          specificUrl,
          secondaryUrl,
          instructions,
          usefulness,
          requiresLogin: hasCreds,
          credentials: hasCreds
            ? { username: userName, password }
            : undefined,
        };
      })
      .filter((s) => s.name && (s.specificUrl || s.baseUrl));
  } catch (err) {
    console.error("GET /api/job-sites sheet read failed:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: "Failed to load job sites.", detail: message }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  // Load the cadence/history map once up front so all sites share a
  // consistent snapshot of "what URLs we knew about coming in." Each
  // processSite() pushes any never-seen URLs into pendingHistoryWrites;
  // we flush those once after all sites complete.
  let history: Map<string, number>;
  try {
    history = await getJobHistory();
  } catch (err) {
    console.warn(
      "[/api/job-sites] history read failed, treating as empty:",
      err instanceof Error ? err.message : err
    );
    history = new Map();
  }
  const pendingHistoryWrites: Array<{ url: string; firstSeenAt: number }> = [];

  // Non-streaming fallback for curl/debug. Awaits everything before
  // returning the same shape the old endpoint did.
  if (!stream) {
    const jobSites = await Promise.all(
      baseSites.map((s) =>
        processSite(s, {
          refresh,
          llm,
          llmRelaxed,
          debug,
          history,
          pendingHistoryWrites,
        })
      )
    );
    if (pendingHistoryWrites.length > 0) {
      recordNewUrls(pendingHistoryWrites).catch((err) =>
        console.warn("[/api/job-sites] history write failed:", err)
      );
    }
    return new Response(
      JSON.stringify({ jobSites, refreshed: refresh, llmApplied: llm }),
      { headers: { "Content-Type": "application/json" } }
    );
  }

  // Streaming path. Emit manifest, fan out site processing in parallel,
  // emit each result as it lands, then "done".
  const encoder = new TextEncoder();
  const ndjson = new ReadableStream({
    async start(controller) {
      const send = (msg: unknown) => {
        controller.enqueue(encoder.encode(JSON.stringify(msg) + "\n"));
      };

      // Manifest first — gives the client stable card positions.
      send({
        type: "manifest",
        sites: baseSites.map((s) => makeStub(s)),
        llmApplied: llm,
      });

      // Each site emits as soon as its processSite() resolves. We use
      // Promise.all on the wrapper promises (not the inner work) so the
      // stream stays open until the last one finishes.
      await Promise.all(
        baseSites.map(async (s) => {
          try {
            const site = await processSite(s, {
              refresh,
              llm,
              llmRelaxed,
              debug,
              history,
              pendingHistoryWrites,
            });
            send({ type: "site", site });
          } catch (err) {
            console.warn(`[/api/job-sites] ${s.name} failed:`, err);
            send({
              type: "site",
              site: {
                ...makeStub(s),
                _meta: {
                  parser: "error",
                  cached: false,
                  candidateCount: 0,
                  matchedCount: 0,
                  error: err instanceof Error ? err.message : String(err),
                },
              },
            });
          }
        })
      );

      // Flush history writes once all sites have been emitted. Fire-and-
      // forget — the user doesn't need to wait for the sheet write.
      if (pendingHistoryWrites.length > 0) {
        recordNewUrls(pendingHistoryWrites).catch((err) =>
          console.warn("[/api/job-sites] history write failed:", err)
        );
      }

      send({ type: "done" });
      controller.close();
    },
  });

  return new Response(ndjson, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no", // disable buffering on proxies (eg. Vercel)
    },
  });
}
