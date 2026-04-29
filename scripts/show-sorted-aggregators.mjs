// Read the cached aggregator response and show how the new craft-focus sort
// would order each card's jobs.

import fs from "fs";

const PATTERNS = [
  { focus: "exhibit", re: /\b(exhibition|exhibit|experiential|environmental|spatial|immersive)\b/i },
  { focus: "creative-tech", re: /\b(creative\s+(?:technologist|developer|coder)|interactive\s+(?:developer|engineer)|exhibit\s+developer|technical\s+artist|prototyper|web\s*gl|touch\s*designer)\b/i },
  { focus: "producer", re: /\b(creative|experience|interactive|digital|content)\s+producer\b/i },
  { focus: "ux", re: /\b(ux\/ui|ui\/ux|ux|ui|interaction|product|experience)\s+(designer|engineer|director|lead|manager|architect)/i },
  { focus: "brand", re: /\b(graphic|visual|motion|brand|communications?|multimedia)\s+(designer|director|lead|manager)/i },
  { focus: "leadership", re: /\b((?:associate|group)\s+)?(creative|design|art|studio)\s+(director|manager)\b|\bhead\s+of\s+(design|experience|creative|interactive|brand|digital|motion)\b|\bprincipal\s+designer\b|\bstaff\s+designer\b/i },
];
const RANK = { exhibit: 0, "creative-tech": 1, producer: 2, ux: 3, leadership: 4, brand: 5, other: 6 };
function focusOf(t) { for (const p of PATTERNS) if (p.re.test(t || "")) return p.focus; return "other"; }

const d = JSON.parse(fs.readFileSync("/tmp/job-sites2.json", "utf8"));
const sites = d.sites || d.jobSites || [];
for (const site of sites) {
  console.log(`\n=== ${site.name} — sorted ===`);
  const sorted = [...site.jobs].sort(
    (a, b) => RANK[focusOf(a.title)] - RANK[focusOf(b.title)]
  );
  for (const j of sorted) {
    const f = focusOf(j.title);
    const tag = (f === "exhibit" || f === "creative-tech") ? "★" : " ";
    console.log(`  ${tag} [${f.padEnd(14)}] ${j.title.slice(0, 60).padEnd(60)} @ ${j.institution}`);
  }
}
