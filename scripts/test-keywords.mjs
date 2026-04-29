// Smoke test the new keyword filter. Pasting titles I'd expect to see at the
// real companies on the sheet — Local Projects, Bluecadet, Meow Wolf, etc.
// Run from project root: node scripts/test-keywords.mjs

// Note: keeping the regex logic inline here so we don't need tsx to import
// the .ts module. If keywords.ts changes, update this script to match —
// it's a smoke test, not a production import.

const RELEVANT_KEYWORDS = [
  "ux designer", "ui designer", "ux/ui designer", "ui/ux designer",
  "interaction designer", "ixd designer", "experience designer",
  "experiential designer", "exhibition designer", "exhibit designer",
  "environmental designer", "spatial designer", "media designer",
  "interactive designer", "digital designer", "multimedia designer",
  "visual designer", "motion designer", "graphic designer",
  "communications designer", "service designer", "content designer",
  "creative developer", "interactive developer", "exhibit developer",
  "interactive engineer", "technical artist", "prototyper",
  "front-end developer", "front end developer", "frontend developer",
  "immersive designer", "immersive media designer",
  "creative producer", "experience producer", "interactive producer",
  "digital producer", "content producer",
  "design director", "creative director", "art director",
  "associate creative director", "studio director",
  "head of design", "head of experience", "head of creative",
  "head of interactive", "head of brand", "head of digital", "head of motion",
  "design manager", "design lead", "principal designer", "staff designer",
  "group creative director",
  "director of design", "director of experience", "director of creative",
  "director of interactive",
];

const HARD_NEGATIVES = [
  "sales designer", "sales engineer", "business development",
  "account executive", "account manager", "marketing manager",
  "marketing designer", "people operations", "talent acquisition",
  "receptionist", "office manager", "bookkeeper", "operations manager",
  "fabricator", "shop technician", "production manager",
  "exhibit production manager", "welder", "metalworker", "carpenter",
  "solutions architect",
  "login", "sign in", "cookie", "privacy policy", "terms of use",
  "accessibility statement", "site map", "sitemap", "skip to content",
  "skip to main", "apply now", "submit an application", "disable cookies",
  "manage cookies", "cookie preferences", "how to disable",
];

const JOB_NOUN_RE =
  /\b(designer|developer|engineer|producer|director|lead|manager|principal|head|technologist|prototyper|artist|strategist|hiring|recruitment|opportunity|opening|position|role)\b/i;

function normalizeLower(t) {
  return (t || '').toString().toLowerCase().trim();
}

function isRelevant(text) {
  const t = normalizeLower(text);
  if (!t) return false;
  if (HARD_NEGATIVES.some((n) => t === n || t.includes(n))) return false;
  if (!RELEVANT_KEYWORDS.some((k) => t.includes(k))) return false;
  if (!JOB_NOUN_RE.test(t)) return false;
  return true;
}

