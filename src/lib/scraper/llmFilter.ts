import Anthropic from "@anthropic-ai/sdk";
import type { Job, LlmDecision } from "./types";

// Second-pass relevance filter backed by Claude Haiku 4.5. Each candidate job
// gets a binary relevance decision + a confidence + a role_type + a short
// rationale. The regex filter in keywords.ts runs first and does ~90% of the
// work; the LLM is called to:
//   (a) DOUBLE-CHECK regex passes — drops false positives the regex let
//       through (department names that happen to contain keywords, etc).
//   (b) RESCUE regex rejections that contain any design role-noun —
//       catches postings like "Senior Producer, Interactive" or
//       "Lead Engineer, Creative Tech" that our keyword list doesn't
//       know about.
//
// Design constraints:
//   - Must degrade gracefully when ANTHROPIC_API_KEY is missing (returns
//     the input unmodified with `_llm` unset). Keeps V1 working for anyone
//     who pulls the repo without a key.
//   - Must be cheap: Haiku at ~$0.80/M input, $4/M output. Batched so one
//     HTTP round-trip decides multiple jobs. ~150 input + ~50 output tokens
//     per job = well under $0.01 per school refresh.
//   - Must cache per-URL, 6h TTL, aligned with the existing scrape cache.
//     Repeat dashboard refreshes within 6h pay zero LLM cost.
//   - Must be resilient: a single API error doesn't nuke the dashboard.
//     On failure we keep the regex decision and mark `_llm: null`.

// LlmDecision is exported from types.ts so the rest of the codebase can
// read `_llm` off a Job without importing this module.
export type { LlmDecision };

// Convenience alias for code that wants to be explicit about always having
// `_llm` populated (the applyLlmFilter helper below returns these).
export type JobWithLlm = Job & { _llm: LlmDecision | null };

// LLM input item — what we show Claude about one candidate.
export type LlmCandidate = {
  title: string;
  institution?: string;
  location?: string;
  snippet?: string; // any additional context text we have
  url: string;
  // Whether the regex already passed or rejected this candidate. Helps the
  // model calibrate — a regex-pass we mostly want to confirm, a regex-reject
  // we want to rescue only with high confidence.
  regexPassed: boolean;
};

// 6h aligned with the scrape cache.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const BATCH_SIZE = 10;
const MODEL = "claude-haiku-4-5-20251001";
// 2400 because the design-firm prompt asks for richer rationales than the
// faculty version did. With 10 candidates × ~150 tokens of decision each
// (object with relevant/confidence/role_type/rationale/work_mode), we need
// headroom. Bumped from 800 — the prior value was truncating ~75% of
// batches mid-array, dropping every decision in the affected batch.
const MAX_TOKENS = 2400;

type CacheEntry = { decision: LlmDecision; fetchedAt: number };
const cache = new Map<string, CacheEntry>();

function getCached(url: string): LlmDecision | null {
  const hit = cache.get(url);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > CACHE_TTL_MS) return null;
  return hit.decision;
}

function setCached(url: string, decision: LlmDecision) {
  cache.set(url, { decision, fetchedAt: Date.now() });
}

let _clientMemo: Anthropic | null | undefined;
function getClient(): Anthropic | null {
  if (_clientMemo !== undefined) return _clientMemo;
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    console.warn(
      "[llmFilter] ANTHROPIC_API_KEY not set — skipping LLM relevance pass. " +
        "Regex-only behavior remains in effect."
    );
    _clientMemo = null;
    return null;
  }
  _clientMemo = new Anthropic({ apiKey: key });
  return _clientMemo;
}

