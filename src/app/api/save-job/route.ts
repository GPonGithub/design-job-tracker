import { NextRequest, NextResponse } from "next/server";
import { appendRow, readRange, SAVED_TAB } from "@/lib/googleSheets";

export const dynamic = "force-dynamic";

// Column order for the "Saved Teaching Jobs" tab:
//   A: Date saved (ISO timestamp)
//   B: Institution
//   C: Short code / abbreviation
//   D: Job title
//   E: Category
//   F: URL
//   G: Location
//   H: Region
//   I: Date posted
//   J: Work mode (Remote / Hybrid / On-site / blank when unknown)
type SaveJobPayload = {
  title?: string;
  institution: string;
  shortCode?: string;
  location?: string;
  region?: string;
  url: string;
  datePosted?: string | null;
  category?: string | null;
  workMode?: "remote" | "hybrid" | "onsite" | null;
};

function workModeLabel(m: string | null | undefined): string {
  if (m === "remote") return "Remote";
  if (m === "hybrid") return "Hybrid";
  if (m === "onsite") return "On-site";
  return "";
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as SaveJobPayload;

    if (!body.institution || !body.url) {
      return NextResponse.json(
        { error: "Missing required fields: institution, url." },
        { status: 400 }
      );
    }

    const title = (body.title ?? "").trim();
    const institution = body.institution.trim();
    const url = body.url.trim();

    // Duplicate check: (institution + title + url), case-insensitive
    let existing: string[][] = [];
    try {
      existing = await readRange(`${SAVED_TAB}!A2:Z`);
    } catch (readErr) {
      // Tab may not exist yet. Surface a clear error.
      console.error("Could not read saved tab:", readErr);
      return NextResponse.json(
        {
          error:
            "Saved tab not readable. Make sure a tab named '" +
            SAVED_TAB +
            "' exists in the sheet.",
        },
        { status: 500 }
      );
    }

    const isDup = existing.some((row) => {
      const rInst = (row[1] ?? "").trim();
      const rTitle = (row[3] ?? "").trim();
      const rUrl = (row[5] ?? "").trim();
      return (
        rInst.toLowerCase() === institution.toLowerCase() &&
        rTitle.toLowerCase() === title.toLowerCase() &&
        rUrl.toLowerCase() === url.toLowerCase()
      );
    });

    if (isDup) {
      return NextResponse.json({ status: "duplicate" });
    }

    const now = new Date().toISOString();
    const rowValues = [
      now,
      institution,
      (body.shortCode ?? "").trim(),
      title,
      (body.category ?? "").trim(),
      url,
      (body.location ?? "").trim(),
      (body.region ?? "").trim(),
      (body.datePosted ?? "").toString().trim(),
      workModeLabel(body.workMode),
    ];

    await appendRow(`${SAVED_TAB}!A:J`, rowValues);

    return NextResponse.json({ status: "saved" });
  } catch (err) {
    console.error("POST /api/save-job failed:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: "Failed to save job.", detail: message },
      { status: 500 }
    );
  }
}
