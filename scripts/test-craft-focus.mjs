// Smoke test the craft-focus classifier against real titles we've already
// seen come back from Coroflot, Dribbble, and Workday. Inline regex
// duplicate (same as src/lib/craftFocus.ts) since plain node can't
// import .ts.

const PATTERNS = [
  {
    focus: "exhibit",
    re: /\b(exhibition|exhibit|experiential|environmental|spatial|immersive)\b/i,
  },
  {
    focus: "creative-tech",
    re: /\b(creative\s+(?:technologist|developer|coder)|interactive\s+(?:developer|engineer)|exhibit\s+developer|technical\s+artist|prototyper|web\s*gl|touch\s*designer)\b/i,
  },
  {
    focus: "producer",
    re: /\b(creative|experience|interactive|digital|content)\s+producer\b/i,
  },
  {
    focus: "ux",
    re: /\b(ux\/ui|ui\/ux|ux|ui|interaction|product|experience)\s+(designer|engineer|director|lead|manager|architect)/i,
  },
  {
    focus: "brand",
    re: /\b(graphic|visual|motion|brand|communications?|multimedia)\s+(designer|director|lead|manager)/i,
  },
  {
    focus: "leadership",
    re: /\b((?:associate|group)\s+)?(creative|design|art|studio)\s+director\b|\bhead\s+of\s+(design|experience|creative|interactive|brand|digital|motion)\b|\bprincipal\s+designer\b|\bstaff\s+designer\b/i,
  },
];

function craftFocusOf(title) {
  for (const p of PATTERNS) if (p.re.test(title || "")) return p.focus;
  return "other";
}

const SORT_RANK = {
  exhibit: 0, "creative-tech": 1, producer: 2, ux: 3,
  leadership: 4, brand: 5, other: 6,
};

const cases = [
  // Real titles from Coroflot
  ["3D Exhibit Designer", "exhibit"],
  ["Spatial Designer — Pop-Up Retail Store", "exhibit"],
  ["Senior Exhibition Designer", "exhibit"],
  ["Industrial Design Director", "leadership"],
  ["Design Director, New York Magazine", "leadership"],
  ["Senior Graphic & Motion Designer", "brand"],
  ["Creative Design Manager", "leadership"],
  ["Web & Graphic Designer (Wix)", "brand"],
  ["Graphic Designer", "brand"],
  ["Creative Director / Lead Designer – Licensed Brands", "leadership"],

  // Real titles from Dribbble
  ["Senior Experiential Graphic Designer", "exhibit"], // experiential beats brand
  ["Technical Creative Director", "leadership"], // matches creative director — leadership wins
  ["Senior UX/UI Designer", "ux"],
  ["Senior Visual Designer", "brand"],
  ["Brand UI/UX Designer", "ux"], // ui/ux wins over brand
  ["Senior Digital Designer", "other"], // doesn't match any specific bucket
  ["Motion Designer", "brand"],
  ["Mid Graphic/Motion Designer", "brand"],
  ["Associate Creative Director", "leadership"],
  ["E-commerce UX / UI Designer", "ux"],

  // Real titles from Workday (Gensler etc.)
  ["Experience Design Manager", "exhibit"], // contains "experience" but ALSO "exhibit"-flavored thru "experience design" — actually we tag exhibit only on bare 'experiential', not 'experience'. Hmm.
  ["Brand + Environmental Graphic Designer - Mid Level", "exhibit"], // environmental wins
  ["Brand / Environmental Graphic Designer", "exhibit"],
  ["Design Manager - Workplace Interiors", "other"], // doesn't match any pattern
  ["Design Director", "leadership"],
  ["Studio Director – Workplace Interiors", "leadership"],
  ["Marketing Graphic Designer - Mid Level", "brand"],
  ["Project Manager (Design Manager) - Sports", "other"],
  ["Assistant Design Manager - Workplace Interiors", "other"],

  // Saved jobs / synthesised
  ["Creative Producer", "producer"],
  ["Senior Experience Producer", "producer"],
  ["Interactive Producer", "producer"],
  ["Associate Creative Producer, Brand Creative", "producer"],
  ["Creative Director - Full Time", "leadership"],

  // Edge cases
  ["Random non-design title", "other"],
  ["", "other"],
  ["Exhibit Developer", "exhibit"], // "exhibit" wins by regex order, even though "exhibit developer" is creative-tech-flavored
  ["Interactive Developer", "creative-tech"],
  ["Creative Developer", "creative-tech"],
  ["Front-End Developer", "other"], // intentionally not matched
];

let pass = 0, fail = 0;
const fails = [];
for (const [title, expected] of cases) {
  const got = craftFocusOf(title);
  if (got === expected) pass++;
  else { fail++; fails.push(`  ✗ "${title}"  expected=${expected} got=${got}`); }
}

console.log(`\n=== CRAFT FOCUS TEST ===`);
console.log(`PASS ${pass}/${cases.length}`);
if (fails.length) {
  console.log("\nFailures:");
  console.log(fails.join("\n"));
}

console.log("\n=== SORT BEHAVIOR ===");
const sample = [
  "Marketing Graphic Designer - Mid Level",
  "Senior UX/UI Designer",
  "3D Exhibit Designer",
  "Design Director",
  "Creative Producer",
  "Spatial Designer — Pop-Up Retail Store",
  "Senior Visual Designer",
  "Interactive Developer",
];
sample.sort((a, b) => SORT_RANK[craftFocusOf(a)] - SORT_RANK[craftFocusOf(b)]);
for (const t of sample) console.log(`  [${craftFocusOf(t).padEnd(14)}] ${t}`);
