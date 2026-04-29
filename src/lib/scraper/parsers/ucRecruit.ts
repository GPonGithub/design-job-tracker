import * as cheerio from "cheerio";
import type { Job, ParserConfig, ParserResult } from "../types";
import { isRelevantJob } from "../keywords";
import { detectCategory } from "../detectCategory";
import {
  dedupKey,
  displayTitle,
  normalizeWhitespace,
  toAbsoluteUrl,
  truncate,
} from "../normalize";

// UC Recruit is the University of California system-wide academic hiring
// platform. Every UC campus has its own subdomain on the same system, so
// one adapter covers many schools:
//
//   aprecruit.berkeley.edu      (UC Berkeley, UC Berkeley Extension)
//   recruit.ap.ucsb.edu         (UC Santa Barbara)
//   recruit.apo.ucla.edu        (UCLA)
//   apol-recruit.ucsd.edu       (UC San Diego)
//   recruit.ap.uci.edu          (UC Irvine)
//   (and others for UCR, UCD, UCSC, UCM — add to the regex if needed)
//
// The HTML is static and cheerio-readable, BUT each posting row has a
// quirky layout:
//
//   <tr>
//     <td class="job-number"><a href="/JPF03059">JPF03059</a></td>
//     <td class="name"><div class="name">MESM Director at the Bren School...</div></td>
//     <td class="submission-dates">...</td>
//   </tr>
//
// The anchor's text is only the job ID ("JPF03059"), while the human-readable
// title lives in a sibling <td class="name">. The generic extractor treats
// the anchor text as the candidate title, which means JPF IDs get filtered
// out by our noise-reduction filter (no keyword/noun in "JPF03059").
// Before the noise filter, we'd match on the surrounding row's text and
// get fake job objects titled "JPF03059" — equally useless.
//
// This adapter walks the rows directly and uses the `.name` cell as the
// title, producing normal Job records that pass through the shared
// relevance filter and caching layer.

const UC_RECRUIT_HOST_RE =
  /^(aprecruit\.|recruit\.apo?\.|apol-recruit\.)[a-z0-9-]+\.edu$/i;

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function extractUCRecruit(html: string, baseUrl: string): ParserResult {
  const $ = cheerio.load(html);

  // Match rows that contain a job-number cell linking to a JPF detail page.
  // The `td.job-number a[href*='/JPF']` selector filters out header rows,
  // footer rows, and nav content while being forgiving about surrounding
  // markup variations between campus instances.
  const rows = $("tr").filter(
    (_, row) => $(row).find("td.job-number a[href*='/JPF']").length > 0
  );
  const candidateCount = rows.length;

  const byKey = new Map<string, Job>();

  rows.each((_, el) => {
    const $row = $(el);
    const $a = $row.find("td.job-number a[href*='/JPF']").first();
    const href = $a.attr("href") || "";
    if (!href) return;

    const absolute = toAbsoluteUrl(baseUrl, href);
    if (!absolute) return;

    const titleRaw = normalizeWhitespace($row.find("td.name").text());
    if (!titleRaw) return;

    // Relevance gate: keyword + role noun, same as other parsers.
    // We pass the title (not anchor) so the noise-reduction filter evaluates
    // the real role description rather than the JPF ID.
    if (!isRelevantJob(titleRaw)) return;

    const title = truncate(displayTitle(titleRaw), 160);
    const category = detectCategory(titleRaw);

    const key = dedupKey("", title, absolute);
    if (byKey.has(key)) return;

    byKey.set(key, {
      id: key,
      title,
      url: absolute,
      datePosted: null, // review/close dates are in a separate cell; skip for now
      category,
    });
  });

  return { jobs: [...byKey.values()], candidateCount };
}

export const ucRecruitParser: ParserConfig = {
  name: "uc-recruit",
  test: (url) => UC_RECRUIT_HOST_RE.test(safeHost(url)),
  extract: extractUCRecruit,
};
