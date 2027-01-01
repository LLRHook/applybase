const TRACKING_PARAM_PREFIXES = ["utm_"];

const TRACKING_PARAM_EXACT = new Set([
  "fbclid",
  "gclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "referrer",
  "source",
  "src",
  "trk",
  "trkinfo",
  "trackingid",
  "gh_src",
  "lever-source",
  "lever-origin",
  "from",
  "si",
]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  if (TRACKING_PARAM_EXACT.has(lower)) return true;
  return TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/**
 * Canonicalize a job posting URL for reliable duplicate detection.
 *
 * Strips noise that varies across job boards/shares (protocol/host casing,
 * leading `www.`, default ports, common anchors, trailing slashes, and known
 * marketing/referral query params like `utm_*` or `gh_src`) while preserving
 * meaningful job-identifier query params (e.g., `gh_jid`, `jk`, `jobId`, `id`).
 */
export function normalizeJobUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return trimmed;
    parsed.hostname = parsed.hostname.replace(/^www\./, "");
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    // Preserve hash-router job IDs, but ignore conventional page anchors.
    if (/^#(apply|top|description|details|overview|application)?$/i.test(parsed.hash)) {
      parsed.hash = "";
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (isTrackingParam(key)) parsed.searchParams.delete(key);
    }
    parsed.searchParams.sort();
    return parsed.href;
  } catch {
    return trimmed;
  }
}

/**
 * Normalize free-text identifiers (employer, job title) for case- and
 * whitespace-insensitive duplicate comparisons.
 */
export function normalizeTextKey(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function buildJobNormalizedKey(employer: string, title: string): string {
  return JSON.stringify([normalizeTextKey(employer), normalizeTextKey(title)]);
}
