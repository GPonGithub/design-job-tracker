"use client";

import { useEffect, useRef, useState } from "react";
import {
  craftFocusOf,
  craftSortRank,
  isCoreFit,
} from "@/lib/craftFocus";

type WorkMode = "remote" | "hybrid" | "onsite";

type Job = {
  id: string;
  title: string;
  url: string;
  datePosted: string | null;
  category: string | null;
  // True when this URL was first seen in the cadence/history tracker
  // within the last 7 days. Drives the orange-vs-yellow "View Job
  // Posting" button color.
  isNew?: boolean;
  workMode?: WorkMode;
  // Per-job location (city, state/country). Populated by Workday parser,
  // saved-job injection, and any future parser that captures it.
  // Mirrors the server-side Job type in src/lib/scraper/types.ts.
  location?: string;
};

// LinkedIn 1st-degree connection currently working at a given school.
// Server matches the user's CSV-uploaded network against each school's
// name; matches surface here per School.
type ConnectionMatch = {
  firstName: string;
  lastName: string;
  position: string;
  company: string;
  profileUrl: string;
};

type School = {
  id: string;
  name: string;
  shortCode?: string;
  url: string;
  location: string;
  region: string;
  category: string;
  priority: string;
  programType: string;
  jobs: Job[];
  connections: ConnectionMatch[];
};

// Aggregator-side types (parallel to Job/School). Each AggregatorJob carries
// its own institution/location since aggregators surface jobs from many
// schools at once. The two pipelines are kept distinct end-to-end.
type AggregatorJob = {
  id: string;
  title: string;
  url: string;
  source: string; // aggregator name, e.g. "HigherEdJobs"
  institution: string;
  location: string;
  datePosted: string | null;
  category: string | null;
  salary: string | null;
  applyByDate: string | null;
  // Mirrors Job.isNew — orange button when first seen <7 days ago.
  isNew?: boolean;
  workMode?: WorkMode;
};

type JobSite = {
  id: string;
  name: string;
  baseUrl: string;
  specificUrl: string;
  secondaryUrl: string;
  instructions: string;
  usefulness: string;
  requiresLogin: boolean;
  jobs: AggregatorJob[];
  _meta?: {
    parser?: string;
    cached?: boolean;
    candidateCount?: number;
    matchedCount?: number;
    error?: string | null;
  };
};

type Tab = "college" | "websites";
type Region =
  | "all"
  | "bay"
  | "west"
  | "northeast"
  | "midwest"
  | "south"
  | "starred";

type SaveState = "idle" | "saving" | "saved" | "duplicate" | "error";

const REGIONS: { id: Region; label: string; sheetValue?: string }[] = [
  { id: "all", label: "ALL REGIONS" },
  { id: "bay", label: "BAY AREA", sheetValue: "Bay Area" },
  { id: "west", label: "WEST COAST", sheetValue: "West Coast" },
  { id: "northeast", label: "NORTHEAST", sheetValue: "Northeast" },
  { id: "midwest", label: "MIDWEST", sheetValue: "Midwest" },
  { id: "south", label: "SOUTH", sheetValue: "South" },
  { id: "starred", label: "STARRED" },
];

const STOP_WORDS = new Set(["of", "the", "and", "at", "for", "a", "an"]);

function abbreviate(name: string): string {
  return name
    .split(/\s+/)
    .filter((w) => w && !STOP_WORDS.has(w.toLowerCase()))
    .map((w) => (w[0] ? w[0].toUpperCase() : ""))
    .join("")
    .slice(0, 4);
}

