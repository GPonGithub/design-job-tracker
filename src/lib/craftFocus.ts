// Craft-focus classification for surfacing the user's core craft
// (exhibition / experiential / creative-tech) above adjacent design work
// (UX, brand, motion). Used by the UI to sort and badge jobs WITHOUT
// dropping any — the 2D UX and brand jobs stay browsable, just lower
// down the list.
//
// Categories are mutually exclusive — one focus per job. Order in
// craftFocusOf() defines priority: more specific buckets win when a
// title plausibly matches multiple. e.g. "Senior Experiential Graphic
// Designer" → "exhibit" (the experiential signal is rarer and more
// load-bearing than the graphic-designer pattern).

export type CraftFocus =
  | "exhibit" // exhibition / exhibit / experiential / environmental / spatial / immersive
  | "creative-tech" // creative tech, interactive engineering, technical artistry
  | "ux" // UX / UI / interaction / product / experience design
  | "brand" // graphic / visual / motion / brand / communications / multimedia
  | "producer" // creative producer / experience producer / etc.
  | "leadership" // creative director / design director / head of X / principal
  | "other"; // catch-all — title didn't match any bucket cleanly

// Bullseye categories — these jobs sort to the top and get the CORE badge.
// Leadership ALSO counts as core if the title is exhibit-flavored
// ("Director of Exhibition Design"), but we handle that inside
// craftFocusOf by checking exhibit first.
const CORE_FOCI: CraftFocus[] = ["exhibit", "creative-tech"];

// Order matters: more specific patterns first.
const PATTERNS: Array<{ focus: CraftFocus; re: RegExp }> = [
  // 1. Exhibit / experiential — single keyword wins, regardless of role noun.
  // Catches "Senior Exhibition Designer", "Spatial Designer — Pop-Up Retail",
  // "Environmental Graphic Designer", "Immersive Media Designer".
  {
    focus: "exhibit",
    re: /\b(exhibition|exhibit|experiential|environmental|spatial|immersive)\b/i,
  },

  // 2. Creative-tech roles — interactive/creative-flavored engineering and
  // technical-artistry. Don't accept bare "front-end developer" because that
  // catches generic web roles; require a creative-tech qualifier.
  {
    focus: "creative-tech",
    re: /\b(creative\s+(?:technologist|developer|coder)|interactive\s+(?:developer|engineer)|exhibit\s+developer|technical\s+artist|prototyper|web\s*gl|touch\s*designer)\b/i,
  },

  // 3. Producer track — must be checked BEFORE leadership so "Creative
  // Producer" doesn't fall through to /creative\s+director|leader/.
  {
    focus: "producer",
    re: /\b(creative|experience|interactive|digital|content)\s+producer\b/i,
  },

  // 4. UX / product / interaction / experience / digital design. The
  // optional "design" infix catches "Product Design Lead", "Experience
  // Design Manager", "UX Design Director" — common at firms that
  // prefer the "X Design [Role]" pattern over "X Designer".
  {
    focus: "ux",
    re: /\b(ux\/ui|ui\/ux|ux|ui|interaction|product|experience|digital)\s+(?:design\s+)?(designer|engineer|director|lead|manager|architect)/i,
  },

  // 5. Brand / visual / motion / graphic — "Graphic Designer", "Senior
  // Visual Designer", "Motion Designer", "Brand Designer", "Multimedia
  // Designer". Excludes "Senior Experiential Graphic Designer" because
  // exhibit already won in step 1.
  {
    focus: "brand",
    re: /\b(graphic|visual|motion|brand|communications?|multimedia)\s+(designer|director|lead|manager)/i,
  },

  // 6. Generic design leadership — "Creative Director", "Design Director",
  // "Studio Director", "Design Manager", "Creative Design Manager",
  // "Head of Design / Experience / Creative / etc.", "Principal Designer".
  // Final because leadership cuts across crafts.
  {
    focus: "leadership",
    re: /\b((?:associate|group)\s+)?(creative|design|art|studio)\s+(director|manager)\b|\bhead\s+of\s+(design|experience|creative|interactive|brand|digital|motion)\b|\bprincipal\s+designer\b|\bstaff\s+designer\b/i,
  },
];

export function craftFocusOf(title: string | null | undefined): CraftFocus {
  const t = (title || "").toString();
  if (!t) return "other";
  for (const p of PATTERNS) {
    if (p.re.test(t)) return p.focus;
  }
  return "other";
}

export function isCoreFit(focusOrTitle: CraftFocus | string): boolean {
  const focus =
    typeof focusOrTitle === "string" && PATTERNS.some((p) => p.focus === focusOrTitle)
      ? (focusOrTitle as CraftFocus)
      : craftFocusOf(focusOrTitle as string);
  return CORE_FOCI.includes(focus);
}

// Sort key: core jobs first (sorted within core by exhibit > creative-tech),
// then producer/ux/leadership/brand/other in that order. Ties broken by
// original index so the sort is stable.
const SORT_RANK: Record<CraftFocus, number> = {
  exhibit: 0,
  "creative-tech": 1,
  producer: 2,
  ux: 3,
  leadership: 4,
  brand: 5,
  other: 6,
};

export function craftSortRank(title: string | null | undefined): number {
  return SORT_RANK[craftFocusOf(title)];
}

// Human-readable label for the badge.
export function craftFocusLabel(focus: CraftFocus): string {
  switch (focus) {
    case "exhibit":
      return "EXHIBIT/EXPERIENTIAL";
    case "creative-tech":
      return "CREATIVE TECH";
    case "ux":
      return "UX/PRODUCT";
    case "brand":
      return "BRAND/VISUAL";
    case "producer":
      return "PRODUCER";
    case "leadership":
      return "LEADERSHIP";
    case "other":
      return "OTHER";
  }
}
