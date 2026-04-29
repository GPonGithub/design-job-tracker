const { google } = require("googleapis");
const fs = require("node:fs");
const path = require("node:path");

const SHEET_ID = "1GK5mctRA52lVdrJ_6ioYQ157hLYAObXQsdgImWOY0nM";
const SOURCE_TAB = "College Hiring Pages";

const VALID = new Set([
  "Bay Area",
  "West Coast",
  "Northeast",
  "Midwest",
  "South",
]);

// Heuristic state->region mapping for schools we can identify by name
const STATE_REGION = {
  // Bay Area
  "california-bay": "Bay Area",
  // West Coast (non-Bay)
  "california": "West Coast",
  "oregon": "West Coast",
  "washington": "West Coast",
  // Northeast
  "new york": "Northeast",
  "massachusetts": "Northeast",
  "connecticut": "Northeast",
  "rhode island": "Northeast",
  "new hampshire": "Northeast",
  "vermont": "Northeast",
  "maine": "Northeast",
  "new jersey": "Northeast",
  "pennsylvania": "Northeast",
  // Midwest
  "ohio": "Midwest",
  "michigan": "Midwest",
  "indiana": "Midwest",
  "illinois": "Midwest",
  "wisconsin": "Midwest",
  "minnesota": "Midwest",
  "iowa": "Midwest",
  "missouri": "Midwest",
  "kansas": "Midwest",
  "nebraska": "Midwest",
  "north dakota": "Midwest",
  "south dakota": "Midwest",
  // South
  "texas": "South",
  "florida": "South",
  "georgia": "South",
  "north carolina": "South",
  "south carolina": "South",
  "virginia": "South",
  "tennessee": "South",
  "kentucky": "South",
  "alabama": "South",
  "mississippi": "South",
  "louisiana": "South",
  "arkansas": "South",
  "oklahoma": "South",
  "maryland": "South",
  "washington dc": "South",
  "district of columbia": "South",
};

function loadCreds() {
  const p = path.join(__dirname, "..", "service-account.json");
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

async function main() {
  const creds = loadCreds();
  const auth = new google.auth.JWT({
    email: creds.client_email,
    key: creds.private_key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const sheets = google.sheets({ version: "v4", auth });

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${SOURCE_TAB}!A1:M300`,
  });
  const rows = res.data.values || [];
  if (!rows.length) {
    console.log("No rows returned.");
    return;
  }

  const header = rows[0];
  console.log("HEADER:", header);
  console.log("---");

  // Print col D (name) + col L (region) for every row where col C = "1"
  const active = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const c = (row[2] ?? "").toString().trim();
    if (c !== "1") continue;
    const name = (row[3] ?? "").toString().trim();
    const region = (row[11] ?? "").toString().trim(); // col L
    active.push({ rowIndex: i + 1, name, region });
  }

  console.log(`Active rows (C=1): ${active.length}`);
  console.log("");
  console.log("Row | Region | Name");
  console.log("----|--------|-----");
  for (const a of active) {
    const flag = a.region === "" ? "[MISSING]" : (VALID.has(a.region) ? "" : "[INVALID]");
    console.log(`${String(a.rowIndex).padStart(3)} | ${a.region.padEnd(12)} ${flag} | ${a.name}`);
  }

  // Summary
  const missing = active.filter((a) => a.region === "");
  const invalid = active.filter((a) => a.region !== "" && !VALID.has(a.region));
  console.log("");
  console.log(`Missing: ${missing.length}`);
  console.log(`Invalid: ${invalid.length}`);
  if (invalid.length) {
    console.log("Invalid values:", [...new Set(invalid.map((a) => a.region))]);
  }
}

main().catch((e) => {
  console.error("ERROR:", e.message);
  process.exit(1);
});
