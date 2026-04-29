// Smoke test: render AIGA Design Jobs in headless Chromium and see
// whether the job list shows up after JS execution.

import { chromium } from "playwright";

const URL = "https://designcareers.aiga.org/jobs";

const browser = await chromium.launch({
  headless: true,
  args: [
    "--no-sandbox",
    "--disable-blink-features=AutomationControlled",
  ],
});
const context = await browser.newContext({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();

console.log(`Loading ${URL}...`);
const t0 = Date.now();
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
const html = await page.content();
const t1 = Date.now();

console.log(`Rendered in ${t1 - t0}ms — ${html.length} chars of HTML`);

// Look for job-related signals in the rendered HTML.
const jobTitlePatterns = html.match(/class="[^"]*job-title[^"]*"/gi) || [];
const jobLinks = [
  ...new Set(html.match(/href="[^"]*\/job\/[^"]+"/g) || []),
];
const titles = [...html.matchAll(/<h\d[^>]*class="[^"]*job-title[^"]*"[^>]*>([^<]+)</gi)].map(
  (m) => m[1].trim()
);

console.log(`\nClass="job-title" matches: ${jobTitlePatterns.length}`);
console.log(`Unique /job/ links: ${jobLinks.length}`);
console.log(`\nFirst 5 job-title elements:`);
console.log(titles.slice(0, 5).map((t) => `  - ${t}`).join("\n"));
console.log(`\nFirst 5 job links:`);
console.log(
  jobLinks
    .slice(0, 5)
    .map((l) => `  - ${l.replace(/^href="|"$/g, "")}`)
    .join("\n")
);

await browser.close();
