import { URL } from "url";
import { AGGREGATOR_HOSTS, isAggregator as canonicalIsAggregator } from '../coordinator/canonical';

const EXT_BLOCK = /\.(jpg|jpeg|png|gif|pdf|zip|rar|mp4|mp3|css|js|woff|woff2|svg)$/i;
const TRACKERS = /(doubleclick|googleadservices|facebook\.com\/tr|share|sharer|plugins|wp-json)/i;

export type TriageResult = { ok: boolean; reason?: string; url?: string };

function normalizeHref(href: string): string | null {
  if (!href) return null;
  // strip fragment and tracking query anchors commonly used for sharing/tracking
  try {
    const u = new URL(href, "http://example.invalid");
    // remove hash
    u.hash = "";
    // remove common tracking params conservatively
    const paramsToStrip = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid"];
    for (const p of paramsToStrip) u.searchParams.delete(p);
    return u.toString();
  } catch (e) {
    return null;
  }
}

export function sanitizeUrl(raw: string): string | null {
  const normalized = normalizeHref(raw);
  if (!normalized) return null;
  // now test for banned extensions and trackers
  if (EXT_BLOCK.test(normalized)) return null;
  if (TRACKERS.test(normalized)) return null;
  // early aggregator drop: avoid sending aggregator domains downstream
  try {
    const u = new URL(normalized);
    if (canonicalIsAggregator(u.toString())) return null;
  } catch (e) {}
  try {
    const u = new URL(normalized);
    // path-depth gating: allow up to 3 segments
    const segs = u.pathname.split("/").filter(Boolean);
    if (segs.length > 3) return null;
    // prevent deeply parameterized redirect patterns by refusing long queries
    if (u.search && u.search.length > 200) return null;
    // finally, require http(s)
    if (!u.protocol.match(/^https?:$/)) return null;
    return u.toString();
  } catch (e) {
    return null;
  }
}

export function passesTriage(raw: string): TriageResult {
  const cleaned = sanitizeUrl(raw);
  if (!cleaned) return { ok: false, reason: "sanitized_out" };
  return { ok: true, url: cleaned };
}

export default { sanitizeUrl, passesTriage };
