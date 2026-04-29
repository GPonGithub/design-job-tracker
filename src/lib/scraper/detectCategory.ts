// Rules are checked top-to-bottom; first match wins. Order is important:
// more specific labels (Tenure Track, Professor of Practice, Visiting) must
// appear before broader ones (Lecturer, Full Time).

type Rule = { label: string; patterns: RegExp[] };

const RULES: Rule[] = [
  {
    label: "Tenure Track",
    patterns: [
      /\btenure[-\s]?track\b/i,
      /\btenured?\b/i,
      /\bassistant\s+professor\b/i,
      /\bassociate\s+professor\b/i,
      /\btt\b\s+(faculty|position)/i,
    ],
  },
  {
    label: "Professor of Practice",
    patterns: [
      /\bprofessor\s+of\s+practice\b/i,
      /\bprofessor\s+of\s+the\s+practice\b/i,
    ],
  },
  {
    label: "Visiting",
    patterns: [
      /\bvisiting\s+(assistant\s+)?professor\b/i,
      /\bvisiting\s+faculty\b/i,
      /\bvisiting\s+(artist|scholar|designer|instructor)\b/i,
      /\bvisiting\b/i,
    ],
  },
  {
    label: "Adjunct",
    patterns: [/\badjunct\b/i],
  },
  {
    label: "Lecturer",
    patterns: [/\blecturer\b/i, /\bsenior\s+lecturer\b/i, /\bprincipal\s+lecturer\b/i],
  },
  {
    label: "Part Time",
    patterns: [/\bpart[-\s]?time\b/i, /\bpt\s+faculty\b/i],
  },
  {
    label: "Full Time",
    patterns: [/\bfull[-\s]?time\b/i, /\bft\s+faculty\b/i, /\bcontinuing\s+faculty\b/i, /\bopen\s+rank\b/i],
  },
];

export function detectCategory(text: string | undefined | null): string {
  const t = (text ?? "").toString();
  if (!t) return "Academic Role";
  for (const rule of RULES) {
    if (rule.patterns.some((p) => p.test(t))) return rule.label;
  }
  return "Academic Role";
}
