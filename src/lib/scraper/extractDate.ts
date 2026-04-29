// Dates we try to detect, in priority order. First reliable match wins.
// "Open Until Filled" and similar phrases are intentionally NOT dates —
// extractDate returns null for them.
const MONTH =
  "(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)";

// Phrases that PREFIX a date. The label is preserved in output when present.
const LABELS = [
  "posted",
  "posting date",
  "date posted",
  "opened",
  "open date",
  "review begins",
  "review will begin",
  "review starts",
  "application deadline",
  "applications due",
  "apply by",
  "deadline",
];

const LABEL_RE = new RegExp(`(?:${LABELS.join("|")})\\s*[:\\-]?\\s*`, "i");

const PATTERNS: RegExp[] = [
  // ISO: 2026-04-02
  /\b(20\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b/,
  // US: 04/02/2026 or 4-2-2026
  /\b(0?[1-9]|1[0-2])[\/\-](0?[1-9]|[12]\d|3[01])[\/\-](20\d{2})\b/,
  // Month Day, Year: "April 2, 2026" or "Apr 2 2026"
  new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+20\\d{2}\\b`, "i"),
  // Day Month Year: "2 April 2026"
  new RegExp(`\\b\\d{1,2}\\s+${MONTH}\\s+20\\d{2}\\b`, "i"),
];

// Returns a lightly-normalized date string ("April 2, 2026", "2026-04-02", etc.)
// or null if nothing reliable was found.
export function extractDate(text: string | undefined | null): string | null {
  const src = (text ?? "").toString();
  if (!src) return null;

  // 1) Try labelled dates first — more reliable and we preserve the label.
  const labelRegion = new RegExp(
    `(${LABELS.join("|")})\\s*[:\\-]?\\s*([^.\\n]{1,80})`,
    "gi"
  );
  let m: RegExpExecArray | null;
  while ((m = labelRegion.exec(src)) !== null) {
    const label = m[1];
    const after = m[2] ?? "";
    for (const p of PATTERNS) {
      const hit = after.match(p);
      if (hit) {
        return `${capitalize(label)}: ${hit[0]}`.trim();
      }
    }
  }

  // 2) Fall back to any raw date anywhere in the text.
  for (const p of PATTERNS) {
    const hit = src.match(p);
    if (hit) return hit[0];
  }

  return null;
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s;
}
