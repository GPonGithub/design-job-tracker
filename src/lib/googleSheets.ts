import { google, sheets_v4 } from "googleapis";
import fs from "node:fs";
import path from "node:path";

// Design Job Tracker sheet owned by grahamsplumb@gmail.com.
// Title: "Museum and Media Design Companies in USA".
// Sister project to faculty-job-tracker; reuses the same service account.
// Restructured 2026-04-27 to add an Active column at B and additional tabs.
export const SHEET_ID = "17gfFdkPaixNLpim-URjO7eEvOy94mrMj6YusxKfiwr8";
export const SOURCE_TAB = "Museum and Media Companies";
export const SAVED_TAB = "Saved Job Opportunities";
export const JOB_SITES_TAB = "Job Sites";
// New tab for the LinkedIn Connections feature. Auto-created on first
// upload via ensureSheetExists() — no manual setup needed.
export const LINKEDIN_TAB = "LinkedIn Connections";
// Tab where we record each job posting URL the first time we see it,
// so subsequent scrapes can flag genuinely-new postings. Auto-created
// on first append via ensureSheetExists().
export const JOB_HISTORY_TAB = "Job History";

// Credentials load order:
//   1. GOOGLE_SERVICE_ACCOUNT_JSON env var (used on Vercel / any host)
//   2. Local service-account.json file (convenient for dev only)
function loadCredentials(): { client_email: string; private_key: string } {
  const envJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (envJson && envJson.trim()) {
    const parsed = JSON.parse(envJson);
    return {
      client_email: parsed.client_email,
      private_key: parsed.private_key,
    };
  }

  const filePath = path.join(process.cwd(), "service-account.json");
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return {
      client_email: parsed.client_email,
      private_key: parsed.private_key,
    };
  }

  throw new Error(
    "No Google credentials found. Set GOOGLE_SERVICE_ACCOUNT_JSON env var " +
      "or place service-account.json in the project root."
  );
}

let cached: sheets_v4.Sheets | null = null;

function getSheets(): sheets_v4.Sheets {
  if (cached) return cached;
  const { client_email, private_key } = loadCredentials();
  const auth = new google.auth.JWT({
    email: client_email,
    key: private_key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  cached = google.sheets({ version: "v4", auth });
  return cached;
}

export async function readRange(range: string): Promise<string[][]> {
  const sheets = getSheets();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range,
  });
  return (res.data.values ?? []) as string[][];
}

// Append a single row to a tab. Reads the existing rows in column A to
// compute the next-empty-row index, then UPDATES that row explicitly with
// the values starting at column A.
//
// Why not use sheets.spreadsheets.values.append() with INSERT_ROWS?
// That API has a quirk where, once you append a row that has data in the
// last column of the range (e.g. column J for "A:J"), subsequent appends
// can choose to start writing at column J of the next row instead of A —
// the API's "smart" table-detection misinterprets the last-column-data as
// the table's leftmost data point. Hit this hard with a 9-column-shift
// bug 2026-04-29; switching to explicit-row update killed it dead.
//
// The `range` parameter still accepts "TabName!A:J" for backwards
// compatibility; only the tab name + leftmost column are used.
export async function appendRow(
  range: string,
  values: string[]
): Promise<void> {
  const sheets = getSheets();
  // Parse the tab name out of "TabName!A:J" — strip surrounding quotes.
  const m = range.match(/^['"]?(.+?)['"]?!([A-Z]+)/);
  if (!m) {
    throw new Error(`appendRow: range "${range}" must be of form "TabName!A:..."`);
  }
  const tab = m[1];
  const startCol = m[2];

  // Find the next empty row by reading column A.
  const existing = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `'${tab}'!A:A`,
  });
  const usedRows = (existing.data.values ?? []).length;
  const nextRow = usedRows + 1;

  // Write the values starting at the leftmost column of the original
  // range, on the next row. This bypasses smart-table detection.
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `'${tab}'!${startCol}${nextRow}`,
    valueInputOption: "USER_ENTERED",
    requestBody: { values: [values] },
  });
}

// Idempotent: adds a new tab to the spreadsheet if it doesn't already
// exist, otherwise no-ops. Used so the LinkedIn Connections tab gets
// created automatically on first upload.
export async function ensureSheetExists(title: string): Promise<void> {
  const sheets = getSheets();
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  const existing = (meta.data.sheets ?? []).some(
    (s) => s.properties?.title === title
  );
  if (existing) return;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      requests: [
        {
          addSheet: {
            properties: {
              title,
              gridProperties: { rowCount: 2000, columnCount: 12 },
            },
          },
        },
      ],
    },
  });
}

// Wholesale-replace a tab's contents. Wipes the entire tab first, then
// writes `values` starting at A1. Used by the LinkedIn upload flow —
// each fresh CSV replaces the previous snapshot.
export async function replaceSheetContents(
  tab: string,
  values: string[][]
): Promise<void> {
  const sheets = getSheets();
  await sheets.spreadsheets.values.clear({
    spreadsheetId: SHEET_ID,
    range: tab,
  });
  if (values.length === 0) return;
  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `${tab}!A1`,
    valueInputOption: "RAW",
    requestBody: { values },
  });
}

// Append a batch of rows in a single API call. Used by the Job History
// flow — each scrape only needs to write the URLs we haven't seen
// before, never the whole history.
export async function appendRows(
  range: string,
  values: string[][]
): Promise<void> {
  if (values.length === 0) return;
  const sheets = getSheets();
  await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range,
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: { values },
  });
}
