import { chromium } from "playwright";
import fs from "fs";

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const ctx = await browser.newContext({
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  viewport: { width: 1280, height: 900 },
});
const page = await ctx.newPage();
await page.goto("https://designcareers.aiga.org/jobs", {
  waitUntil: "domcontentloaded",
  timeout: 30000,
});
await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
const html = await page.content();
fs.writeFileSync("/tmp/aiga-rendered.html", html);

// Find one job-listing block in the rendered HTML.
const idx = html.indexOf("job-title");
if (idx > 0) {
  // Walk back to find the wrapping container's start tag.
  const before = html.slice(Math.max(0, idx - 1500), idx);
  // Find the closest wrapping <article>, <li>, or <div> tag
  const wrapMatch = before.match(/<(article|li|div)[^>]*class="[^"]*"[^>]*>(?![\s\S]*<(?:article|li))/);
  console.log("Wrapping element near first job-title:", wrapMatch ? wrapMatch[0] : "(none found)");
}
// Just dump the area around the first job-title for visual inspection
if (idx > 0) {
  const start = Math.max(0, idx - 600);
  const end = Math.min(html.length, idx + 2200);
  console.log("\n--- 2800 chars around first job-title ---");
  console.log(html.slice(start, end));
}

await browser.close();
