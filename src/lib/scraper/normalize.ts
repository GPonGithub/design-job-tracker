export function normalizeWhitespace(text: string): string {
  return (text || "").replace(/\s+/g, " ").trim();
}

export function normalizeLower(text: string): string {
  return normalizeWhitespace(text).toLowerCase();
}

// Strip URL noise for dedup: drop protocol, trailing slash, tracking params.
export function normalizeUrlForDedup(url: string): string {
  try {
    const u = new URL(url);
    const drop = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "fbclid", "gclid"];
    for (const k of drop) u.searchParams.delete(k);
    let s = `${u.host}${u.pathname}${u.search}`.toLowerCase();
    s = s.replace(/\/+$/, "");
    return s;
  } catch {
    return (url || "").toLowerCase().trim().replace(/\/+$/, "");
  }
}

// Normalize a job title for dedup/comparison: strip punctuation & collapse space.
export function normalizeTitleForDedup(title: string): string {
  return normalizeLower(title)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Build a single dedup key for (institution, title, url).
export function dedupKey(institution: string, title: string, url: string): string {
  return [
    normalizeLower(institution),
    normalizeTitleForDedup(title).slice(0, 120),
    normalizeUrlForDedup(url),
  ].join("::");
}

export function toAbsoluteUrl(baseUrl: string, href: string): string | null {
  if (!href) return null;
  const cleaned = href.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("javascript:") || cleaned.startsWith("mailto:") || cleaned === "#") {
    return null;
  }
  try {
    return new URL(cleaned, baseUrl).toString();
  } catch {
    return null;
  }
}

export function displayTitle(raw: string): string {
  const t = normalizeWhitespace(raw);
  if (!t) return t;
  // If the title is already mixed case, leave it alone. If it's all-lowercase
  // (as happens when we lowercased for matching), capitalize word starts.
  if (/[A-Z]/.test(t)) return t;
  return t
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
