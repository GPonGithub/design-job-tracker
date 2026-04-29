// Sorts the "College Hiring Pages" tab by column C ascending (1 → 4),
// leaving row 1 (headers) in place.
const { google } = require("googleapis");
const fs = require("node:fs");
const path = require("node:path");

const SHEET_ID = "1GK5mctRA52lVdrJ_6ioYQ157hLYAObXQsdgImWOY0nM";
const SOURCE_TAB = "College Hiring Pages";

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

  // Find the internal sheetId (gid) for the tab.
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  const sheet = (meta.data.sheets || []).find(
    (s) => s.properties && s.properties.title === SOURCE_TAB
  );
  if (!sheet) throw new Error(`Tab "${SOURCE_TAB}" not found`);
  const sheetId = sheet.properties.sheetId;
  const rowCount = sheet.properties.gridProperties.rowCount || 1000;
  const colCount = sheet.properties.gridProperties.columnCount || 26;

  console.log(`Sorting "${SOURCE_TAB}" (sheetId=${sheetId}) rows 2..${rowCount} by column C ascending...`);

  // sortRange over rows 2..end, all columns, ascending on col C (dimensionIndex=2).
  // Numeric strings like "1", "2", "3", "4" sort correctly as ASCENDING on a
  // column whose values Sheets interprets as numbers. If the column contains
  // mixed text/numbers, Sheets still sorts them in a stable natural order.
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      requests: [
        {
          sortRange: {
            range: {
              sheetId,
              startRowIndex: 1, // row 2 (0-indexed; skips header)
              endRowIndex: rowCount,
              startColumnIndex: 0,
              endColumnIndex: colCount,
            },
            sortSpecs: [
              {
                dimensionIndex: 2, // column C — primary sort (1 → 4)
                sortOrder: "ASCENDING",
              },
              {
                dimensionIndex: 0, // column A — secondary sort
                // "Dedicated" < "Integrated" alphabetically, so ascending
                // puts Dedicated rows above Integrated within each C group.
                sortOrder: "ASCENDING",
              },
            ],
          },
        },
      ],
    },
  });

  console.log("Done.");
}

main().catch((e) => {
  console.error("ERROR:", e.message);
  process.exit(1);
});
