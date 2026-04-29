import { normalizeLower } from "./normalize";

// Source of truth: KEYWORDS.md in the project root. If you edit this file
// without editing KEYWORDS.md (and vice versa), the LLM prompt and the regex
// will drift apart. Keep them in lockstep.
//
// Each keyword is a substring matched against a lowercased title. Order
// doesn't matter; we use .some(includes) below. Keep them in lowercase.

export const RELEVANT_KEYWORDS: string[] = [
  // Design craft (core)
  "ux designer",
  "ui designer",
  "ux/ui designer",
  "ui/ux designer",
  "interaction designer",
  "ixd designer",
  "experience designer",
  "experiential designer",
  "exhibition designer",
  "exhibit designer",
  "environmental designer",
  "spatial designer",
  "media designer",
  "interactive designer",
  "digital designer",
  "multimedia designer",
  "visual designer",
  "motion designer",
  "graphic designer",
  "communications designer",
  "service designer",
  "content designer",

  // Creative technology
  "creative developer",
  "interactive developer",
  "exhibit developer",
  "interactive engineer",
  "technical artist",
  "prototyper",
  "front-end developer",
  "front end developer",
  "frontend developer",

  // Immersive
  "immersive designer",
  "immersive media designer",

  // Producer (creative track)
  "creative producer",
  "experience producer",
  "interactive producer",
  "digital producer",
  "content producer",

  // Leadership — explicit phrases
  "design director",
  "creative director",
  "art director",
  "associate creative director",
  "studio director",
  "head of design",
  "head of experience",
  "head of creative",
  "head of interactive",
  "head of brand",
  "head of digital",
  "head of motion",
  "design manager",
  "design lead",
  "principal designer",
  "staff designer",
  "group creative director",
  "director of design",
  "director of experience",
  "director of creative",
  "director of interactive",
];

// Substrings that, if present in a title, immediately reject it. Applied
// BEFORE the include check, so anything here wins over a positive keyword
// match. Keep these specific — overly-broad negatives wreck recall.
//
// Two flavors mixed in: real role-type negatives (sales designer, fabricator)
// + web-chrome negatives (login, cookie banner) carried over from the
// faculty app's anchor scanner.
export const HARD_NEGATIVES: string[] = [
  // Role-type negatives (per user's approved exclude list)
  "sales designer",
  "sales engineer",
  "business development",
  "account executive",
  "account manager",
  "marketing manager",
  "marketing designer",
  "people operations",
  "talent acquisition",
  "receptionist",
  "office manager",
  "bookkeeper",
  "operations manager",
  "fabricator",
  "shop technician",
  "production manager",
  "exhibit production manager",
  "welder",
  "metalworker",
  "carpenter",
  "solutions architect",
  // Note: "project manager" intentionally NOT a hard negative; the LLM
  // disambiguates creative-producer-flavored PMs from operations PMs.
  // Note: "graphic designer" and "architect" intentionally NOT hard
  // negatives; the LLM disambiguates exhibition-graphics roles from
  // print-collateral and experiential-architect roles from building.

  // Web-chrome negatives — anchor text that's clearly not a job title
  "login",
  "sign in",
  "cookie",
  "privacy policy",
  "terms of use",
  "accessibility statement",
  "site map",
  "sitemap",
  "skip to content",
  "skip to main",
  "apply now",
  "submit an application",
  "disable cookies",
  "manage cookies",
  "cookie preferences",
  "how to disable",
];

// Role / hiring-context words — at least one of these must appear for
// the text to count as a real design-firm job posting. This filters out
// e.g. department names, program titles, navigation chrome, and external
// link text that merely *contains* one of the RELEVANT_KEYWORDS above.
//
// Word-bounded. Liberal on purpose — the LLM relevance pass is where
// surgical filtering happens.
const JOB_NOUN_RE =
  /\b(designer|developer|engineer|producer|director|lead|manager|principal|head|technologist|prototyper|artist|strategist|hiring|recruitment|opportunity|opening|position|role)\b/i;

// Anchor-text prefixes that indicate the text isn't a job title at all.
const NON_TITLE_ANCHOR_RE = /^(https?:\/\/|www\.|#|mailto:|tel:|javascript:)/i;

// Does this anchor text plausibly look like it could be a job title? Used
// by the generic extractor to reject URL-strings and other non-title
// anchors before they reach the keyword/noun filter.
//
// Requires the anchor text itself to carry either a craft keyword
// (e.g. "interaction design") or a role noun (e.g. "designer"). Without
// this, anchors like "Learn more about..." or "JPF05003" can leak through.
export function looksLikeJobTitle(anchorText: string): boolean {
  const t = normalizeLower(anchorText);
  if (!t) return false;
  if (t.length < 5) return false;                 // too short to be a title
  if (NON_TITLE_ANCHOR_RE.test(t)) return false;  // looks like a URL / mailto
  if (!/[a-z]/i.test(t)) return false;            // pure numbers/punctuation
  const anchorHasKeyword = RELEVANT_KEYWORDS.some((k) => t.includes(k));
  const anchorHasJobNoun = JOB_NOUN_RE.test(t);
  if (!anchorHasKeyword && !anchorHasJobNoun) return false;
  return true;
}

export function isRelevantJob(text: string): boolean {
  const t = normalizeLower(text);
  if (!t) return false;
  // Hard negatives win first — sales designer, fabricator, etc.
  if (HARD_NEGATIVES.some((n) => t === n || t.includes(n))) return false;
  // Must contain at least one approved title phrase.
  if (!RELEVANT_KEYWORDS.some((k) => t.includes(k))) return false;
  // Must contain a role noun — usually redundant since the keywords
  // already include role nouns, but keeps random matches like
  // "department of interaction design" from passing.
  if (!JOB_NOUN_RE.test(t)) return false;
  return true;
}
