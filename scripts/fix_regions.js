const { google } = require("googleapis");
const fs = require("node:fs");
const path = require("node:path");

const SHEET_ID = "1GK5mctRA52lVdrJ_6ioYQ157hLYAObXQsdgImWOY0nM";
const SOURCE_TAB = "College Hiring Pages";

// Row (1-indexed, matching the sheet) → correct region for column L
const FIXES = [
  { row: 28, name: "Cornish College of the Arts", region: "West Coast" },
  { row: 29, name: "College for Creative Studies (CCS)", region: "Midwest" },
  { row: 32, name: "Minneapolis College of Art and Design (MCAD)", region: "Midwest" },
  { row: 36, name: "Otis College of Art and Design", region: "West Coast" },
  { row: 38, name: "Kansas City Art Institute (KCAI)", region: "Midwest" },
  { row: 39, name: "Ringling College of Art and Design", region: "South" },
  { row: 40, name: "Moore College of Art & Design", region: "Northeast" },
  { row: 42, name: "Pacific Northwest College of Art (PNCA)", region: "West Coast" },
];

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

  // Safety: verify each target row's col D name contains a keyword from our expected name
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `${SOURCE_TAB}!A1:M300`,
  });
  const rows = res.data.values || [];

  console.log("Verifying rows before writing...");
  for (const f of FIXES) {
    const actual = (rows[f.row - 1]?.[3] ?? "").toString().trim();
    const keyword = f.name.split(" ")[0];
    const ok = actual.toLowerCase().includes(keyword.toLowerCase());
    console.log(`  row ${f.row}: "${actual}" ${ok ? "✓" : "✗ MISMATCH"}`);
    if (!ok) {
      console.error(`Aborting: row ${f.row} does not look like "${f.name}"`);
      process.exit(1);
    }
  }

  // Build batchUpdate
  const data = FIXES.map((f) => ({
    range: `${SOURCE_TAB}!L${f.row}`,
    values: [[f.region]],
  }));

  console.log("");
  console.log("Writing corrections...");
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      valueInputOption: "USER_ENTERED",
      data,
    },
  });

  console.log(`Updated ${FIXES.length} rows.`);
}

main().catch((e) => {
  console.error("ERROR:", e.message);
  process.exit(1);
});
