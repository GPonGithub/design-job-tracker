# Parser Investigation — 13 Zero-Yield Firms

Investigation run 2026-04-28 by subagent. For each firm: HTTP, render mode, list shape, current job count, recommended scraper strategy.

## Summary

| Strategy | Count | Firms |
|---|---|---|
| `generic + selectors` (static HTML, list pattern) | 4 | Thinc, Rockwell, C&G Partners, Tellart |
| `ATS adapter` (use platform's API) | 1 | Active Theory (SmartRecruiters) |
| `JS-rendered, skip for now` (needs Playwright) | 5 | Bluecadet, Moment Factory, Superfly, Freeman Group, Monks |
| `email-only` / no scrape target | 2 | RAA (jobs in copy but no links), Local Projects (no current openings — scraper would correctly return 0) |
| `defunct / 404` | 1 | Obscura Digital (DNS dead) |

**Workable now**: 5 firms (4 generic + 1 ATS). **Currently visible openings across them**: ~10 jobs.

## Per-firm details

### Workable: write parsers

**Thinc Design** — https://www.thincdesign.com/join-us
- 200, static. Two openings (Senior Exhibition Designer, Exhibition Designer) inside a single `<section>` with expandable cards.
- Selectors: containerSelector=`section`, titleSelector=`h2, h3`, linkSelector=`a[href]` (Apply links go to mailto)
- Caveat: links are mailto: not URLs — generic scraper might filter them out as junk. May need a per-firm parser that constructs synthetic per-job URLs.

**Rockwell Group** — https://www.rockwellgroup.com/careers
- 200, static. 5 openings clearly listed (Senior Architectural Designer, Interior Designer, etc.).
- Each job has location ("New York, NY") and a → arrow that links to a detail page.
- Selectors: needs inspection of the rendered HTML for the actual `class` names. List of jobs lives under "Current job openings" heading.
- Note: many of Rockwell's roles are architectural / interior design — LLM filter will drop most. Might end up with 1-2 keeps.

**C&G Partners** — https://www.cgpartnersllc.com/about/careers/
- 200, static. 1 job currently visible (Marketing and Communications Coordinator — would be DROPPED by the LLM as not-design).
- Generic scraper should work; expect 0-1 kept jobs at any given time.

**Tellart** — https://www.tellart.com/careers/
- 200, static. 2 entries: "Open application" and "Internship: Designer / Creative Technologist".
- Generic scraper should work. Note: "Open application" is a general intake, not a specific role — LLM will need to judge.

**Active Theory** — https://careers.smartrecruiters.com/activetheory
- SmartRecruiters ATS. Dedicated adapter recommended.
- API endpoint pattern: `https://api.smartrecruiters.com/v1/companies/activetheory/postings`
- Returns JSON with full job listings — much cleaner than HTML scrape.

### Skip for now (JS-rendered)

**Bluecadet** — `https://www.bluecadet.com/careers` — Next.js or similar SPA. "Apply for future roles" message; jobs not in static source.

**Moment Factory** — `https://momentfactory.com/pages/careers` — Shopify-themed dynamic site. "WE DON'T HIRE, WE CAST CHARACTERS" landing → "Explore Open Roles" button is JS-driven.

**Superfly** — `https://superf.ly/careers` — JS-rendered. ATS widget not visible in source.

**Freeman Group** — `https://www.freeman.com/about-us/careers/` — JS-rendered (extraction failed; needs retry).

**Monks** — `https://www.monks.com/careers` — large enterprise site, dynamic.

**Future option**: spin up a Playwright-based fallback that runs JS for these. Out of scope for now.

### Email-only

**Ralph Appelbaum Associates** — https://raai.com/opportunities/
- 200, static. 7 openings listed in copy ("Current Openings" + "Ongoing Opportunities") but no individual job-detail links — page expects email to humanresources@raai.com.
- Could write a custom parser that creates synthetic Job objects pointing back at the same opportunities page, so each title shows up as a card. Title-only entries.

**Local Projects** — https://localprojects.com/careers/
- 200, static. "We have no openings at the moment, please check back soon!"
- Scraper correctly returns 0. Will yield jobs once they post some.

### Dead

**Obscura Digital** — `http://obscuradigital.com/jobs/` — DNS dead. Acquired by MSG ~2017; the domain didn't survive. Mark Active=0 in the sheet.

## Recommended order to write parsers

1. **Active Theory (SmartRecruiters API)** — easiest, cleanest data, predictable.
2. **Thinc Design** — small list, well-structured, immediate yield (2 jobs).
3. **Rockwell Group** — biggest yield potential at 5 jobs (though most will be architecture-dropped by LLM).
4. **Tellart** — small yield but clean structure.
5. **C&G Partners** — generic scraper should pick this up with no extra work; jobs are sparse.
6. **RAA** — synthetic-Job parser pointing at the opportunities page.

After those: revisit JS-rendered firms with Playwright as a separate effort.
