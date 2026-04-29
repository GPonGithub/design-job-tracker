import { NextRequest, NextResponse } from "next/server";
import {
  ensureSheetExists,
  readRange,
  replaceSheetContents,
  LINKEDIN_TAB,
} from "@/lib/googleSheets";
import type { LinkedInConnection } from "@/lib/connections";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Header row written into the LinkedIn Connections tab. Columns mirror
// LinkedIn's CSV plus an "Uploaded At" timestamp on the LAST column so
// we can show "snapshot is X days old" in the header without reading
// every row.
const SHEET_HEADER = [
  "First Name",
  "Last Name",
  "URL",
  "Email Address",
  "Company",
  "Position",
  "Connected On",
  "Uploaded At",
];

// Minimal RFC-4180-ish CSV parser. LinkedIn's exports use straight
// quoting with "" as escaped quote; no fancy multiline cells past the
// preamble. Returns rows as string[][]. Skips empty trailing lines.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\n" || c === "\r") {
      row.push(field);
      // Only push the row if it has content.
      if (row.some((x) => x.length > 0)) rows.push(row);
      row = [];
      field = "";
      // Swallow paired \r\n.
      if (c === "\r" && text[i + 1] === "\n") i++;
      i++;
      continue;
    }
    field += c;
    i++;
  }
  // Last field / row.
  row.push(field);
  if (row.some((x) => x.length > 0)) rows.push(row);
  return rows;
}

// LinkedIn prefixes the actual CSV with a 2–3 line "Notes:" preamble
// explaining the email column. The real header row starts at "First Name".
// Find that header and return [header, ...dataRows].
function stripPreamble(rows: string[][]): {
  header: string[];
  data: string[][];
} | null {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (
      r[0]?.trim().toLowerCase() === "first name" &&
      r[1]?.trim().toLowerCase() === "last name"
    ) {
      return { header: r, data: rows.slice(i + 1) };
    }
  }
  return null;
}

function rowToConnection(
  header: string[],
  row: string[]
): LinkedInConnection | null {
  const idx: Record<string, number> = {};
  for (let i = 0; i < header.length; i++) {
    idx[header[i].trim().toLowerCase()] = i;
  }
  const get = (name: string) =>
    (row[idx[name.toLowerCase()]] ?? "").trim();
  const conn: LinkedInConnection = {
    firstName: get("First Name"),
    lastName: get("Last Name"),
    url: get("URL"),
    email: get("Email Address"),
    company: get("Company"),
    position: get("Position"),
    connectedOn: get("Connected On"),
  };
  // A row needs at least a name and either a URL or company to be
  // useful. Skip malformed rows silently.
  if (!conn.firstName && !conn.lastName) return null;
  if (!conn.url && !conn.company) return null;
  return conn;
}

// POST /api/connections — accepts either:
//   1. multipart/form-data with a `file` field (the CSV), OR
//   2. text/csv body containing the raw CSV
//
// Replaces the entire LinkedIn Connections tab with the new snapshot.
export async function POST(req: NextRequest) {
  let csvText: string;
  try {
    const ct = req.headers.get("content-type") || "";
    if (ct.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof Blob)) {
        return NextResponse.json(
          { error: "No file field in multipart upload." },
          { status: 400 }
        );
      }
      csvText = await file.text();
    } else {
      csvText = await req.text();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json(
      { error: "Failed to read upload.", detail: msg },
      { status: 400 }
    );
  }

  if (!csvText.trim()) {
    return NextResponse.json(
      { error: "Uploaded file was empty." },
      { status: 400 }
    );
  }

  // Parse + normalize.
  const rawRows = parseCsv(csvText);
  const stripped = stripPreamble(rawRows);
  if (!stripped) {
    return NextResponse.json(
      {
        error:
          "Could not find LinkedIn header row. Expected columns starting with 'First Name,Last Name,URL,...'.",
      },
      { status: 400 }
    );
  }

  const connections: LinkedInConnection[] = [];
  for (const r of stripped.data) {
    const c = rowToConnection(stripped.header, r);
    if (c) connections.push(c);
  }

  // Write to the sheet. Replaces the previous snapshot wholesale.
  const uploadedAt = new Date().toISOString();
  const sheetRows: string[][] = [SHEET_HEADER];
  for (const c of connections) {
    sheetRows.push([
      c.firstName,
      c.lastName,
      c.url,
      c.email,
      c.company,
      c.position,
      c.connectedOn,
      uploadedAt,
    ]);
  }

  try {
    await ensureSheetExists(LINKEDIN_TAB);
    await replaceSheetContents(LINKEDIN_TAB, sheetRows);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    console.error("[/api/connections] sheet write failed:", err);
    return NextResponse.json(
      { error: "Failed to write to sheet.", detail: msg },
      { status: 500 }
    );
  }

  return NextResponse.json({
    saved: connections.length,
    skipped: stripped.data.length - connections.length,
    uploadedAt,
  });
}

// GET /api/connections — returns all connections + last upload timestamp.
// Used by the header to display the freshness state and (optionally) by
// a debug viewer. The /api/schools route does its OWN fetch internally
// to compute per-school matches.
export async function GET() {
  try {
    await ensureSheetExists(LINKEDIN_TAB);
    const rows = await readRange(`${LINKEDIN_TAB}!A1:H10000`);
    if (rows.length === 0) {
      return NextResponse.json({ connections: [], uploadedAt: null });
    }
    const header = rows[0];
    // Build column index, falling back to fixed positions if header is
    // missing (e.g. if user manually wiped it).
    const headerIdx: Record<string, number> = {};
    for (let i = 0; i < header.length; i++) {
      headerIdx[(header[i] || "").trim().toLowerCase()] = i;
    }
    const get = (row: string[], name: string, fallbackCol: number) => {
      const i = headerIdx[name.toLowerCase()];
      return ((i !== undefined ? row[i] : row[fallbackCol]) ?? "").trim();
    };

    const connections: LinkedInConnection[] = [];
    let uploadedAt: string | null = null;
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const c: LinkedInConnection = {
        firstName: get(row, "First Name", 0),
        lastName: get(row, "Last Name", 1),
        url: get(row, "URL", 2),
        email: get(row, "Email Address", 3),
        company: get(row, "Company", 4),
        position: get(row, "Position", 5),
        connectedOn: get(row, "Connected On", 6),
      };
      const ua = get(row, "Uploaded At", 7);
      if (ua && (!uploadedAt || ua > uploadedAt)) uploadedAt = ua;
      if (c.firstName || c.lastName || c.url || c.company) {
        connections.push(c);
      }
    }
    return NextResponse.json({ connections, uploadedAt });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    console.error("[/api/connections] read failed:", err);
    return NextResponse.json(
      { error: "Failed to read connections.", detail: msg },
      { status: 500 }
    );
  }
}