// CSOD (Cornerstone OnDemand) deep-links hit an auth wall; the title is
// visible but clicking takes the user to /common/restrictedarea.aspx.
// We keep the link available (for anyone already authed with the school)
// but show a small label explaining the extra step.
function isCsodJob(url: string): boolean {
  try {
    return /(^|\.)csod\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

// US state code/name → broad region. Used to map aggregator job
// locations (which arrive as free-form strings like "Tampa, FL" or
// "Berkeley, California") onto the same region pills the College tab uses.
const STATE_TO_REGION: Record<
  string,
  "west" | "northeast" | "midwest" | "south"
> = {
  // West Coast
  CA: "west", WA: "west", OR: "west",
  CALIFORNIA: "west", WASHINGTON: "west", OREGON: "west",
  // Northeast
  NY: "northeast", NJ: "northeast", CT: "northeast", MA: "northeast",
  RI: "northeast", NH: "northeast", VT: "northeast", ME: "northeast",
  PA: "northeast", MD: "northeast", DC: "northeast", DE: "northeast",
  "NEW YORK": "northeast", "NEW JERSEY": "northeast", CONNECTICUT: "northeast",
  MASSACHUSETTS: "northeast", "RHODE ISLAND": "northeast",
  "NEW HAMPSHIRE": "northeast", VERMONT: "northeast", MAINE: "northeast",
  PENNSYLVANIA: "northeast", MARYLAND: "northeast",
  "DISTRICT OF COLUMBIA": "northeast", DELAWARE: "northeast",
  // Midwest
  OH: "midwest", MI: "midwest", IN: "midwest", IL: "midwest", WI: "midwest",
  MN: "midwest", IA: "midwest", MO: "midwest", KS: "midwest", NE: "midwest",
  ND: "midwest", SD: "midwest",
  OHIO: "midwest", MICHIGAN: "midwest", INDIANA: "midwest",
  ILLINOIS: "midwest", WISCONSIN: "midwest", MINNESOTA: "midwest",
  IOWA: "midwest", MISSOURI: "midwest", KANSAS: "midwest",
  NEBRASKA: "midwest", "NORTH DAKOTA": "midwest", "SOUTH DAKOTA": "midwest",
  // South
  TX: "south", OK: "south", AR: "south", LA: "south", MS: "south",
  AL: "south", GA: "south", FL: "south", SC: "south", NC: "south",
  TN: "south", KY: "south", VA: "south", WV: "south",
  TEXAS: "south", OKLAHOMA: "south", ARKANSAS: "south", LOUISIANA: "south",
  MISSISSIPPI: "south", ALABAMA: "south", GEORGIA: "south", FLORIDA: "south",
  "SOUTH CAROLINA": "south", "NORTH CAROLINA": "south", TENNESSEE: "south",
  KENTUCKY: "south", VIRGINIA: "south", "WEST VIRGINIA": "south",
};

// Bay Area cities live as a substring-match list because aggregator
// location strings rarely call them out as "Bay Area". The College tab
// treats Bay Area as distinct from West Coast (your CCA-adjacent
// schools); we mirror that distinction here.
const BAY_AREA_CITIES = [
  "san francisco", "oakland", "berkeley", "hayward", "san jose",
  "palo alto", "stanford", "mountain view", "cupertino", "sunnyvale",
  "santa clara", "fremont", "san mateo", "daly city", "richmond",
  "walnut creek", "concord", "san leandro", "alameda", "emeryville",
  "vallejo", "napa", "santa rosa", "sausalito", "san rafael", "novato",
  "milpitas", "redwood city", "menlo park", "burlingame", "pleasanton",
  "livermore", "dublin", "pittsburg",
];

// Map a free-form location string to the most specific region tag.
// Bay Area wins over West Coast when applicable (mirrors how the College
// tab's filter buttons work — "Bay Area" is narrower than "West Coast").
function getJobRegion(
  location: string
): "bay" | "west" | "northeast" | "midwest" | "south" | null {
  if (!location) return null;
  const lower = location.toLowerCase();
  for (const city of BAY_AREA_CITIES) {
    // Word-boundary-ish check: city must be preceded by start/space/comma
    // so "san jose" doesn't match "san jose state" wrongly (it shouldn't
    // anyway, but defensive). Using includes() is fine in practice.
    if (lower.includes(city)) return "bay";
  }
  // Split on comma and look up each token. Skips USA / United States.
  for (const raw of location.split(",")) {
    const part = raw.trim().toUpperCase();
    if (!part || part === "USA" || part === "UNITED STATES") continue;
    if (STATE_TO_REGION[part]) return STATE_TO_REGION[part];
  }
  return null;
}

// Whether an aggregator job should be shown under the given region filter.
// "all" passes everything. "starred" never matches (starring is school-
// level, not job-level — the Starred pill is hidden on this tab anyway).
// "west" includes Bay Area jobs as well, since Bay Area is a strict
// subset of West Coast.
function jobMatchesRegion(location: string, regionId: Region): boolean {
  if (regionId === "all") return true;
  if (regionId === "starred") return false;
  const r = getJobRegion(location);
  if (regionId === "west") return r === "west" || r === "bay";
  return r === regionId;
}

export default function Page() {
  const [tab, setTab] = useState<Tab>("college");
  const [region, setRegion] = useState<Region>("all");
  const [schools, setSchools] = useState<School[]>([]);
  const [starred, setStarred] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({});
  const [savedSet, setSavedSet] = useState<Set<string>>(new Set());

  // Aggregator-side state. Loaded lazily — we only fire the fetch when
  // the user actually visits the Job Websites tab, so the College tab's
  // initial load isn't slowed down by aggregator scraping.
  const [jobSites, setJobSites] = useState<JobSite[]>([]);
  const [sitesLoaded, setSitesLoaded] = useState(false);
  const [sitesLoading, setSitesLoading] = useState(false);
  const [sitesError, setSitesError] = useState<string | null>(null);
  // Names of sites still in-flight during streaming. Each card uses this
  // to render a per-card spinner until its data arrives.
  const [pendingSites, setPendingSites] = useState<Set<string>>(new Set());

  // Per-job dismiss state. Clicking the toggle on a job listing fades it
  // to 50% opacity (signaling "viewed and not of interest"). Persisted to
  // localStorage so dismissals stick across reloads. Same key shape as
  // savedKey — works for both school-side and aggregator-side jobs.
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());

  // LinkedIn upload state. lastUploadedAt is the ISO timestamp of the
  // most recent CSV upload (loaded from /api/connections on mount).
  // uploadingState reflects the in-flight POST. modalSchool, when set,
  // shows the connections modal for that school.
  const [lastUploadedAt, setLastUploadedAt] = useState<string | null>(null);
  const [uploadingState, setUploadingState] = useState<
    "idle" | "uploading" | "success" | "error"
  >("idle");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [modalSchool, setModalSchool] = useState<School | null>(null);

  // Manual save-by-URL modal state. Open the modal → user pastes a URL →
  // /api/extract-job pulls a draft → user confirms/edits → POST /api/save-job.
  const [manualSaveOpen, setManualSaveOpen] = useState(false);

  // Build a stable, normalized key shared by the load-side and the save-side
  // so "already saved" comparisons are robust to trailing slashes / case.
  function savedKey(institution: string, url: string): string {
    const u = (url || "").toLowerCase().trim().replace(/\/+$/, "");
    return `${institution.trim().toLowerCase()}::${u}`;
  }

  // Load the set of already-saved jobs once on mount.
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/saved-jobs");
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        const keys = new Set<string>();
        for (const r of data.saved ?? []) {
          keys.add(savedKey(r.institution, r.url));
        }
        setSavedSet(keys);
      } catch {
        /* non-fatal */
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("starred-schools");
      if (raw) setStarred(new Set(JSON.parse(raw)));
    } catch {}
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("dismissed-jobs");
      if (raw) setDismissed(new Set(JSON.parse(raw)));
    } catch {}
  }, []);

  // Load the LinkedIn upload timestamp on mount. We don't pull the full
  // connection list here — /api/schools already attaches matches per
  // school. We just need the timestamp for the header freshness badge.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/connections");
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        setLastUploadedAt(data.uploadedAt ?? null);
      } catch {
        /* non-fatal; header will just hide the date */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleConnectionsUpload(file: File) {
    setUploadingState("uploading");
    setUploadError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/connections", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Upload failed (HTTP ${res.status})`);
      }
      setLastUploadedAt(data.uploadedAt ?? new Date().toISOString());
      setUploadingState("success");

      // Re-fetch /api/schools so the connection counts update
      // immediately. Don't bother with the loading spinner — the user
      // is already looking at the College tab.
      try {
        const schoolsRes = await fetch("/api/schools");
        if (schoolsRes.ok) {
          const sd = await schoolsRes.json();
          setSchools(sd.schools ?? []);
        }
      } catch {
        /* non-fatal — next page reload will pick up new matches */
      }

      setTimeout(() => setUploadingState("idle"), 2500);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Unknown error");
      setUploadingState("error");
      setTimeout(() => setUploadingState("idle"), 5000);
    }
  }

  function toggleDismissed(institution: string, url: string) {
    const key = savedKey(institution, url);
    setDismissed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem("dismissed-jobs", JSON.stringify([...next]));
      } catch {}
      return next;
    });
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/schools");
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        if (!cancelled) {
          setSchools(data.schools ?? []);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Unknown error");
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  // Lazy-load the aggregator data the first time the user opens the Job
  // Websites tab. The endpoint streams NDJSON: a manifest first (gives us
  // stable card positions immediately), then one message per site as it
  // finishes scraping, then a "done" marker. Each card renders a
  // per-card spinner while it's still in `pendingSites`.
  //
  // Deps: `tab` only. Including any state we mutate inside the effect
  // would tear down the in-flight stream — see fix in commit 539047f.
  useEffect(() => {
    if (tab !== "websites" || sitesLoaded) return;
    let cancelled = false;
    setSitesLoading(true);
    setSitesError(null);
    (async () => {
      try {
        const res = await fetch("/api/job-sites?llm=1");
        if (!res.ok) throw new Error("HTTP " + res.status);
        if (!res.body) throw new Error("response had no body");

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (cancelled) {
            try {
              await reader.cancel();
            } catch {
              /* noop */
            }
            return;
          }
          buffer += decoder.decode(value, { stream: true });

          // Process complete lines; keep any trailing partial line in
          // the buffer for the next chunk.
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            let msg: { type: string; sites?: JobSite[]; site?: JobSite };
            try {
              msg = JSON.parse(line);
            } catch {
              continue;
            }
            if (cancelled) return;

            if (msg.type === "manifest" && Array.isArray(msg.sites)) {
              setJobSites(msg.sites);
              setPendingSites(new Set(msg.sites.map((s) => s.name)));
            } else if (msg.type === "site" && msg.site) {
              const incoming = msg.site;
              setJobSites((prev) =>
                prev.map((s) => (s.name === incoming.name ? incoming : s))
              );
              setPendingSites((prev) => {
                if (!prev.has(incoming.name)) return prev;
                const next = new Set(prev);
                next.delete(incoming.name);
                return next;
              });
            } else if (msg.type === "done") {
              setSitesLoaded(true);
            }
          }
        }
        if (!cancelled) setSitesLoaded(true);
      } catch (err) {
        if (cancelled) return;
        setSitesError(err instanceof Error ? err.message : "Unknown error");
      } finally {
        if (!cancelled) setSitesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  function toggleStar(name: string) {
    setStarred((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      try {
        localStorage.setItem("starred-schools", JSON.stringify([...next]));
      } catch {}
      return next;
    });
  }

  async function handleSave(s: School, job: Job) {
    const key = `${s.name}::${job.id}`;
    setSaveStates((prev) => ({ ...prev, [key]: "saving" }));
    try {
      const res = await fetch("/api/save-job", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: job.title,
          institution: s.name,
          shortCode: abbreviate(s.name),
          url: job.url,
          category: job.category ?? s.category,
          location: s.location,
          region: s.region,
          datePosted: job.datePosted,
          workMode: job.workMode,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSaveStates((prev) => ({ ...prev, [key]: "error" }));
      } else if (data.status === "duplicate") {
        setSaveStates((prev) => ({ ...prev, [key]: "duplicate" }));
        setSavedSet((prev) => new Set(prev).add(savedKey(s.name, job.url)));
      } else {
        setSaveStates((prev) => ({ ...prev, [key]: "saved" }));
        setSavedSet((prev) => new Set(prev).add(savedKey(s.name, job.url)));
      }
    } catch {
      setSaveStates((prev) => ({ ...prev, [key]: "error" }));
    }

    // Only auto-reset transient states. "saved" and "duplicate" stick so the
    // user has a persistent confirmation the row exists in the sheet.
    setTimeout(() => {
      setSaveStates((prev) => {
        const current = prev[key];
        if (current === "saved" || current === "duplicate") return prev;
        return { ...prev, [key]: "idle" };
      });
    }, 2500);
  }

  // Save handler for aggregator jobs. Same /api/save-job endpoint, but
  // institution comes from the JOB (because the aggregator surfaces many
  // schools at once), not the JobSite.
  async function handleSaveAggregator(job: AggregatorJob) {
    const key = `${job.source}::${job.id}`;
    setSaveStates((prev) => ({ ...prev, [key]: "saving" }));
    try {
      const res = await fetch("/api/save-job", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: job.title,
          institution: job.institution,
          shortCode: abbreviate(job.institution),
          url: job.url,
          category: job.category ?? "",
          location: job.location,
          region: "", // aggregators don't tag by region
          datePosted: job.datePosted,
          workMode: job.workMode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      const sk = savedKey(job.institution, job.url);
      if (!res.ok) {
        setSaveStates((prev) => ({ ...prev, [key]: "error" }));
      } else if (data.status === "duplicate") {
        setSaveStates((prev) => ({ ...prev, [key]: "duplicate" }));
        setSavedSet((prev) => new Set(prev).add(sk));
      } else {
        setSaveStates((prev) => ({ ...prev, [key]: "saved" }));
        setSavedSet((prev) => new Set(prev).add(sk));
      }
    } catch {
      setSaveStates((prev) => ({ ...prev, [key]: "error" }));
    }
    setTimeout(() => {
      setSaveStates((prev) => {
        const current = prev[key];
        if (current === "saved" || current === "duplicate") return prev;
        return { ...prev, [key]: "idle" };
      });
    }, 2500);
  }

  const filtered = schools.filter((s) => {
    if (region === "all") return true;
    if (region === "starred") return starred.has(s.name);
    const match = REGIONS.find((r) => r.id === region);
    if (!match?.sheetValue) return true;
    return (s.region || "").toLowerCase() === match.sheetValue.toLowerCase();
  });

  const tabButtonClass = (active: boolean) =>
    "px-6 py-3 text-sm font-semibold border-b-2 -mb-px transition " +
    (active
      ? "border-neutral-900 text-neutral-900"
      : "border-transparent text-neutral-500 hover:text-neutral-800");

  const pillClass = (active: boolean) =>
    "px-4 py-1.5 text-xs font-semibold border rounded-full transition " +
    (active
      ? "bg-neutral-900 text-white border-neutral-900"
      : "bg-white text-neutral-700 border-neutral-300 hover:border-neutral-500");

  function saveButtonLabel(state: SaveState) {
    switch (state) {
      case "saving":
        return "Saving…";
      case "saved":
        return "Saved";
      case "duplicate":
        return "Already saved";
      case "error":
        return "Error";
      default:
        return "Save to Sheet";
    }
  }

  function saveButtonClass(state: SaveState) {
    const base =
      "text-[10px] font-semibold uppercase tracking-wider px-2.5 py-1.5 border transition ";
    switch (state) {
      case "saving":
        return base + "border-neutral-400 text-neutral-500 cursor-wait";
      case "saved":
        return base + "text-neutral-900";
      case "duplicate":
        return base + "border-neutral-400 bg-neutral-100 text-neutral-700";
      case "error":
        return base + "border-red-600 bg-red-600 text-white";
      default:
        return (
          base +
          "border-neutral-900 text-neutral-900 hover:bg-neutral-900 hover:text-white"
        );
    }
  }

  return (
    <main className="min-h-screen text-neutral-900" style={{ backgroundColor: "#B5B5B5" }}>
      <header className="border-b border-neutral-300 px-8 py-4 flex items-center justify-between gap-4">
        <h1 className="text-xl font-bold tracking-wider">MEDIA JOB TRACKER</h1>
        <div className="flex items-center gap-3">
          <OpenSheetButton />
          <button
            type="button"
            onClick={() => setManualSaveOpen(true)}
            title="Save a job by pasting its URL"
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 border border-neutral-900 text-neutral-900 hover:opacity-90 transition"
            style={{ backgroundColor: "#FFF700" }}
          >
            <span aria-hidden="true" className="font-black">+</span>
            Save by URL
          </button>
          <LinkedInUploadButton
            lastUploadedAt={lastUploadedAt}
            uploadingState={uploadingState}
            uploadError={uploadError}
            onFile={handleConnectionsUpload}
          />
        </div>
      </header>

      <nav className="border-b border-neutral-300 px-8 flex gap-2">
        <button onClick={() => setTab("college")} className={tabButtonClass(tab === "college")}>
          COMPANY WEBSITES
        </button>
        <button onClick={() => setTab("websites")} className={tabButtonClass(tab === "websites")}>
          JOB LISTING AGGREGATORS
        </button>
      </nav>

      <div className="px-8 py-5 flex flex-wrap gap-2">
        {REGIONS.filter(
          // Starred is school-level (we star whole schools, not individual
          // aggregator jobs), so omit it from the Job Websites tab.
          (r) => tab !== "websites" || r.id !== "starred"
        ).map((r) => (
          <button
            key={r.id}
            onClick={() => setRegion(r.id)}
            className={pillClass(region === r.id)}
          >
            {r.label}
          </button>
        ))}
      </div>

      <div className="px-8 pb-12">
        {tab === "websites" ? (
          sitesError ? (
            <div className="text-red-600 py-12">Error loading job sites: {sitesError}</div>
          ) : jobSites.length === 0 && sitesLoading ? (
            <div className="py-12 flex items-center gap-3 text-neutral-700">
              <span
                aria-hidden="true"
                className="inline-block w-4 h-4 border-2 border-neutral-400 border-t-neutral-900 rounded-full animate-spin"
              />
              <span>Scraping aggregator job boards…</span>
            </div>
          ) : jobSites.length === 0 ? (
            <div className="text-neutral-500 py-12">No aggregator sites configured.</div>
          ) : (
            <>
              {sitesLoading && (
                <div className="mb-4 flex items-center gap-2 text-xs text-neutral-600">
                  <span
                    aria-hidden="true"
                    className="inline-block w-3 h-3 border-2 border-neutral-400 border-t-neutral-900 rounded-full animate-spin"
                  />
                  <span>
                    Loading {pendingSites.size} of {jobSites.length} board
                    {jobSites.length === 1 ? "" : "s"}…
                  </span>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {jobSites.map((site) => (
                  <JobSiteCard
                    key={site.name}
                    site={site}
                    region={region}
                    isPending={pendingSites.has(site.name)}
                    dismissed={dismissed}
                    onToggleDismissed={toggleDismissed}
                    onSave={handleSaveAggregator}
                    saveStates={saveStates}
                    savedSet={savedSet}
                    savedKey={savedKey}
                    saveButtonLabel={saveButtonLabel}
                    saveButtonClass={saveButtonClass}
                  />
                ))}
              </div>
            </>
          )
        ) : loading ? (
          <div className="py-12 flex items-center gap-3 text-neutral-700">
            <span
              aria-hidden="true"
              className="inline-block w-4 h-4 border-2 border-neutral-400 border-t-neutral-900 rounded-full animate-spin"
            />
            <span>
              Scraping college job pages…
              <span className="text-neutral-500"> first load can take 30–60 seconds.</span>
            </span>
          </div>
        ) : error ? (
          <div className="text-red-600 py-12">Error loading schools: {error}</div>
        ) : filtered.length === 0 ? (
          <div className="text-neutral-500 py-12">No schools match this filter.</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((s) => (
              <SchoolCard
                key={s.name}
                school={s}
                starred={starred.has(s.name)}
                onToggleStar={() => toggleStar(s.name)}
                dismissed={dismissed}
                onToggleDismissed={toggleDismissed}
                onShowConnections={() => setModalSchool(s)}
                onSave={(job) => handleSave(s, job)}
                saveStates={saveStates}
                savedSet={savedSet}
                savedKey={savedKey}
                saveButtonLabel={saveButtonLabel}
                saveButtonClass={saveButtonClass}
              />
            ))}
          </div>
        )}
      </div>

      {modalSchool && (
        <ConnectionsModal
          school={modalSchool}
          onClose={() => setModalSchool(null)}
        />
      )}

      {manualSaveOpen && (
        <ManualSaveModal
          onClose={() => setManualSaveOpen(false)}
          onSaved={(institution, url) => {
            // Mark this job as saved in the in-app savedSet so any matching
            // card reflects the saved state immediately.
            setSavedSet((prev) => {
              const next = new Set(prev);
              next.add(savedKey(institution, url));
              return next;
            });
          }}
        />
      )}
    </main>
  );
}

// LinkedIn upload button. Lives in the page header. Reads the most
// recent upload date from `lastUploadedAt` and warns (yellow tint) when
// the snapshot is older than 30 days. Click triggers the hidden file
// input; selecting a CSV calls `onFile`.
// Direct link to the source-of-truth Google Sheet. The `authuser`
// query param forces Drive/Sheets to open the doc as the user's
// personal Google account when they're signed in to multiple accounts —
// without it, Google often defaults to the most-recently-used account
// (which for Graham would be his CCA account, where the sheet isn't
// accessible).
// Must match SHEET_ID in src/lib/googleSheets.ts. We can't import it
// directly because that module pulls in googleapis (server-only) and would
// bloat the client bundle.
const SHEET_ID = "17gfFdkPaixNLpim-URjO7eEvOy94mrMj6YusxKfiwr8";
const SHEET_URL =
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit` +
  `?authuser=grahamsplumb@gmail.com`;

function OpenSheetButton() {
  return (
    <a
      href={SHEET_URL}
      target="_blank"
      rel="noopener noreferrer"
      title="Open the Google Sheet (forces grahamsplumb@gmail.com account)"
      className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 border border-neutral-900 text-white hover:opacity-90 transition"
      style={{ backgroundColor: "#0F9D58" }}
    >
      <span aria-hidden="true" className="font-black">▦</span>
      Open Sheet
    </a>
  );
}

function LinkedInUploadButton({
  lastUploadedAt,
  uploadingState,
  uploadError,
  onFile,
}: {
  lastUploadedAt: string | null;
  uploadingState: "idle" | "uploading" | "success" | "error";
  uploadError: string | null;
  onFile: (file: File) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const ageDays = lastUploadedAt
    ? Math.floor(
        (Date.now() - new Date(lastUploadedAt).getTime()) / (1000 * 60 * 60 * 24)
      )
    : null;
  const stale = ageDays !== null && ageDays >= 30;

  let label = "Upload LinkedIn CSV";
  if (uploadingState === "uploading") label = "Uploading…";
  else if (uploadingState === "success") label = "Uploaded";
  else if (uploadingState === "error") label = "Upload failed";
  else if (lastUploadedAt) label = "Update LinkedIn CSV";

  const bg =
    uploadingState === "success"
      ? "#00FF51"
      : uploadingState === "error"
        ? "#dc2626"
        : stale
          ? "#FFFEB9"
          : "#0A66C2";
  const fg =
    bg === "#FFFEB9" || bg === "#00FF51" ? "text-neutral-900" : "text-white";

  return (
    <div className="flex items-center gap-3">
      {ageDays !== null && (
        <span
          className={
            "text-xs " + (stale ? "text-amber-700" : "text-neutral-600")
          }
          title={`Last uploaded ${new Date(lastUploadedAt!).toLocaleDateString()}`}
        >
          {ageDays === 0
            ? "Updated today"
            : `${ageDays} day${ageDays === 1 ? "" : "s"} since last update`}
        </span>
      )}
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={uploadingState === "uploading"}
        title={uploadError ?? "Upload your LinkedIn Connections.csv export"}
        className={
          "inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 border border-neutral-900 transition " +
          fg
        }
        style={{ backgroundColor: bg }}
      >
        <span aria-hidden="true" className="font-black tracking-tighter">in</span>
        {label}
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          // Reset so picking the same file twice still triggers the handler.
          e.target.value = "";
        }}
      />
    </div>
  );
}

// Modal listing the LinkedIn connections matched to a particular school.
// Click outside or press Escape to dismiss.
function ConnectionsModal({
  school,
  onClose,
}: {
  school: School;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(0,0,0,0.45)" }}
      onClick={onClose}
    >
      <div
        className="bg-white border border-neutral-300 shadow-xl max-w-xl w-full max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-3 flex items-start justify-between gap-3 border-b border-neutral-200"
          style={{ backgroundColor: "#0A66C2", color: "white" }}
        >
          <div className="flex flex-col gap-0.5 min-w-0">
            <div className="text-[10px] uppercase tracking-wider opacity-90">
              LinkedIn contacts at
            </div>
            <h2 className="font-bold leading-tight truncate">{school.name}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-white text-xl leading-none px-1 hover:opacity-80"
          >
            ×
          </button>
        </div>

        <div className="px-5 py-4 overflow-y-auto flex-1">
          {school.connections.length === 0 ? (
            <div className="text-sm text-neutral-500 italic">
              No matching connections.
            </div>
          ) : (
            <ul className="flex flex-col gap-3">
              {school.connections.map((c, idx) => (
                <li
                  key={`${c.profileUrl || c.firstName + c.lastName}-${idx}`}
                  className="border border-neutral-200 p-3 flex flex-col gap-1.5"
                >
                  <div className="text-sm font-semibold">
                    {c.firstName} {c.lastName}
                  </div>
                  {c.position && (
                    <div className="text-xs text-neutral-700">{c.position}</div>
                  )}
                  {c.company &&
                    c.company.trim().toLowerCase() !==
                      school.name.trim().toLowerCase() && (
                      <div className="text-[11px] text-neutral-500 italic">
                        Listed on LinkedIn as: {c.company}
                      </div>
                    )}
                  {c.profileUrl && (
                    <a
                      href={c.profileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="self-start mt-1 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider px-2.5 py-1 border border-neutral-900 text-neutral-900 hover:text-white transition"
                      style={{ backgroundColor: "#FFF700" }}
                    >
                      View on LinkedIn
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="px-5 py-2 text-[10px] text-neutral-500 italic border-t border-neutral-200">
          Matches are based on each contact's current company in your most
          recent LinkedIn export. Past affiliations aren't included.
        </div>
      </div>
    </div>
  );
}

function PriorityBadge({
  priority,
  programType,
}: {
  priority: string;
  programType: string;
}) {
  const digit = (priority || "").trim();
  if (!/^[1-4]$/.test(digit)) return null;

  const isDedicated = programType.trim().toLowerCase() === "dedicated";
  const bg = isDedicated ? "#96FFB7" : "#FFFEB9";

  return (
    <span
      aria-label={`Priority ${digit} — ${programType || "unspecified"}`}
      title={`Priority ${digit}${programType ? ` · ${programType}` : ""}`}
      className="inline-flex items-center justify-center w-6 h-6 rounded-full border border-neutral-900 text-xs font-bold text-neutral-900 shrink-0 mt-0.5"
      style={{ backgroundColor: bg }}
    >
      {digit}
    </span>
  );
}

// Tiny pill rendered under the job title showing whether the role is
// remote, hybrid, or on-site. Renders nothing when workMode is unknown
// — preferable to showing a misleading default. Color cues:
//   remote — green (positive for the user, who's location-flexible)
//   hybrid — yellow
//   onsite — gray
function WorkModeTag({ mode }: { mode: WorkMode | undefined }) {
  if (!mode) return null;
  const cfg = {
    remote: { label: "Remote", bg: "#86EFAC", border: "#16A34A" },
    hybrid: { label: "Hybrid", bg: "#FDE68A", border: "#D97706" },
    onsite: { label: "On-site", bg: "#E5E7EB", border: "#6B7280" },
  }[mode];
  return (
    <span
      className="inline-flex items-center text-[9px] uppercase tracking-wider font-semibold px-1.5 py-0.5 border self-start"
      style={{ backgroundColor: cfg.bg, borderColor: cfg.border, color: "#111" }}
      title={`Work mode: ${cfg.label}`}
    >
      {cfg.label}
    </span>
  );
}

// "View Job Posting" link button used by both SchoolCard and
// JobSiteCard. When the job is freshly recorded by the cadence/history
// tracker (within the last 7 days), the button gets the orange #FFCB81
// background instead of the default yellow #FFF700. The two hover-text
// classes are written out as separate string literals (rather than
// computed) so Tailwind JIT picks them up at build time.
function ViewJobButton({
  url,
  isNew,
}: {
  url: string;
  isNew?: boolean;
}) {
  const bg = isNew ? "#FFCB81" : "#FFF700";
  const cls = isNew
    ? "flex-1 text-center text-[10px] font-semibold uppercase tracking-wider px-2.5 py-1.5 border border-neutral-900 text-neutral-900 hover:bg-neutral-900 hover:!bg-neutral-900 hover:text-[#FFCB81] transition"
    : "flex-1 text-center text-[10px] font-semibold uppercase tracking-wider px-2.5 py-1.5 border border-neutral-900 text-neutral-900 hover:bg-neutral-900 hover:!bg-neutral-900 hover:text-[#FFF700] transition";
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      style={{ backgroundColor: bg }}
      className={cls}
      title={isNew ? "Newly listed — first seen in the last 7 days" : undefined}
    >
      {isNew ? "✦ View Job Posting" : "View Job Posting"}
    </a>
  );
}

// Small toggle switch used at the top-right of each job listing. When ON,
// the listing is marked "viewed and not of interest" — visually faded to
// 50% opacity. State is persisted via localStorage on the parent.
function DismissToggle({
  on,
  onClick,
}: {
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={on ? "Restore job (currently dismissed)" : "Mark job as not of interest"}
      title={on ? "Marked not of interest — click to restore" : "Mark as not of interest"}
      onClick={(e) => {
        // Buttons inside cards: don't propagate so we don't trigger any
        // future card-level click handlers (saved-search, etc).
        e.stopPropagation();
        onClick();
      }}
      className={
        "relative shrink-0 inline-flex w-8 h-4 rounded-full border transition-colors " +
        (on
          ? "bg-neutral-700 border-neutral-700"
          : "bg-neutral-200 border-neutral-300 hover:border-neutral-500")
      }
    >
      <span
        aria-hidden="true"
        className={
          "absolute top-[1px] w-3 h-3 rounded-full bg-white shadow transition-transform " +
          (on ? "translate-x-4" : "translate-x-[1px]")
        }
      />
    </button>
  );
}

function SchoolCard({
  school,
  starred,
  onToggleStar,
  dismissed,
  onToggleDismissed,
  onShowConnections,
  onSave,
  saveStates,
  savedSet,
  savedKey,
  saveButtonLabel,
  saveButtonClass,
}: {
  school: School;
  starred: boolean;
  onToggleStar: () => void;
  dismissed: Set<string>;
  onToggleDismissed: (institution: string, url: string) => void;
  onShowConnections: () => void;
  onSave: (job: Job) => void;
  saveStates: Record<string, SaveState>;
  savedSet: Set<string>;
  savedKey: (institution: string, url: string) => string;
  saveButtonLabel: (s: SaveState) => string;
  saveButtonClass: (s: SaveState) => string;
}) {
  const s = school;
  return (
    <article className="border border-neutral-300 bg-white p-5 flex flex-col gap-3 max-h-[520px] shadow-md">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <PriorityBadge priority={s.priority} programType={s.programType} />
          <div className="flex flex-col gap-0.5 min-w-0">
            <h2 className="font-bold leading-tight truncate">{s.name}</h2>
            {(s.location || s.region) && (
              <span className="text-[10px] uppercase tracking-wider text-neutral-500 truncate">
                {s.location || s.region}
              </span>
            )}
          </div>
        </div>
        <span className="text-xs text-neutral-500 shrink-0">{abbreviate(s.name)}</span>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {s.category && (
          <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 border border-neutral-400 text-neutral-700">
            {s.category}
          </span>
        )}
        <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 bg-neutral-900 text-white">
          {s.jobs.length} {s.jobs.length === 1 ? "position" : "positions"}
        </span>
        {s.connections && s.connections.length > 0 && (
          <button
            type="button"
            onClick={onShowConnections}
            title={`${s.connections.length} contact${s.connections.length === 1 ? "" : "s"} in your LinkedIn network`}
            aria-label={`View ${s.connections.length} LinkedIn contacts at ${s.name}`}
            className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full text-white hover:opacity-90 transition"
            style={{ backgroundColor: "#0A66C2" }}
          >
            <span aria-hidden="true" className="font-black tracking-tighter">
              in
            </span>
            <span>{s.connections.length}</span>
          </button>
        )}
      </div>

      <div className="border-t border-neutral-200 pt-3 flex-1 overflow-y-auto">
        {s.jobs.length === 0 ? (
          <div className="text-xs text-neutral-500 italic py-2">
            No matching positions found.
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {[...s.jobs]
              .sort(
                (a, b) => craftSortRank(a.title) - craftSortRank(b.title)
              )
              .map((job) => {
              const key = `${s.name}::${job.id}`;
              const explicit = saveStates[key];
              // If the user hasn't interacted with this job this session, fall
              // back to whether the sheet already has a row for it.
              const defaultState: SaveState = savedSet.has(
                savedKey(s.name, job.url)
              )
                ? "saved"
                : "idle";
              const state = explicit ?? defaultState;
              const isDismissed = dismissed.has(savedKey(s.name, job.url));
              const focus = craftFocusOf(job.title);
              const core = isCoreFit(focus);
              return (
                <li
                  key={job.id}
                  className={
                    "border p-3 flex flex-col gap-2 transition-opacity " +
                    (core
                      ? "border-l-4 bg-amber-50/40 "
                      : "border-neutral-200 ") +
                    (isDismissed ? "opacity-50" : "")
                  }
                  style={
                    core
                      ? { borderLeftColor: "#FFCB81", borderColor: "#FFCB81" }
                      : undefined
                  }
                >
                  <div className="flex items-start gap-2">
                    <div className="flex-1 flex flex-col gap-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {core && (
                          <span
                            className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 text-neutral-900 border border-neutral-900"
                            style={{ backgroundColor: "#FFCB81" }}
                            title="Core fit — exhibition / experiential / creative-tech"
                          >
                            ✦ CORE
                          </span>
                        )}
                        <div className="text-sm font-semibold leading-snug">
                          {job.title}
                        </div>
                      </div>
                      <WorkModeTag mode={job.workMode} />
                    </div>
                    <DismissToggle
                      on={isDismissed}
                      onClick={() => onToggleDismissed(s.name, job.url)}
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10px] uppercase tracking-wider text-neutral-600">
                    {job.location && (
                      <span
                        className="border px-1.5 py-0.5 font-semibold"
                        style={{
                          borderColor: "#0A66C2",
                          color: "#0A66C2",
                        }}
                        title={job.location}
                      >
                        {/* pin icon */}
                        <span aria-hidden="true">◉ </span>
                        {job.location}
                      </span>
                    )}
                    {job.category && (
                      <span className="border border-neutral-300 px-1.5 py-0.5">
                        {job.category}
                      </span>
                    )}
                    {job.datePosted && (
                      <span className="border border-neutral-300 px-1.5 py-0.5">
                        {job.datePosted}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 mt-1">
                    <ViewJobButton url={job.url} isNew={job.isNew} />
                    <button
                      onClick={() => onSave(job)}
                      disabled={state === "saving"}
                      className={saveButtonClass(state)}
                      style={
                        state === "saved"
                          ? { backgroundColor: "#00FF51", borderColor: "#00FF51" }
                          : undefined
                      }
                    >
                      {saveButtonLabel(state)}
                    </button>
                  </div>
                  {isCsodJob(job.url) && (
                    <div className="text-[10px] italic text-neutral-500 leading-snug">
                      Posting will need a search on the school’s career site
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-neutral-200">
        <a
          href={s.url}
          target="_blank"
          rel="noopener noreferrer"
          style={{ backgroundColor: "#E8E8E8" }}
          className="flex-1 text-center text-xs font-semibold uppercase tracking-wider px-3 py-2 border border-neutral-900 text-neutral-900 hover:opacity-80 transition"
        >
          Visit Hiring Page
        </a>
        <button
          onClick={onToggleStar}
          aria-label={starred ? "Remove from starred" : "Star"}
          className="px-2.5 py-2 border border-neutral-300 hover:border-neutral-900 transition"
        >
          {starred ? "★" : "☆"}
        </button>
      </div>
    </article>
  );
}

// JobSiteCard renders one aggregator board (HigherEdJobs, AICAD, etc.)
// with its scraped jobs nested. Shape mirrors SchoolCard but each job
// shows institution + location since aggregators surface jobs from many
// schools at once.
function JobSiteCard({
  site,
  region,
  isPending,
  dismissed,
  onToggleDismissed,
  onSave,
  saveStates,
  savedSet,
  savedKey,
  saveButtonLabel,
  saveButtonClass,
}: {
  site: JobSite;
  region: Region;
  isPending: boolean;
  dismissed: Set<string>;
  onToggleDismissed: (institution: string, url: string) => void;
  onSave: (job: AggregatorJob) => void;
  saveStates: Record<string, SaveState>;
  savedSet: Set<string>;
  savedKey: (institution: string, url: string) => string;
  saveButtonLabel: (s: SaveState) => string;
  saveButtonClass: (s: SaveState) => string;
}) {
  const visitUrl = site.specificUrl || site.baseUrl;

  // Apply the region filter PER-JOB rather than per-card. The aggregator
  // card itself stays visible regardless of filter — only the listings
  // inside change. The badge below shows the filtered count.
  const visibleJobs =
    region === "all"
      ? site.jobs
      : site.jobs.filter((j) => jobMatchesRegion(j.location, region));
  const isFiltered = region !== "all" && visibleJobs.length < site.jobs.length;
  return (
    <article className="border border-neutral-300 bg-white p-5 flex flex-col gap-3 max-h-[640px] shadow-md">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5 min-w-0">
          <h2 className="font-bold leading-tight truncate">{site.name}</h2>
          <span className="text-[10px] uppercase tracking-wider text-neutral-500">
            Aggregator
          </span>
        </div>
        <span className="text-xs text-neutral-500 shrink-0">
          {abbreviate(site.name)}
        </span>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        {isPending && (
          <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 border border-neutral-400 text-neutral-600 inline-flex items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-block w-2.5 h-2.5 border-2 border-neutral-400 border-t-neutral-700 rounded-full animate-spin"
            />
            Loading
          </span>
        )}
        {site.requiresLogin && !isPending && (
          <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 border border-amber-500 bg-amber-50 text-amber-800">
            Auth
          </span>
        )}
        {!isPending && (
          <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 bg-neutral-900 text-white">
            {isFiltered
              ? `${visibleJobs.length} of ${site.jobs.length}`
              : site.jobs.length}{" "}
            {site.jobs.length === 1 ? "match" : "matches"}
          </span>
        )}
      </div>

      <div className="border-t border-neutral-200 pt-3 flex-1 overflow-y-auto">
        {isPending ? (
          <div className="text-xs text-neutral-500 italic py-2 flex items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-block w-3 h-3 border-2 border-neutral-300 border-t-neutral-600 rounded-full animate-spin"
            />
            Scraping…
          </div>
        ) : site.jobs.length === 0 ? (
          <div className="text-xs text-neutral-500 italic py-2">
            {site._meta?.error
              ? site._meta.error
              : site.usefulness !== "1" && site.usefulness !== "2"
                ? "Marked as low-priority in the sheet — not scraped."
                : "No matching positions found."}
          </div>
        ) : visibleJobs.length === 0 ? (
          <div className="text-xs text-neutral-500 italic py-2">
            None of the {site.jobs.length} match{site.jobs.length === 1 ? "" : "es"} are in this region.
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {[...visibleJobs]
              .sort(
                (a, b) => craftSortRank(a.title) - craftSortRank(b.title)
              )
              .map((job) => {
              const key = `${job.source}::${job.id}`;
              const explicit = saveStates[key];
              const defaultState: SaveState = savedSet.has(
                savedKey(job.institution, job.url)
              )
                ? "saved"
                : "idle";
              const state = explicit ?? defaultState;
              const isDismissed = dismissed.has(
                savedKey(job.institution, job.url)
              );
              const focus = craftFocusOf(job.title);
              const core = isCoreFit(focus);
              return (
                <li
                  key={job.id}
                  className={
                    "border p-3 flex flex-col gap-2 transition-opacity " +
                    (core
                      ? "border-l-4 bg-amber-50/40 "
                      : "border-neutral-200 ") +
                    (isDismissed ? "opacity-50" : "")
                  }
                  style={
                    core
                      ? { borderLeftColor: "#FFCB81", borderColor: "#FFCB81" }
                      : undefined
                  }
                >
                  <div className="flex items-start gap-2">
                    <div className="flex-1 flex flex-col gap-1">
                      {core && (
                        <span
                          className="self-start text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 text-neutral-900 border border-neutral-900"
                          style={{ backgroundColor: "#FFCB81" }}
                          title="Core fit — exhibition / experiential / creative-tech"
                        >
                          ✦ CORE
                        </span>
                      )}
                      <div className="text-sm font-semibold leading-snug">
                        {job.title}
                      </div>
                      <WorkModeTag mode={job.workMode} />
                    </div>
                    <DismissToggle
                      on={isDismissed}
                      onClick={() =>
                        onToggleDismissed(job.institution, job.url)
                      }
                    />
                  </div>
                  <div className="text-xs text-neutral-700 leading-snug">
                    <span className="font-semibold">{job.institution}</span>
                    {job.location && (
                      <span className="text-neutral-500"> · {job.location}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[10px] uppercase tracking-wider text-neutral-600">
                    {job.category && (
                      <span className="border border-neutral-300 px-1.5 py-0.5">
                        {job.category}
                      </span>
                    )}
                    {job.datePosted && (
                      <span className="border border-neutral-300 px-1.5 py-0.5">
                        Posted {job.datePosted}
                      </span>
                    )}
                    {job.applyByDate && (
                      <span className="border border-neutral-300 px-1.5 py-0.5">
                        Apply by {job.applyByDate}
                      </span>
                    )}
                    {job.salary && (
                      <span className="border border-neutral-300 px-1.5 py-0.5 normal-case tracking-normal">
                        {job.salary}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 mt-1">
                    <ViewJobButton url={job.url} isNew={job.isNew} />
                    <button
                      onClick={() => onSave(job)}
                      disabled={state === "saving"}
                      className={saveButtonClass(state)}
                      style={
                        state === "saved"
                          ? { backgroundColor: "#00FF51", borderColor: "#00FF51" }
                          : undefined
                      }
                    >
                      {saveButtonLabel(state)}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-neutral-200">
        <a
          href={visitUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{ backgroundColor: "#E8E8E8" }}
          className="flex-1 text-center text-xs font-semibold uppercase tracking-wider px-3 py-2 border border-neutral-900 text-neutral-900 hover:opacity-80 transition"
        >
          Visit Site
        </a>
      </div>
    </article>
  );
}

// Manual save-by-URL modal. Two-stage: (1) paste URL → fetch via
// /api/extract-job → (2) review/edit the LLM-extracted draft → POST to
// /api/save-job. Falls back gracefully when fetch or extraction fails —
// the form just shows up empty and the user fills it in.
type ManualDraft = {
  url: string;
  title: string;
  company: string;
  location: string;
  workMode: "remote" | "hybrid" | "onsite" | "" ;
  sector: string;
};

function ManualSaveModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (institution: string, url: string) => void;
}) {
  const [stage, setStage] = useState<"url" | "form">("url");
  const [urlInput, setUrlInput] = useState("");
  const [draft, setDraft] = useState<ManualDraft | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function handleFetch() {
    const u = urlInput.trim();
    if (!/^https?:\/\//i.test(u)) {
      setError("Paste a full http(s) URL.");
      return;
    }
    setBusy(true);
    setError(null);
    setWarning(null);
    try {
      const res = await fetch("/api/extract-job", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: u }),
      });
      const data = await res.json();
      if (data.error && !data.url) {
        setError(data.error);
        setBusy(false);
        return;
      }
      setDraft({
        url: data.url,
        title: data.title || "",
        company: data.company || "",
        location: data.location || "",
        workMode: data.workMode || "",
        sector: data.sector || "",
      });
      setWarning(data.warning || null);
      setStage("form");
    } catch (e) {
      // Network failed — go to form anyway so user can fill manually
      setDraft({
        url: u,
        title: "",
        company: "",
        location: "",
        workMode: "",
        sector: "",
      });
      setWarning(
        "Couldn't reach the extraction API. Enter the fields manually."
      );
      setStage("form");
    }
    setBusy(false);
  }

  async function handleSave() {
    if (!draft) return;
    if (!draft.title.trim() || !draft.company.trim()) {
      setError("Title and company are required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/save-job", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: draft.title.trim(),
          institution: draft.company.trim(),
          url: draft.url,
          location: draft.location.trim(),
          category: draft.sector.trim(),
          workMode: draft.workMode || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || `HTTP ${res.status}`);
        setBusy(false);
        return;
      }
      // Success or duplicate — both close the modal
      onSaved(draft.company.trim(), draft.url);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white border border-neutral-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-neutral-300">
          <h2 className="text-sm font-bold tracking-wider uppercase">
            {stage === "url" ? "Save a job by URL" : "Confirm and save"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-neutral-500 hover:text-neutral-900 text-lg leading-none"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {stage === "url" && (
          <div className="p-5 space-y-3">
            <p className="text-xs text-neutral-600">
              Paste the URL of any job posting. I&apos;ll fetch the page and
              try to pull the title, company, and details out automatically —
              you confirm before saving.
            </p>
            <input
              type="url"
              autoFocus
              placeholder="https://gallagherdesign.com/position/senior-exhibit-designer/"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !busy) handleFetch();
              }}
              className="w-full text-sm px-3 py-2 border border-neutral-400 focus:border-neutral-900 outline-none"
            />
            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 px-2 py-1.5">
                {error}
              </div>
            )}
            <div className="flex gap-2 justify-end pt-1">
              <button
                type="button"
                onClick={onClose}
                className="text-xs font-semibold px-4 py-2 border border-neutral-400 hover:bg-neutral-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleFetch}
                disabled={busy || !urlInput.trim()}
                className="text-xs font-semibold px-4 py-2 border border-neutral-900 text-neutral-900 hover:opacity-90 disabled:opacity-50"
                style={{ backgroundColor: "#FFF700" }}
              >
                {busy ? "Fetching…" : "Fetch"}
              </button>
            </div>
          </div>
        )}

        {stage === "form" && draft && (
          <div className="p-5 space-y-3">
            {warning && (
              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 px-2 py-1.5">
                {warning}
              </div>
            )}
            <Field label="Job title">
              <input
                type="text"
                value={draft.title}
                onChange={(e) =>
                  setDraft({ ...draft, title: e.target.value })
                }
                className="w-full text-sm px-3 py-2 border border-neutral-400 focus:border-neutral-900 outline-none"
              />
            </Field>
            <Field label="Company">
              <input
                type="text"
                value={draft.company}
                onChange={(e) =>
                  setDraft({ ...draft, company: e.target.value })
                }
                className="w-full text-sm px-3 py-2 border border-neutral-400 focus:border-neutral-900 outline-none"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Location">
                <input
                  type="text"
                  value={draft.location}
                  onChange={(e) =>
                    setDraft({ ...draft, location: e.target.value })
                  }
                  placeholder="e.g. Brooklyn, NY"
                  className="w-full text-sm px-3 py-2 border border-neutral-400 focus:border-neutral-900 outline-none"
                />
              </Field>
              <Field label="Work mode">
                <select
                  value={draft.workMode}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      workMode: e.target.value as ManualDraft["workMode"],
                    })
                  }
                  className="w-full text-sm px-3 py-2 border border-neutral-400 focus:border-neutral-900 outline-none bg-white"
                >
                  <option value="">— unknown —</option>
                  <option value="remote">Remote</option>
                  <option value="hybrid">Hybrid</option>
                  <option value="onsite">On-site</option>
                </select>
              </Field>
            </div>
            <Field label="Sector">
              <select
                value={draft.sector}
                onChange={(e) =>
                  setDraft({ ...draft, sector: e.target.value })
                }
                className="w-full text-sm px-3 py-2 border border-neutral-400 focus:border-neutral-900 outline-none bg-white"
              >
                <option value="">— unspecified —</option>
                <option value="Top-Tier Museum & Exhibit Design Firms">
                  Top-Tier Museum & Exhibit Design Firms
                </option>
                <option value="Experiential & Brand Environment Studios">
                  Experiential & Brand Environment Studios
                </option>
                <option value="Creative Technology & Innovation Studios">
                  Creative Technology & Innovation Studios
                </option>
              </select>
            </Field>
            <Field label="URL">
              <input
                type="url"
                value={draft.url}
                onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                className="w-full text-xs font-mono px-3 py-2 border border-neutral-400 focus:border-neutral-900 outline-none"
              />
            </Field>
            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 px-2 py-1.5">
                {error}
              </div>
            )}
            <div className="flex gap-2 justify-between pt-1">
              <button
                type="button"
                onClick={() => setStage("url")}
                className="text-xs font-semibold px-3 py-2 border border-neutral-400 hover:bg-neutral-100"
              >
                ← Back
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="text-xs font-semibold px-4 py-2 border border-neutral-400 hover:bg-neutral-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={busy}
                  className="text-xs font-semibold px-4 py-2 border border-neutral-900 text-neutral-900 hover:opacity-90 disabled:opacity-50"
                  style={{ backgroundColor: "#00FF51" }}
                >
                  {busy ? "Saving…" : "Save to sheet"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="block text-[10px] font-semibold uppercase tracking-wider text-neutral-600 mb-1">
        {label}
      </span>
      {children}
    </label>
  );
}
