# Media Job Tracker — Dev Log

Sister app to `faculty-job-tracker`. Forked from it on 2026-04-27. Targets exhibition design firms, experiential / brand-environment studios, and creative-tech / digital studios in the US (with EU/UK okay if they hire US-remote).

## Live state right now (resume here tomorrow)

- **App running locally**: http://localhost:3002
  - Started in background; PID written to `/tmp/design-tracker.pid`, logs at `/tmp/design-tracker.log`
  - Stop it with: `kill $(cat /tmp/design-tracker.pid)` (or just close any terminal running it; if the Mac's been restarted it's already dead)
  - Restart: see "Quick reference" at the bottom
- **Repo**: not yet on GitHub — `git init` not done yet. Local only.
- **Vercel**: not yet deployed.
- **Sheet**: [Museum and Media Design Companies in USA](https://docs.google.com/spreadsheets/d/17gfFdkPaixNLpim-URjO7eEvOy94mrMj6YusxKfiwr8/edit) (ID `17gfFdkPaixNLpim-URjO7eEvOy94mrMj6YusxKfiwr8`). Service account already has Editor access.
- **Last verified scrape result**: 17 active companies returned. 4 of them yield jobs (Gensler 27 via Workday, Gallagher 3, Solid Light 1, Meow Wolf 1 via Workday). Other 13 return 0 — their vanity careers pages aren't generic-parseable yet.

## Architecture (as of 2026-04-27)

Same shape as faculty-job-tracker, retargeted:

- **Next.js app** at `src/app/`. Single page `page.tsx` with two tabs (Company Websites, Job Listing Aggregators) and shared header.
- **Company-side scrape pipeline** at `src/lib/scraper/`. Reads "Museum and Media Companies" tab; for each active row, runs the dispatcher in `src/lib/scraper/index.ts` against the Jobs Listing Page URL, applies the new keyword regex, optionally runs the new LLM filter.
- **Aggregator pipeline** at `src/lib/scraper/aggregators/`. Reads "Job Sites" tab (currently empty — no aggregators wired yet). Faculty-era adapters (HEJ/HERC/etc.) still in the codebase but won't run because no URLs feed them.
- **LinkedIn matcher** at `src/lib/connections.ts`. Carried over verbatim. User uploads `Connections.csv`, app fuzzy-matches against company names, attaches `connections[]` per company.
- **LLM filter** at `src/lib/scraper/llmFilter.ts`. System prompt rewritten for design-firm context. Keyword regex at `src/lib/scraper/keywords.ts` rewritten with the user's approved list.

### Sheet column layout (don't change without updating `src/app/api/schools/route.ts`)

| Col | Header | Used for |
|---|---|---|
| A | Name | Company name (id field) |
| B | Active | Filter: row scraped only if = "1" |
| C | Sector | Group label / future pill filter |
| D | Jobs Listing Page | Single URL — scraper hits this |
| E | Location | Display only (no separate region column) |
| F | Open Job Posting | Specific known-active job — UI hint, not yet surfaced |
| G | Actions | CRM-style notes — UI-only |
| H | LinkedIn Contacts | Manual contact names — display alongside auto-matcher |
| I | Phone number | Display only |
| J | Notes | Display only |

### Sheet tabs

- `Museum and Media Companies` — main data, 22 rows, 17 currently scrape-able (Active=1 with URL).
- `Saved Job Opportunities` — equivalent of faculty's "Saved Teaching Jobs". Empty.
- `Job Sites` — for AIGA + Coroflot aggregator URLs once those adapters exist. Empty.
- `LinkedIn Connections` — populated when user uploads CSV.
- `Job History` — cadence/recency tracking; populated automatically.
- `_backup_2026-04-27` — pre-restructure snapshot. Delete once stable.

## Progress log

### 2026-04-27 (initial fork session)

**Scope decisions made up front**
- Fork-from-faculty (not from-scratch) so the architecture transfers wholesale.
- Firms/studios only — explicitly NOT museum in-house roles or media-co newsroom design jobs (those were proposed and rejected mid-conversation).
- US-only, EU/UK okay if they hire US-remote.
- Sibling folder + new GitHub repo (`GPonGithub/design-job-tracker`) + new Vercel project (`design-job-tracker.vercel.app`).
- Reuse existing service account — single GCP project, two sheets.
- Reuse same uploaded LinkedIn CSV — same matcher logic.

**Sheet build-out**
- User created the sheet ("Museum and Media Design Companies in USA") with their own column layout — Name, Sector, Jobs Listing Page, Location, Open Job Posting, Actions, LinkedIn Contacts, Phone, Notes. Three sectors: Top-Tier Museum & Exhibit Design Firms / Experiential & Brand Environment Studios / Creative Technology & Innovation Studios.
- Service account access verified.
- Restructured the sheet (`scripts/restructure-design-sheet.js` in faculty-job-tracker/scripts/): backed up to `_backup_2026-04-27`, inserted new column B "Active", backfilled missing sector tags on Cortina Productions / EDM Studios / Freeman Group, added "Sector" header to C1, created the three additional tabs (Job Sites, LinkedIn Connections, Job History).
- Subagent research found careers URLs for the 19 blank rows. Three rows marked Active=0: Evidence Design (no public careers page), EDM Studios (same), Fake Love (defunct since 2020). All others got working URLs — including ATS-direct links for Meow Wolf (Workday) and Active Theory (SmartRecruiters).

**Code fork**
- `rsync -a --exclude=node_modules --exclude=.git faculty-job-tracker/ design-job-tracker/`
- `package.json` name → `design-job-tracker`.
- `npm install` (442 packages).
- `src/lib/googleSheets.ts` retargeted: SHEET_ID, SOURCE_TAB ("Museum and Media Companies"), SAVED_TAB ("Saved Job Opportunities").
- `src/app/api/schools/route.ts` column-index mapping rewritten for new sheet shape (A=Name, B=Active filter, C=Sector, D=URL, E=Location). Filter is `name && url && priority === "1"`.

**Keyword + LLM rewrite**
- User approved a 60-title list across 5 buckets: design craft (22) + creative tech (9) + immersive (2) + creative producer (5) + leadership (22).
- Saved as `KEYWORDS.md` in project root — source of truth.
- `src/lib/scraper/keywords.ts` rewritten: RELEVANT_KEYWORDS list, HARD_NEGATIVES list (sales/HR/fab/web-chrome), JOB_NOUN_RE for design role-nouns. NOT a hard negative: project manager (LLM rescues creative-producer-flavored), graphic designer (LLM disambiguates marketing-vs-exhibition), architect (LLM disambiguates building-vs-experiential).
- `src/lib/scraper/llmFilter.ts` SYSTEM_PROMPT rewritten for design-firm context. Names the user's career background and the target firms by name. Spells out 5 relevance buckets and the disambiguation rules.
- Smoke test `scripts/test-keywords.mjs`: 72 assertions, all pass.

**UI polish**
- Browser tab title → "Media Job Tracker"
- Page header → "MEDIA JOB TRACKER"
- Tab 1 → "COMPANY WEBSITES"
- Tab 2 → "JOB LISTING AGGREGATORS"

**End-of-day live verification**
- `npm run dev` started on port 3002.
- `GET /api/schools` returns 17 companies, 32 total jobs across 4 of them.

## Punch list (priority order for tomorrow)

### A. Quick wins (under an hour each)

1. **Try the LLM filter at http://localhost:3002/?llm=1** to see how the new design prompt performs on Gensler's 27 raw jobs. Expected: drops to 0–3 actually-design-relevant ones. This is the cheapest way to validate the prompt before deeper work.
2. **Cortina Productions URL fix** — sheet row 10 has Active=1 but no URL in column D (only the F "Open Job Posting" URL). Either paste a careers URL into D, or update the route to fall back to F when D is blank. Currently Cortina is silently filtered out.
3. **Strip the 8 faculty parsers** (`risd.ts`, `newschool.ts`, `sva.ts`, `saic.ts`, `pratt.ts`, `itp.ts`, `ucRecruit.ts`, `pageup.ts`) and update `parserRegistry.ts`. They never fire on design URLs but they clutter the codebase.
4. **Strip the 6 faculty aggregators** (`higheredjobs.ts`, `herc.ts`, `academiccareers.ts`, `caa.ts`, `aicad.ts`, `chronicle.ts`) and update `aggregators/index.ts`. Same — never fire, just noise.

### B. Bigger work (multi-hour)

5. **Add per-firm parsers for the 0-job companies**. Highest impact: each parser unlocks a firm. Priority order based on how often you'd actually want to apply there:
   - Local Projects, Bluecadet, Tellart, RAA, Thinc Design, C&G Partners (the Tier 1 firms with vanity careers pages).
   - Pattern: check if the page has a list of links to job-detail subpages, write a parser that finds those links + extracts title/url. Reuse `cornerstone.ts` / `workday.ts` shape.
6. **Build the AIGA + Coroflot aggregators**. AIGA Design Jobs (designjobs.aiga.org) — likely a paginated HTML scrape. Coroflot — JSON-ish search API. Wire into `aggregators/index.ts` and add their URLs to the "Job Sites" tab.
7. **School → Company internal rename**. Route `/api/schools` → `/api/companies`, type `School` → `Company`, `fetchCollegeJobs` → `fetchCompanyJobs`. Cosmetic but pervasive — single sweep so nothing diverges.
8. **Sector pill filter UI**. Replace region pills with sector pills using the three sector names from Col C. State machine same as region pills.
9. **CRM field surfacing in UI**. Show columns F-J under a details expand on each company card. Phone, manual contacts, action notes, free notes.

### C. Deploy (do last, or do early if you want a sharable URL)

10. **`git init` + push to `GPonGithub/design-job-tracker`** (private). Standard `gh repo create ... --source=. --push`.
11. **Vercel project**. Same env vars as faculty app: `ANTHROPIC_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON` (full JSON in one var). Verify `design-job-tracker.vercel.app` is available.

## Tomorrow's first move (suggested)

Open http://localhost:3002 and http://localhost:3002/?llm=1 in two tabs side-by-side. Compare what the LLM filter cuts. That tells us whether the new prompt is calibrated correctly — if it's killing too many real jobs (too strict) or letting through too many irrelevant ones (too loose). Adjust the prompt examples if needed before doing any other work.

If the dev server isn't running anymore (Mac restarted, terminal closed):

```bash
cd "~/Library/CloudStorage/GoogleDrive-grahamsplumb@gmail.com/Other computers/My MacBook Pro/Documents/2. Post Snibbe/Claude Code Experiments/Teaching Job Search Scraper/Teaching Job Search Scraper/design-job-tracker"
npm run dev
```

(Or just ask me to start it again.)

## Quick reference

| Thing | Value |
|---|---|
| Project root | `~/Library/CloudStorage/.../Teaching Job Search Scraper/design-job-tracker/` |
| Sheet ID | `17gfFdkPaixNLpim-URjO7eEvOy94mrMj6YusxKfiwr8` |
| Sheet URL | https://docs.google.com/spreadsheets/d/17gfFdkPaixNLpim-URjO7eEvOy94mrMj6YusxKfiwr8/edit |
| Service account | `faculty-job-tracker@tokyo-analyst-493222-v0.iam.gserviceaccount.com` (shared with both sheets) |
| Local URL (today's session) | http://localhost:3002 |
| LLM-filtered URL | http://localhost:3002/?llm=1 |
| LLM-relaxed URL (annotate but don't drop) | http://localhost:3002/?llm=1&llmRelaxed=1 |
| Force-refresh URL (bypass scrape cache) | http://localhost:3002/?refresh=1 |
| Debug URL (per-job parser metadata) | http://localhost:3002/?debug=1 |
| Source-of-truth keyword list | `KEYWORDS.md` in project root |
| Smoke test for keywords | `node scripts/test-keywords.mjs` (72 cases) |
| Where to edit the LLM prompt | `src/lib/scraper/llmFilter.ts` (SYSTEM_PROMPT constant) |
| Sheet auth in scripts | `service-account.json` in project root (file fallback; env var is the production path) |

## Workflow gotchas (carried from faculty-job-tracker)

- File tools (Read/Write/Edit) reach the Drive mount only. Local clone (if you make one) at `~/Documents/...` is reachable via osascript only.
- Git ops on the Drive mount fail with EDEADLK — when git is needed, mirror to a local clone and run there.
- Sheets API tab name strings need quoting in ranges if they contain spaces: `'Museum and Media Companies'!A2:J100`.
- The `.env.local` GOOGLE_PRIVATE_KEY value is truncated — `service-account.json` file fallback is what actually authenticates locally.
- `node` lives at `/Users/grahamplumb/.nvm/versions/node/v24.14.1/bin/node` — not in PATH for `osascript do shell script` by default.
- One-off scripts ran from this conversation live in `faculty-job-tracker/scripts/`: `inspect-design-sheet.js`, `restructure-design-sheet.js`, `fix-c1-header.js`, `backfill-design-urls.js`. The first three are NOT idempotent (would re-insert the Active column if rerun). Reference only.
