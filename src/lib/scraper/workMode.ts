// Work-mode inference: was the job posting described as Remote, Hybrid,
// or On-site / In-person?
//
// Some sources expose this as a structured field (HigherEdJobs has
// `RemoteType`, AICAD/Niceboard has `is_remote` + `remote_only`). For
// those we map the structured value directly. Everywhere else we fall
// back to scanning the job title for marker phrases — most common when
// the school explicitly calls out modality in the title (e.g. "Adjunct
// Faculty - User Experience Design (Asynchronous)" or "Online Lecturer
// in Game Design").
//
// We deliberately don't scan job descriptions: most adapters don't fetch
// detail pages, and the descriptions that do come back via API are long
// and noisy (every academic posting mentions "campus" somewhere). Title
// keywords are a high-precision signal.
//
// When we can't tell, return undefined and the UI shows no tag rather
// than a misleading default.

export type WorkMode = "remote" | "hybrid" | "onsite";

// Phrases that signal "remote" when present in a title. Word-bounded
// where possible so "Online Lecturer" matches but "Sentinelline" doesn't.
const REMOTE_PATTERNS: RegExp[] = [
  /\b(?:fully\s+)?online\b/i,
  /\bonline\s+only\b/i,
  /\basynchronous\b/i,
  /\bdistance\s+(?:learning|education)\b/i,
  /\b100%\s*remote\b/i,
  /\bfully\s+remote\b/i,
  /\bvirtual\s+(?:faculty|instructor|professor|teaching)\b/i,
  // Bare "Remote" in parentheses or at the end — strong signal in titles.
  /\(\s*remote\s*\)/i,
  /\s+-\s+remote(?:\s|$)/i,
  /\s+remote\s*$/i,
];

const HYBRID_PATTERNS: RegExp[] = [
  /\bhybrid\b/i,
  /\bblended\s+(?:learning|delivery)\b/i,
  /\bonline\s*\/\s*on[\s-]?campus\b/i,
  /\bremote\s*\/\s*on[\s-]?campus\b/i,
  /\bin[\s-]person\s*\/\s*online\b/i,
];

const ONSITE_PATTERNS: RegExp[] = [
  /\bon[\s-]?campus(?:\s+only)?\b/i,
  /\bin[\s-]?person\b/i,
  /\bin[\s-]?residence\b/i,
  /\bresident(?:ial)?\s+faculty\b/i,
];

export function inferWorkModeFromText(...parts: Array<string | undefined>): WorkMode | undefined {
  const text = parts.filter(Boolean).join(" ");
  if (!text) return undefined;
  // Hybrid wins if both hybrid and remote markers are present (someone
  // who calls it "Online/Hybrid" means hybrid, not pure remote).
  if (HYBRID_PATTERNS.some((re) => re.test(text))) return "hybrid";
  if (REMOTE_PATTERNS.some((re) => re.test(text))) return "remote";
  if (ONSITE_PATTERNS.some((re) => re.test(text))) return "onsite";
  return undefined;
}

// HigherEdJobs `RemoteType` API value → canonical WorkMode.
// Mapping is best-effort — HEJ doesn't publicly document the values
// and rate-limits our probes, so we observe the dominant value (1) maps
// to onsite-style postings and assume the alternate codes correspond
// to remote/hybrid in some order. Adjusting these is cheap if we ever
// confirm the actual contract.
export function workModeFromHigherEdJobs(rt: number | undefined): WorkMode | undefined {
  if (rt === 2) return "remote";
  if (rt === 3) return "hybrid";
  if (rt === 1) return "onsite";
  return undefined;
}

// Niceboard (AICAD) work-mode booleans → canonical WorkMode.
//   remote_only=true     → fully remote
//   is_remote=true       → remote-friendly (treated as hybrid here since
//                          on-site is also acceptable)
//   both false           → onsite
export function workModeFromNiceboard(
  isRemote: boolean | undefined,
  remoteOnly: boolean | undefined
): WorkMode | undefined {
  if (remoteOnly) return "remote";
  if (isRemote) return "hybrid";
  if (isRemote === false && remoteOnly === false) return "onsite";
  return undefined;
}

// Description-aware modality inference. Used when a parser can fetch
// the full posting body (e.g. Workday's `jobPostingInfo.jobDescription`
// JSON) and wants a stronger answer than title keywords give.
//
// IMPORTANT: this helper deliberately does NOT report onsite from the
// description. Almost every academic posting mentions "campus" or
// "in-person" somewhere — even genuinely remote roles will say "the
// candidate need not visit campus" or describe the campus in
// background. Detecting onsite from descriptions produces too many
// false positives. We accept "unknown" rather than guess.
//
// Strong remote markers (any one trips the flag):
//   - "fully online" / "100% remote" / "fully remote" / "online only"
//   - "virtual office hours" (a tell — only happens with online courses)
//   - "online learning environment" / "online courses" / "online classes"
//   - 2+ occurrences of "asynchronous" (one mention can describe a
//     particular module; multiple mentions = the whole job)
//
// Hybrid markers: the word "hybrid" or "blended learning/delivery".
export function inferWorkModeFromDescription(
  desc: string | undefined
): WorkMode | undefined {
  if (!desc) return undefined;
  if (/\b(?:hybrid|blended\s+(?:learning|delivery))\b/i.test(desc)) return "hybrid";
  if (/\b(?:fully\s+online|100%\s*remote|fully\s+remote|online\s+only)\b/i.test(desc)) {
    return "remote";
  }
  if (/\bvirtual\s+office\s+hours\b/i.test(desc)) return "remote";
  if (/\bonline\s+(?:learning\s+environment|courses?|classes?|instruction|teaching)\b/i.test(desc)) {
    return "remote";
  }
  const asyncMatches = desc.match(/\basynchronous\b/gi);
  if (asyncMatches && asyncMatches.length >= 2) return "remote";
  return undefined;
}
