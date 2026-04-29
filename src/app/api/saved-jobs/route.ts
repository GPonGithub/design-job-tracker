import { NextResponse } from "next/server";
import { readRange, SAVED_TAB } from "@/lib/googleSheets";

export const revalidate = 0;
export const dynamic = "force-dynamic";

// Returns a minimal list of already-saved (institution, url) pairs so the
// frontend can pre-populate its "Saved" button state on load. Columns in the
// SAVED_TAB match /api/save-job:
//   A: Date saved    B: Institution    C: Short code    D: Job title
//   E: Category      F: URL            G: Location      H: Region   I: Date posted
export async function GET() {
  try {
    let rows: string[][] = [];
    try {
      rows = await readRange(`${SAVED_TAB}!A2:Z`);
    } catch {
      // Tab may not exist yet — return empty list rather than erroring.
      return NextResponse.json({ saved: [] });
    }

    const saved = rows
      .map((row) => ({
        institution: (row[1] ?? "").toString().trim(),
        title: (row[3] ?? "").toString().trim(),
        url: (row[5] ?? "").toString().trim(),
      }))
      .filter((r) => r.institution && r.url);

    return NextResponse.json({ saved });
  } catch (err) {
    console.error("GET /api/saved-jobs failed:", err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: "Failed to load saved jobs.", detail: message },
      { status: 500 }
    );
  }
}
