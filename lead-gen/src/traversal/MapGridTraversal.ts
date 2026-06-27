import { Coordinate } from "../types";
import type { Page } from "playwright";
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'path';
import DiskStorageManager from '../disk/DiskStorageManager';
import { dismissOverlays } from '../utils/browser';

// approximate meters -> degrees conversions (sufficient for grid tiling at city scale)
function metersToLatDegrees(m: number): number {
  return m / 111320;
}

function metersToLngDegrees(m: number, lat: number): number {
  return m / (111320 * Math.cos((lat * Math.PI) / 180));
}

export function* generateGrid(
  bbox: { north: number; south: number; east: number; west: number },
  stepMeters = 150
): Generator<Coordinate> {
  const latStep = metersToLatDegrees(stepMeters);
  const centerLat = (bbox.north + bbox.south) / 2;
  const lngStep = metersToLngDegrees(stepMeters, centerLat);

  const rows = Math.max(0, Math.floor((bbox.north - bbox.south) / latStep));
  const cols = Math.max(0, Math.floor((bbox.east - bbox.west) / lngStep));

  for (let r = 0; r <= rows; r++) {
    const lat = bbox.north - r * latStep;
    for (let c = 0; c <= cols; c++) {
      const lng = bbox.west + c * lngStep;
      yield { lat, lng };
    }
  }
}

/**
 * Core scraping loop for a single coordinate. Extracts anchors from the results panel
 * using keyboard-driven PageDown events and deterministic waits.
 */
const DATASETS_DIR = path.resolve(process.cwd(), 'storage', 'datasets', 'default');
// This flag indicates whether we've taken a run-level debugging snapshot.
// It used to be a module-global. Move ownership to the pipeline by
// exposing setters/getters if needed. For now keep it module-scoped but
// read/write only via exported helpers to allow controlled access.
let debugSnapshotTaken = false;

export function resetDebugSnapshotFlag() { debugSnapshotTaken = false; }

