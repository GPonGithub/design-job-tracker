import { NextRequest, NextResponse } from "next/server";
import * as cheerio from "cheerio";
import Anthropic from "@anthropic-ai/sdk";

// POST /api/extract-job
// Body: { url: string }
// Fetches the URL, extracts page metadata, asks Haiku to pull the job
// fields out (title / company / location / work mode / sector), returns
// a pre-filled draft for the manual-save modal.
//
// Always returns HTTP 200 with the best-effort draft object — even if
// the fetch failed (Cloudflare, 404, timeout) — so the client can fall
// back to fully-manual entry. The draft includes a `warning` string in
// that case so the user knows why fields are empty.

export const dynamic = "force-dynamic";
export const maxDuration = 30;

type ExtractRequest = { url: string };

export type ExtractResponse = {
  url: string;
  title: string;
  company: string;
  location: string;
  workMode: "remote" | "hybrid" | "onsite" | null;
  sector: string;
  warning?: string;
};

const SYSTEM_PROMPT = `You are extracting structured metadata from a job-posting web page for a designer's job-tracking app.

Given the URL, <title>, og:* meta tags, and visible body text, return a JSON object with these exact keys:

{
  "title": "<the specific job title — what role is this posting for>",
  "company": "<the employing company name, not the careers-platform vendor>",
  "location": "<city, state or city, country; empty string if not stated>",
  "work_mode": "remote" | "hybrid" | "onsite" | null,
  "sector": "Top-Tier Museum & Exhibit Design Firms" | "Experiential & Brand Environment Studios" | "Creative Technology & Innovation Studios" | ""
}

Rules:
- "title": Be concrete. "Senior Exhibit Designer" not "Designer position". If the page is NOT a specific job posting (it's a careers landing page, a generic apply form, a blog post, or an error), return "".
- "company": If the page is on Greenhouse / Lever / Workday / SmartRecruiters etc., the COMPANY is the client (e.g. "Active Theory"), not the platform.
- "work_mode": Only set when the posting explicitly says so ("Remote", "Hybrid", "On-site", "WFH", "(NYC) — In Office"). Don't guess from city alone.
- "sector": Best guess from the three options based on what the company does. Use empty string if unclear or the company doesn't fit any of the three (e.g. a tech company, a museum in-house team, etc.).

Return ONLY the JSON object. No prose, no code fences.`;

export async function POST(req: NextRequest): Promise<NextResponse> {
  let url: string;
  try {
    const body = (await req.json()) as ExtractRequest;
    url = (body?.url ?? "").trim();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!url || !/^https?:\/\//i.test(url)) {
    return NextResponse.json(
      { error: "Provide a valid http(s) URL" },
      { status: 400 }
    );
  }

  const draft: ExtractResponse = {
    url,
    title: "",
    company: "",
    location: "",
    workMode: null,
    sector: "",
  };

  // 1. Fetch the page
  let html = "";
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: AbortSignal.timeout(15000),
      redirect: "follow",
    });
    if (!res.ok) {
      draft.warning = `Page returned HTTP ${res.status} — fill the fields manually.`;
      return NextResponse.json(draft);
    }
    html = await res.text();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    draft.warning = `Couldn't fetch the page (${msg.slice(0, 80)}). Fill the fields manually.`;
    return NextResponse.json(draft);
  }

  // 2. Extract page metadata via cheerio
  const $ = cheerio.load(html);
  const pageTitle = ($("title").first().text() || "").trim();
  const ogTitle = ($('meta[property="og:title"]').attr("content") || "").trim();
  const ogSiteName = (
    $('meta[property="og:site_name"]').attr("content") || ""
  ).trim();
  const ogDescription = (
    $('meta[property="og:description"]').attr("content") || ""
  ).trim();

  // Strip noise, keep visible text. Cap to 4000 chars (~1000 tokens).
  $("script, style, noscript, nav, footer").remove();
  const bodyText = $("body").text().replace(/\s+/g, " ").trim().slice(0, 4000);

  // 3. If no Anthropic key, fall back to meta-tag parsing
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    draft.title = (ogTitle || pageTitle).slice(0, 200);
    draft.company = ogSiteName.slice(0, 100);
    draft.warning = "ANTHROPIC_API_KEY not set — used og:* meta tags only.";
    return NextResponse.json(draft);
  }

  // 4. Ask Haiku to extract structured metadata
  try {
    const client = new Anthropic({ apiKey });
    const userMsg = [
      `URL: ${url}`,
      `Page <title>: ${pageTitle}`,
      `og:title: ${ogTitle}`,
      `og:site_name: ${ogSiteName}`,
      `og:description: ${ogDescription}`,
      ``,
      `Visible body text (first 4000 chars):`,
      bodyText,
    ].join("\n");

    const resp = await client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 400,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: userMsg }],
    });

    const respText = resp.content
      .filter(
        (b): b is Extract<typeof b, { type: "text" }> => b.type === "text"
      )
      .map((b) => b.text)
      .join("");

    // Find a JSON object in the response. Strip code fences if present.
    let body = respText.trim();
    if (body.startsWith("```")) {
      body = body
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```\s*$/, "");
    }
    const first = body.indexOf("{");
    const last = body.lastIndexOf("}");
    if (first < 0 || last <= first) {
      throw new Error("LLM did not return JSON");
    }
    const parsed = JSON.parse(body.slice(first, last + 1));

    draft.title = (parsed.title || "").toString().slice(0, 200).trim();
    draft.company = (parsed.company || ogSiteName)
      .toString()
      .slice(0, 100)
      .trim();
    draft.location = (parsed.location || "").toString().slice(0, 100).trim();
    const wm = (parsed.work_mode || "").toString().toLowerCase().trim();
    draft.workMode =
      wm === "remote" || wm === "hybrid" || wm === "onsite" ? wm : null;
    draft.sector = (parsed.sector || "").toString().slice(0, 80).trim();
  } catch (e) {
    // Fall back to meta tags if the LLM blew up
    const msg = e instanceof Error ? e.message : String(e);
    console.warn("[extract-job] LLM extraction failed:", msg);
    draft.title = (ogTitle || pageTitle).slice(0, 200);
    draft.company = ogSiteName.slice(0, 100);
    draft.warning = `LLM extraction failed (${msg.slice(0, 60)}) — used meta tags.`;
  }

  return NextResponse.json(draft);
}
