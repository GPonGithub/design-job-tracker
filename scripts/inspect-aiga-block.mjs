import fs from "fs";

const html = fs.readFileSync("/tmp/aiga-rendered.html", "utf8");

// Find ALL /job/ links (relative or absolute) and pick one that is in the listing
const matches = [...html.matchAll(/href="([^"]*\/job\/[^"]+)"/g)];
console.log("All /job/ link matches:", matches.length);
console.log("First 5:");
for (const m of matches.slice(0, 5)) console.log("  - " + m[1]);

if (matches.length === 0) process.exit(1);

// Pick the first /job/ link that has surrounding HTML content (not raw nav)
for (const m of matches) {
  const idx = html.indexOf(m[0]);
  const start = Math.max(0, idx - 800);
  const end = Math.min(html.length, idx + 2500);
  const block = html.slice(start, end);
  // Skip if surrounded by JS code
  if (/function\s+\w+\(|class="[^"]*menu|nav-link/i.test(block.slice(0, 200))) continue;
  console.log("\n--- block around " + m[1] + " ---");
  console.log(block);
  break;
}