export function markDebugSnapshotTaken() { debugSnapshotTaken = true; }

  export async function processCoordinate(
  page: Page,
  coordinate: Coordinate,
  options?: {
    zoom?: number;
    panelSelector?: string;
    perScrollDelayMs?: number;
    maxScrolls?: number;
    query?: string;
    minAnchors?: number;
  }
): Promise<string[]> {
  const zoom = options?.zoom ?? 18;
  const panelSelector = options?.panelSelector ?? '[aria-label*="Results for"]';
  const perScrollDelay = options?.perScrollDelayMs ?? 700; // shorter default to speed sweeps
  const maxScrolls = options?.maxScrolls ?? 12; // limit default scrolls to avoid long runs
  // expanded timeouts for headful debug runs; keep defaults modest for pipeline
  const panelWaitMs = 6000;
  const minAnchors = options?.minAnchors ?? 3;

  // If a search query (niche) is provided, use the maps/search URL so the
  // results panel is populated. Otherwise navigate to the bare map center.
  const url = options?.query
    ? `https://www.google.com/maps/search/${encodeURIComponent(options.query)}/@${coordinate.lat},${coordinate.lng},${zoom}z`
    : `https://www.google.com/maps/@${coordinate.lat},${coordinate.lng},${zoom}z`;
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'COORD_START', coord, url }); } catch (e) {}
  } catch (e) {
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'COORD_NAV_ERROR', coord, error: String(e) }); } catch (e) {}
    throw e;
  }

  // CRITICAL: Dismiss consent overlays FIRST — they block results from rendering.
  // EU/UK regions show aggressive cookie consent screens that prevent the results
  // panel from loading. We must clear these before waiting for any selectors.
  await page.waitForTimeout(2000);
  await dismissOverlays(page);
  try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'COORD_OVERLAY_DISMISS_ATTEMPT', coord }); } catch (e) {}

  // Now wait for the page to fully render after overlay dismissal
  await page.waitForTimeout(3000);

  // Try to wait for common place anchors to appear before starting extraction; if they don't
  // appear within a reasonable time we'll fallback to heuristics (the broader extractor).
  try {
    await page.waitForSelector('a[href*="/maps/place/"]', { timeout: panelWaitMs });
  } catch (e) {
    // not fatal — fallback extractor will scan other containers
  }

  // Allow the panel to appear but don't short-circuit if it doesn't match our default selector
  // (maps DOM changes often). We'll use a more robust extraction strategy that looks for
  // known place-anchor patterns across the document and within likely panels.
  try {
    await page.waitForSelector(panelSelector, { timeout: panelWaitMs });
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'COORD_PANEL_DETECTED', coord, panelSelector }); } catch (e) {}
  } catch (e) {
    // ignore - we'll fallback to heuristic extraction
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'COORD_PANEL_MISSING', coord, panelSelector }); } catch (e) {}
  }

  const results: string[] = [];

  const panel = await page.$(panelSelector);
  if (panel) {
    try { await panel.focus(); } catch (e) { /* ignore focus failures */ }
  } else {
    // give the page a moment to render other structures
    await page.waitForTimeout(800);
  }

    for (let i = 0; i < maxScrolls; i++) {
    // Robust anchor extraction: look for Google Maps place links and also collect anchors
    // from likely sidebar containers. This is intentionally broad to survive DOM churn.
    const anchors: string[] = await page.evaluate((sel) => {
      const hrefs = new Set<string>();

      // Common Google Maps place link patterns
      const specific = [
        'a[href*="/maps/place/"]',
        'a[href*="/place/"]',
        'a[href*="google.com/maps"]',
        'a[href*="/maps?cid="]'
      ];
      for (const s of specific) {
        document.querySelectorAll(s).forEach((a: Element) => {
          const href = (a as HTMLAnchorElement).href;
          if (href) hrefs.add(href);
        });
      }

      // If the default panel exists, gather anchors inside it
      if (sel) {
        const panelEl = document.querySelector(sel);
        if (panelEl) {
          panelEl.querySelectorAll('a[href]').forEach((a: Element) => {
            const href = (a as HTMLAnchorElement).href;
            if (href) hrefs.add(href);
          });
        }
      }

      // Heuristic: find any container with multiple anchors (likely result list) and collect
      const containers = Array.from(document.querySelectorAll('div, section, aside')) as HTMLElement[];
      for (const c of containers) {
        const links = c.querySelectorAll('a[href]');
        if (links.length >= 3) {
          links.forEach((a: Element) => {
            const href = (a as HTMLAnchorElement).href;
            if (href) hrefs.add(href);
          });
        }
      }

      return Array.from(hrefs.values());
    }, panelSelector).catch(() => [] as string[]);

    for (const a of anchors) {
      if (a) results.push(a);
    }
    // log iteration anchor count for first few iterations to aid debugging
    if (i < 3) {
      try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'COORD_ITER', coord, iter: i, anchorsFound: anchors.length }); } catch (e) {}
    }

    // End-of-list detection: look for explicit phrase in the panel or globally
    const endDetected = await page.evaluate((sel) => {
      const re = /You've reached the end of the list/i;
      const panelEl = sel ? document.querySelector(sel) : null;
      if (panelEl && re.test(panelEl.textContent || '')) return true;
      return re.test(document.body.textContent || '');
    }, panelSelector);
    if (endDetected) break;

    // early exit if we've collected a small number of anchors to speed up sweeps
    try {
      const dedupNow = Array.from(new Set(results)).length;
      if (dedupNow >= minAnchors) break;
    } catch (e) { /* ignore */ }

    // Prefer scrolling the panel if available, otherwise page-level PageDown
    if (panel) {
      try {
        await panel.evaluate((el: HTMLElement) => { el.scrollBy(0, 800); });
      } catch (e) {
        await page.keyboard.press('PageDown');
      }
    } else {
      await page.keyboard.press('PageDown');
    }
    await page.waitForTimeout(perScrollDelay);
  }

  // Deduplicate
  const deduped = Array.from(new Set(results));

  // If nothing found, capture a one-time debug snapshot (HTML + screenshot) to help
  // diagnose selector/overlay issues. We take only one snapshot per run to avoid
  // flooding storage.
  if (deduped.length === 0 && !debugSnapshotTaken) {
    debugSnapshotTaken = true;
      try {
        const debugDir = path.join(DATASETS_DIR, 'debug');
        await mkdir(debugDir, { recursive: true });
        const ts = Date.now();
        const png = path.join(debugDir, `no_anchors_${ts}.png`);
        const html = path.join(debugDir, `no_anchors_${ts}.html`);
        try { await page.screenshot({ path: png, fullPage: true }); } catch (e) { /* ignore */ }
        try {
          const content = await page.content();
          // write the full HTML to disk for thorough offline inspection
          await writeFile(html, content, 'utf8');
        } catch (e) { /* ignore */ }
        try {
          await DiskStorageManager.appendLog({ ts: Date.now(), event: 'DEBUG_NO_ANCHORS', coord: coordinate, files: [png, html] });
        } catch (e) { /* ignore */ }
      } catch (e) {
        // ignore debug snapshot errors
      }
  }

  return deduped;
}

/**
 * Runs processCoordinate but races it against a strict timeout. If the timeout fires,
 * the provided onTimeout callback will be invoked (allowing the caller to close context).
 *
 * Throws an Error('TIMEOUT_EXCEEDED') when timed out.
 */
export async function runCoordinateWithTimeout(
  page: Page,
  coordinate: Coordinate,
  timeoutMs: number,
  options?: {
    zoom?: number;
    panelSelector?: string;
    perScrollDelayMs?: number;
    maxScrolls?: number;
    query?: string;
  },
  onTimeout?: () => Promise<void>
): Promise<string[]> {
  let timeoutHandle: NodeJS.Timeout | null = null;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new Error("TIMEOUT_EXCEEDED"));
    }, timeoutMs);
  });

  try {
    const res = await Promise.race([
      processCoordinate(page, coordinate, options),
      timeoutPromise
    ]);
    return res as string[];
  } catch (err) {
    // If timeout occurred, fire onTimeout so caller can close context
    if ((err as Error).message === "TIMEOUT_EXCEEDED") {
      if (onTimeout) {
        try {
          await onTimeout();
        } catch (e) {
          // swallow - caller will handle context lifecycle
        }
      }
      throw err;
    }
    throw err;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

export default { generateGrid, processCoordinate, runCoordinateWithTimeout };