// The system prompt. Deliberately explicit about who the user is and what
// counts as relevant. If this criteria drifts, the LLM decisions drift.
//
// Source of truth for the relevance taxonomy: KEYWORDS.md in the project
// root. Keep this prompt and that file in lockstep.
const SYSTEM_PROMPT = `You are screening job postings at design firms and creative-tech studios on behalf of a working designer with a background in interaction design, experience design, and exhibition / experiential / creative-technology work. He has worked at studios in the immersive-media / interactive installation space and is now looking for design-craft and design-leadership roles at exhibition design firms (Local Projects, Bluecadet, RAA, Tellart, etc.), experiential / brand-environment studios (Rockwell Group, Meow Wolf, Moment Factory, etc.), and creative-tech / digital studios (Active Theory, MediaMonks/Monks, etc.).

A posting is RELEVANT if BOTH are true:

1. It is a hands-on design / development / creative-direction / creative-producer role — NOT sales, business development, account management, HR / People Ops, finance, marketing-only, generic operations, admin / receptionist, fabrication-shop labor, or generic project management.

2. The craft is one of:
   - Design craft: UX, UI, UX/UI, interaction (IxD), experience, experiential, exhibition, exhibit, environmental, spatial, media, interactive, digital, multimedia, visual, motion, graphic, communications, service, or content design.
   - Creative technology: creative developer, interactive developer, exhibit developer, interactive engineer, technical artist, prototyper, front-end developer (creative).
   - Immersive: immersive designer, immersive media designer.
   - Creative producer: creative producer, experience producer, interactive producer, digital producer, content producer.
   - Design leadership: design director, creative director, art director, associate creative director, studio director, head of design / experience / creative / interactive / brand / digital / motion, design manager, design lead, principal designer, staff designer, group creative director, director of design / experience / creative / interactive.

All seniority levels are in scope: junior, associate, assistant, mid, senior, lead, principal, staff, head of, director of.

A posting is NOT RELEVANT if any of these apply:
  - Sales designer, sales engineer, business development, account executive/manager, marketing manager (when not creative-design-leadership), HR / People Operations / Talent Acquisition, recruiter, receptionist / office manager, finance / accountant / bookkeeper, operations manager.
  - Generic project manager (PM that isn't creative-producer flavored). RESCUE creative-producer-flavored PM titles: "Senior Project Manager, Interactive" → relevant. "Project Manager, Operations" → not relevant.
  - Fabrication / production-shop labor: fabricator, shop technician, welder, metalworker, carpenter, exhibit production manager (build-shop sense). Note: "Production Designer" can be a real creative role at experiential firms — judge by the description if available.
  - "Graphic designer" doing print-collateral / marketing-only work. RESCUE exhibition-graphics, environmental-graphics, or design-leadership graphic roles at firms in the exhibition / experiential / creative-tech space.
  - "Architect" without an "experience", "experiential", or "interaction" qualifier (i.e. building architecture is out, experience architecture is in).
  - CGI artist working on advertising spots (vs. interactive / installation / exhibition).
  - Solutions architect, sales engineer, engineering management roles disconnected from design craft.
  - The title is just a department name, navigation chrome, or has no role verb.
  - It's a job for students or interns (student assistant, intern, work-study) — though a paid full-time "Junior Designer" IS in scope.

Be especially careful with "Associate" — at most firms it's junior-level and thus IN scope. At Pentagram-style partnerships, "Associate Partner" is senior leadership and also in scope. Either way: relevant.

You will be given multiple candidate postings at once. For EACH, respond with a JSON object:
  {
    "index": <0-based position in the input array>,
    "relevant": true | false,
    "confidence": <0..1>,
    "role_type": "<short phrase: senior designer, creative director, exhibit developer, creative producer, design lead, etc — or 'non-role' if it's not actually a job posting>",
    "rationale": "<one sentence explaining the decision, naming the craft and the seniority signal you used>",
    "work_mode": "remote" | "hybrid" | "onsite" | null
  }

For "work_mode": only set "remote", "hybrid", or "onsite" when the title or snippet provides a CLEAR signal — words like "(Remote)", "Hybrid", "On-Site", "In-Person", "WFH", "Distributed", or any explicit modality marker. When the title is silent on modality (e.g. just "Senior UX Designer"), return null. Don't guess from company HQ or location.

Return all decisions as a single JSON array. No prose outside the array.`;

function buildUserMessage(cands: LlmCandidate[]): string {
  const lines = cands.map((c, i) => {
    const parts = [`[${i}] TITLE: ${c.title}`];
    if (c.institution) parts.push(`INSTITUTION: ${c.institution}`);
    if (c.location) parts.push(`LOCATION: ${c.location}`);
    if (c.snippet) parts.push(`SNIPPET: ${c.snippet.slice(0, 400)}`);
    parts.push(`REGEX_PASSED: ${c.regexPassed}`);
    return parts.join("\n");
  });
  return `Classify the following ${cands.length} candidate(s):\n\n${lines.join("\n\n")}`;
}

type ParsedDecision = {
  index: number;
  relevant: boolean;
  confidence: number;
  role_type?: string;
  rationale?: string;
  work_mode?: string | null;
};