// Test cases — title, expected, label
const cases = [
  // EXPECT PASS — core craft variants and seniority
  ["UX Designer", true, "core"],
  ["Senior UX Designer", true, "core"],
  ["Junior Interaction Designer", true, "core+junior"],
  ["UX/UI Designer", true, "core variant"],
  ["Senior Interaction Designer, II", true, "core+seniority"],
  ["Lead Experience Designer", true, "core"],
  ["Exhibition Designer", true, "core"],
  ["Senior Exhibit Designer", true, "core"],
  ["Environmental Designer", true, "core"],
  ["Spatial Designer", true, "core"],
  ["Motion Designer", true, "core"],
  ["Graphic Designer", true, "core (LLM disambiguates)"],
  ["Senior Visual Designer", true, "core"],
  ["Communications Designer", true, "core"],
  ["Service Designer", true, "core"],
  ["Content Designer", true, "core"],
  ["Multimedia Designer", true, "core"],

  // EXPECT PASS — creative tech
  ["Creative Developer", true, "creative tech"],
  ["Interactive Developer", true, "creative tech"],
  ["Exhibit Developer", true, "creative tech"],
  ["Interactive Engineer", true, "creative tech"],
  ["Senior Technical Artist", true, "creative tech"],
  ["Prototyper", true, "creative tech"],
  ["Front-End Developer", true, "creative tech"],
  ["Frontend Developer", true, "creative tech (no hyphen)"],

  // EXPECT PASS — immersive & producer
  ["Immersive Designer", true, "immersive"],
  ["Immersive Media Designer", true, "immersive"],
  ["Creative Producer", true, "producer"],
  ["Senior Experience Producer", true, "producer"],
  ["Interactive Producer", true, "producer"],
  ["Digital Producer", true, "producer"],

  // EXPECT PASS — leadership
  ["Design Director", true, "leadership"],
  ["Creative Director", true, "leadership"],
  ["Art Director", true, "leadership"],
  ["Head of Design", true, "leadership"],
  ["Head of Experience", true, "leadership"],
  ["Head of Creative", true, "leadership (expanded)"],
  ["Director of Design", true, "leadership (expanded)"],
  ["Principal Designer", true, "leadership"],
  ["Group Creative Director", true, "leadership"],
  ["Associate Creative Director", true, "leadership"],

  // EXPECT REJECT — explicit excludes
  ["Sales Designer", false, "EXCLUDE"],
  ["Senior Sales Designer", false, "EXCLUDE: substring match"],
  ["Sales Engineer", false, "EXCLUDE"],
  ["Business Development Director", false, "EXCLUDE"],
  ["Account Executive", false, "EXCLUDE"],
  ["Account Manager", false, "EXCLUDE"],
  ["Marketing Manager", false, "EXCLUDE"],
  ["Marketing Designer", false, "EXCLUDE: marketing-only graphic work"],
  ["People Operations Manager", false, "EXCLUDE"],
  ["Talent Acquisition Specialist", false, "EXCLUDE"],
  ["Receptionist", false, "EXCLUDE"],
  ["Office Manager", false, "EXCLUDE"],
  ["Bookkeeper", false, "EXCLUDE"],
  ["Operations Manager", false, "EXCLUDE"],
  ["Fabricator", false, "EXCLUDE"],
  ["Shop Technician", false, "EXCLUDE"],
  ["Welder", false, "EXCLUDE"],
  ["Metalworker", false, "EXCLUDE"],
  ["Carpenter", false, "EXCLUDE"],
  ["Solutions Architect", false, "EXCLUDE"],
  ["Production Manager", false, "EXCLUDE: fab-shop sense"],

  // EXPECT REJECT — web chrome (anchor-text noise)
  ["Login", false, "WEB CHROME"],
  ["Sign In", false, "WEB CHROME"],
  ["Privacy Policy", false, "WEB CHROME"],
  ["Apply Now", false, "WEB CHROME"],
  ["Cookie Preferences", false, "WEB CHROME"],

  // EXPECT REJECT — generic non-titles
  ["Department of Interaction Design", false, "department, no role"],
  ["Interaction Design Program", false, "program, no role"],

  // Edge: PM is NOT a hard negative; should pass via "creative producer"
  // composition only if the title actually says creative-producer-flavored
  ["Project Manager, Marketing", false, "PM not in keywords; rightly rejected"],
  ["Senior Project Manager, Interactive", false, "PM not in keywords; LLM rescue"],
  // Note: "Senior Project Manager, Interactive" is rejected by regex; the
  // LLM rescue pass should pick it up if it ever surfaces.

  // Edge: graphic designer at a marketing context — regex passes, LLM filters
  ["Graphic Designer, Print Marketing", true, "regex passes, LLM disambiguates"],
];

let pass = 0, fail = 0;
const fails = [];
for (const [title, expected, label] of cases) {
  const got = isRelevant(title);
  if (got === expected) pass++;
  else {
    fail++;
    fails.push(`  ✗ "${title}"  expected=${expected} got=${got}  [${label}]`);
  }
}

console.log(`\n=== KEYWORD FILTER TEST ===`);
console.log(`PASS ${pass}/${cases.length}`);
if (fails.length) {
  console.log(`\nFailures:`);
  console.log(fails.join('\n'));
  process.exit(1);
}
console.log(`OK — all assertions passed.`);
