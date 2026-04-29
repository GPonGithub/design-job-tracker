// Server-side rendering helper for aggregators that need full JS execution.
// Used by adapters whose target sites are JS-rendered SPAs (AIGA Design
// Jobs, Creative Hotlist, Authentic Jobs, Idealist) where the static HTML
// returned by `fetch` contains zero job data.
//
// **Local-only**: this module launches a real Chromium and won't run on
// Vercel serverless functions. Production deployment options:
//   - Run the app on Railway / Fly.io / Render (long-lived process,
//     Playwright works as-is).
//   - Keep app on Vercel and extract the Playwright work to a separate
//     scraper microservice that the main app POSTs URLs to.
//   - Replace this module with a Browserless.io / Browserbase API client
//     (paid hosted Chromium-as-a-service).
// All three keep the call sites (`renderPage(url, opts)`) unchanged.
//
// **One-browser pool**: the launch cost is ~1.5s; we keep a single
// Browser instance alive across requests. New `BrowserContext` per call
// for cookie isolation. Pages auto-close.

import type { Browser, BrowserContext } from "playwright";

let browserPromise: Promise<Browser> | null = null;
let warned = false;

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    // Lazy import — Playwright is heavy and we don't want to pay the
    // cold-start penalty for routes that don't use it.
    const { chromium } = await import("playwright");
    browserPromise = chromium
      .launch({
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          // Hide the obvious "I'm a bot" tells. Doesn't beat real Cloudflare,
          // but defeats most basic SPA platforms.
          "--disable-blink-features=AutomationControlled",
          "--disable-features=IsolateOrigins,site-per-process",
        ],
      })
      .catch((e) => {
        // Reset so a future call retries the launch.
        browserPromise = null;
        throw e;
      });
  }
  return browserPromise;
}

export type RenderOptions = {
  // Wait until this CSS selector is present in the DOM before grabbing
  // HTML. Use this when the site lazily-loads the job list — without it
  // we'd get the empty initial HTML.
  waitForSelector?: string;
  // Or wait a fixed time (ms) after navigation. Less reliable than
  // selector wait but useful when no good selector exists.
  waitForMs?: number;
  // Total budget for the navigation + wait combined. Default 30s.
  timeoutMs?: number;
  // Extra HTTP headers (e.g. Accept-Language). Browser sets sensible
  // defaults; only override when needed.
  extraHTTPHeaders?: Record<string, string>;
  // Override the user agent. Defaults to a realistic Chrome on macOS.
  userAgent?: string;
};

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// Render a URL in headless Chromium and return the post-render HTML.
//
// Throws if Playwright fails to launch (missing system deps, port
// conflicts) — callers should catch and fall back gracefully.
export async function renderPage(
  url: string,
  opts: RenderOptions = {}
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  let browser: Browser;
  try {
    browser = await getBrowser();
  } catch (e) {
    if (!warned) {
      warned = true;
      console.warn(
        "[playwright] failed to launch browser:",
        e instanceof Error ? e.message : String(e)
      );
      console.warn(
        "[playwright] adapters that depend on renderPage() will return 0 jobs"
      );
    }
    throw e;
  }

  const context: BrowserContext = await browser.newContext({
    userAgent: opts.userAgent ?? DEFAULT_USER_AGENT,
    viewport: { width: 1280, height: 900 },
    locale: "en-US",
    extraHTTPHeaders: opts.extraHTTPHeaders,
  });
  const page = await context.newPage();
  try {
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: timeoutMs,
    });

    if (opts.waitForSelector) {
      await page.waitForSelector(opts.waitForSelector, {
        timeout: Math.min(timeoutMs, 15_000),
      });
    } else if (opts.waitForMs) {
      await page.waitForTimeout(opts.waitForMs);
    } else {
      // No specific signal — give the page a beat to hydrate.
      await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    }

    return await page.content();
  } finally {
    await context.close().catch(() => {});
  }
}

// Hook for tests / graceful shutdown. Closes the singleton browser if
// it's been launched.
export async function closeBrowser(): Promise<void> {
  if (!browserPromise) return;
  try {
    const b = await browserPromise;
    await b.close();
  } catch {
    /* ignore */
  } finally {
    browserPromise = null;
  }
}