function extractJsonArray(text: string): ParsedDecision[] {
  // Strip code fences if present
  let body = text.trim();
  if (body.startsWith("```")) {
    body = body.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  }
  // Find the first [ to start the array
  const first = body.indexOf("[");
  if (first < 0) throw new Error("no JSON array in response");

  // Try the clean path first: full array with closing ]
  const last = body.lastIndexOf("]");
  if (last > first) {
    try {
      const parsed = JSON.parse(body.slice(first, last + 1));
      if (Array.isArray(parsed)) return parsed as ParsedDecision[];
    } catch {
      // Fall through to salvage path
    }
  }

  // Salvage path: response was truncated mid-array (most likely max_tokens
  // hit). Walk the body from the opening [ and extract every COMPLETE
  // top-level {...} object, stopping at the first incomplete one. This way
  // a 10-candidate batch that gets truncated at item 8 still yields 7-8
  // valid decisions instead of zero.
  const objects: ParsedDecision[] = [];
  let depth = 0;
  let inString = false;
  let escape = false;
  let objStart = -1;
  for (let i = first + 1; i < body.length; i++) {
    const c = body[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (inString) {
      if (c === "\\") escape = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      continue;
    }
    if (c === "{") {
      if (depth === 0) objStart = i;
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0 && objStart >= 0) {
        const slice = body.slice(objStart, i + 1);
        try {
          const obj = JSON.parse(slice) as ParsedDecision;
          objects.push(obj);
        } catch {
          // skip malformed; keep walking
        }
        objStart = -1;
      }
    }
  }
  if (objects.length === 0) {
    throw new Error("no JSON array in response (and salvage found 0 objects)");
  }
  console.warn(
    `[llmFilter] salvaged ${objects.length} decisions from truncated response (full parse failed)`
  );
  return objects;
}

async function classifyBatch(
  client: Anthropic,
  cands: LlmCandidate[]
): Promise<Map<number, LlmDecision>> {
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserMessage(cands) }],
  });

  const text = res.content
    .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");

  const parsed = extractJsonArray(text);
  const byIndex = new Map<number, LlmDecision>();
  for (const p of parsed) {
    if (typeof p.index !== "number") continue;
    let workMode: "remote" | "hybrid" | "onsite" | undefined;
    const wm = (p.work_mode ?? "").toString().toLowerCase().trim();
    if (wm === "remote" || wm === "hybrid" || wm === "onsite") {
      workMode = wm as typeof workMode;
    }

    byIndex.set(p.index, {
      relevant: Boolean(p.relevant),
      confidence:
        typeof p.confidence === "number" && p.confidence >= 0 && p.confidence <= 1
          ? p.confidence
          : 0.5,
      roleType: (p.role_type ?? "").toString().slice(0, 80) || "unknown",
      rationale: (p.rationale ?? "").toString().slice(0, 240),
      workMode,
    });
  }
  return byIndex;
}

// Classify candidates in parallel batches. Returns decisions aligned to input
// order — any candidate the LLM failed to classify gets a null decision.
export async function classifyCandidates(
  cands: LlmCandidate[]
): Promise<(LlmDecision | null)[]> {
  if (cands.length === 0) return [];
  const client = getClient();
  if (!client) return cands.map(() => null);

  // Check cache first; only send uncached to the API.
  const out: (LlmDecision | null)[] = new Array(cands.length).fill(null);
  const uncachedIdx: number[] = [];
  for (let i = 0; i < cands.length; i++) {
    const hit = getCached(cands[i].url);
    if (hit) out[i] = hit;
    else uncachedIdx.push(i);
  }
  if (uncachedIdx.length === 0) return out;

  // Chunk the uncached candidates.
  const batches: number[][] = [];
  for (let i = 0; i < uncachedIdx.length; i += BATCH_SIZE) {
    batches.push(uncachedIdx.slice(i, i + BATCH_SIZE));
  }

  // Fire batches in parallel. Bounded by the number of candidates per school;
  // for a typical refresh that's 20-50 jobs per school, so 2-5 batches.
  const results = await Promise.all(
    batches.map(async (idxs) => {
      const subset = idxs.map((i) => cands[i]);
      try {
        const byLocalIndex = await classifyBatch(client, subset);
        // Map local batch index → global candidate index
        const pairs: Array<[number, LlmDecision]> = [];
        for (let j = 0; j < subset.length; j++) {
          const d = byLocalIndex.get(j);
          if (d) pairs.push([idxs[j], d]);
        }
        return pairs;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[llmFilter] batch failed: ${msg}`);
        return [] as Array<[number, LlmDecision]>;
      }
    })
  );

  for (const pairs of results) {
    for (const [globalIdx, d] of pairs) {
      out[globalIdx] = d;
      setCached(cands[globalIdx].url, d);
    }
  }
  return out;
}

// Convenience helper: given existing jobs that already passed regex, return
// the same jobs annotated with `_llm` decisions (and confidence-drop the
// ones the LLM says aren't relevant unless `relaxed` is true).
export async function applyLlmFilter(
  institution: string,
  jobs: Job[],
  options: { relaxed?: boolean } = {}
): Promise<JobWithLlm[]> {
  if (jobs.length === 0) return [];
  const cands: LlmCandidate[] = jobs.map((j) => ({
    title: j.title,
    institution,
    url: j.url,
    regexPassed: true,
  }));
  const decisions = await classifyCandidates(cands);
  const out: JobWithLlm[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const d = decisions[i];
    const job: JobWithLlm = { ...jobs[i], _llm: d ?? null };
    if (d && !d.relevant && !options.relaxed) continue;
    out.push(job);
  }
  return out;
}
