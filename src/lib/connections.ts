// LinkedIn connection ↔ school matcher.
//
// LinkedIn's "Company" field on each connection is whatever the user
// types into their profile, so we see lots of variants for the same
// institution: "California College of the Arts", "CCA", "California
// College of the Arts (CCA)", "Stanford University", "Stanford GSB",
// "Maryland Institute College of Art (MICA)", "MICA", etc.
//
// Strategy:
//   1. Normalize both sides — lowercase, strip punctuation, drop
//      structural words ("the", "of", "and", "college", "university",
//      "institute", "school"). The remaining tokens are what makes the
//      institution distinctive.
//   2. Match if EITHER:
//        a. normalized strings are equal,
//        b. one normalized string is a substring of the other (handles
//           "CCA" inside "California College of the Arts (CCA)" once
//           we've stripped punctuation and split on spaces), or
//        c. token-set Jaccard similarity ≥ 0.7 (handles partial overlaps
//           like "Stanford" vs "Stanford University").
//
// Acronym handling: LinkedIn users often write the acronym alone (CCA,
// MICA, RISD, SCAD, etc.). When the school name has a parenthetical
// acronym ("Maryland Institute College of Art (MICA)"), we extract it
// and add it to the school's match set. When the connection's company
// is JUST an acronym, we synthesize one from the school's initials and
// compare.

export type LinkedInConnection = {
  firstName: string;
  lastName: string;
  url: string;
  email: string;
  company: string;
  position: string;
  connectedOn: string;
};

// Compact match payload sent to the UI. Drops fields the dashboard
// doesn't render (email, connectedOn) to keep the response small —
// they're still in the sheet if needed later.
export type ConnectionMatch = {
  firstName: string;
  lastName: string;
  position: string;
  company: string;
  profileUrl: string;
};

// Truly content-free words only. Earlier versions of this list dropped
// "college", "university", "institute", "art", etc. — that turned out to
// be a disaster: "California Institute of the Arts" and "California
// College of the Arts" both reduced to just ["california"], producing a
// 100% Jaccard score and matching every CCA connection against CalArts.
// The right answer is to keep institution-type words because they're
// exactly what discriminates similar-named schools.
const STOP_WORDS = new Set(["the", "of", "and", "&"]);

// Strip the parenthetical acronym out of a school name and return both
// halves: ("Maryland Institute College of Art (MICA)" → ["Maryland
// Institute College of Art", "MICA"]). Returns [original, ""] when
// there's no parenthetical.
function splitAcronym(name: string): [string, string] {
  const m = name.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (!m) return [name, ""];
  return [m[1].trim(), m[2].trim()];
}

// Synthesize an acronym from a name's distinctive tokens. Used for
// fall-through matching when a connection's Company is just letters
// like "RISD" but the sheet has "Rhode Island School of Design" with
// no parenthetical.
function synthesizeAcronym(name: string): string {
  return name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w) && !STOP_WORDS.has(w.toLowerCase()))
    .map((w) => w[0].toUpperCase())
    .join("");
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\w\s]/g, " ") // strip punctuation
    .replace(/\s+/g, " ")
    .trim();
}

// Tokenize after dropping structural / generic words. Returns the
// distinctive tokens that should drive matching ("california" "art").
function distinctiveTokens(s: string): string[] {
  return normalize(s)
    .split(" ")
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
}

function jaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let intersect = 0;
  for (const x of sa) if (sb.has(x)) intersect++;
  return intersect / (sa.size + sb.size - intersect);
}

// Build the set of strings a connection's Company could match against
// for a given school. Includes the school's full name + any explicit
// or synthesized acronym. All values lowercase + normalized.
function buildSchoolMatchKeys(schoolName: string): {
  full: string;
  tokens: string[];
  acronym: string;
} {
  const [bare, parenAcronym] = splitAcronym(schoolName);
  const acronym = (parenAcronym || synthesizeAcronym(bare)).toLowerCase();
  return {
    full: normalize(bare),
    tokens: distinctiveTokens(bare),
    acronym,
  };
}

// Predicate: does this connection's company match this school?
export function companiesMatch(
  schoolName: string,
  connectionCompany: string
): boolean {
  if (!schoolName || !connectionCompany) return false;
  const school = buildSchoolMatchKeys(schoolName);
  const co = {
    full: normalize(connectionCompany),
    tokens: distinctiveTokens(connectionCompany),
    raw: connectionCompany.trim().toLowerCase(),
  };

  // 1. Exact normalized match — handles "California College of the Arts"
  //    on both sides regardless of capitalization or punctuation.
  if (school.full === co.full) return true;

  // 2. Acronym match — strict equality only. Earlier versions matched
  //    if the acronym was a TOKEN inside the connection's company
  //    ("Blanchard Consulting SF" matching "University of San Francisco"
  //    via the synthesized "SF" acronym, "AC Eclectic" matching "Austin
  //    Community College" via "AC", etc.). We now require the connection's
  //    company to BE the acronym after normalization. "MICA" matches
  //    "Maryland Institute College of Art (MICA)"; "Stripe SF" doesn't
  //    match "University of San Francisco".
  if (school.acronym.length >= 2) {
    if (co.full === school.acronym || co.raw === school.acronym) {
      return true;
    }
  }

  // 3. Bidirectional substring — both sides must be substantial (≥8
  //    chars). Catches "Stanford" → "Stanford University" and "Stanford
  //    University Department of Art" → "Stanford University". The length
  //    gate stops short generic words like "Arts" from substring-matching
  //    every long school name that happens to contain them.
  if (school.full.length >= 8 && co.full.length >= 8) {
    if (
      co.full.includes(school.full) ||
      school.full.includes(co.full)
    ) {
      return true;
    }
  }

  // 4. Token-set Jaccard ≥ 0.7. With the trimmed STOP_WORDS the tokens
  //    that survive ("california", "college", "arts") carry real
  //    discriminating power — no longer the case that two unrelated
  //    schools both reduce to one shared geography token.
  if (school.tokens.length > 0 && co.tokens.length > 0) {
    if (jaccard(school.tokens, co.tokens) >= 0.7) return true;
  }

  return false;
}

// Run a connection list against a school and return the matches in a
// stable, UI-friendly shape. Sorted by last name → first name.
export function matchConnectionsForSchool(
  schoolName: string,
  connections: LinkedInConnection[]
): ConnectionMatch[] {
  const out: ConnectionMatch[] = [];
  for (const c of connections) {
    if (!c.company) continue;
    if (!companiesMatch(schoolName, c.company)) continue;
    out.push({
      firstName: c.firstName,
      lastName: c.lastName,
      position: c.position,
      company: c.company,
      profileUrl: c.url,
    });
  }
  out.sort((a, b) =>
    (a.lastName + a.firstName)
      .toLowerCase()
      .localeCompare((b.lastName + b.firstName).toLowerCase())
  );
  return out;
}
