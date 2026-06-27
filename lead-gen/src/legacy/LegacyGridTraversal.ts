import { Coordinate } from "../types";
import type { Page } from "playwright";
import DiskStorageManager from "../disk/DiskStorageManager";
import { generateGrid as baseGenerateGrid } from "../traversal/MapGridTraversal";
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'path';
import { dismissOverlays } from '../utils/browser';

// Legacy traversal: more aggressive, human-like interactions and place-card
// extraction. This recreates the older engine behavior and is opt-in via
// LEGACY_ENGINE=1 environment flag in the PipelineCoordinator.

export function generateGrid(
  bbox: { north: number; south: number; east: number; west: number },
  stepMeters = 150
): Generator<Coordinate> {
  return baseGenerateGrid(bbox, stepMeters);
}

function randInt(min: number, max: number) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function extractWebsiteFromPlace(page: Page): Promise<string | null> {
  try {
    // Common authoritative link
    const authority = await page.$('a[data-item-id="authority"]');
    if (authority) {
      const href = await authority.evaluate((a: HTMLAnchorElement) => a.href).catch(() => null);
      if (href) return href;
    }
    // Look for visible links/buttons that include 'website' in text or aria-label
    const labelled = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('a, button, div, span')) as HTMLElement[];
      for (const el of els) {
        const txt = (el.textContent || '').toLowerCase();
        const aria = ((el.getAttribute && el.getAttribute('aria-label')) || '').toLowerCase();
        if (txt.includes('website') || aria.includes('website')) {
          // try to find a nested anchor
          const a = el.querySelector && el.querySelector('a[href]');
          if (a && (a as HTMLAnchorElement).href) return (a as HTMLAnchorElement).href;
          if ((el as HTMLAnchorElement).href) return (el as HTMLAnchorElement).href;
        }
      }
      return null;
    }).catch(() => null as any);
    if (labelled) return labelled as string;

    // Fallback: pick first external http(s) link on the page that isn't google/maps
    const ext = await page.evaluate(() => {
      const outs = Array.from(document.querySelectorAll('a[href^="http"]')) as HTMLAnchorElement[];
      for (const a of outs) {
        try {
          const h = a.href;
          if (!/\bgoogle\.|\bmaps\./i.test(h)) return h;
        } catch (e) {}
      }
      return null;
    }).catch(() => null as any);
    return ext as string | null;
  } catch (e) {
    return null;
  }
}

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
  const perScrollDelay = options?.perScrollDelayMs ?? 800;
  const maxScrolls = options?.maxScrolls ?? 18;
  const minAnchors = options?.minAnchors ?? 3;
  const query = options?.query;
  const url = query
    ? `https://www.google.com/maps/search/${encodeURIComponent(query)}/@${coordinate.lat},${coordinate.lng},${zoom}z`
    : `https://www.google.com/maps/@${coordinate.lat},${coordinate.lng},${zoom}z`;

  // Navigate with a slightly forgiving timeout; record start/nav errors
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    console.log(`[Legacy] Navigated to: ${url.substring(0, 100)}...`);
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'LEGACY_COORD_START', coord, url }); } catch (e) {}
  } catch (e) {
    console.error(`[Legacy] Navigation error:`, e.message);
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'LEGACY_COORD_NAV_ERROR', coord, error: String(e) }); } catch (e) {}
    throw e;
  }

  // Wait for initial page load before any interactions
  await page.waitForTimeout(2000);

  // Human-like micro-movements to reduce simple bot signals
  try {
    const vp = page.viewportSize() || { width: 1200, height: 900 };
    await page.mouse.move(randInt(100, vp.width - 100), randInt(100, vp.height - 100));
    await page.waitForTimeout(randInt(150, 600));
    for (let i = 0; i < 2; i++) {
      await page.mouse.move(randInt(80, vp.width - 80), randInt(80, vp.height - 80));
      await page.waitForTimeout(randInt(120, 450));
    }
  } catch (e) { }

  // Dismiss consent overlays FIRST — they block results from rendering
  console.log('[Legacy] Dismissing consent overlays...');
  await dismissOverlays(page);

  // Wait for results to render after overlay dismissal
  await page.waitForTimeout(3000);

  // Check page state for debugging
  const pageInfo = await page.evaluate(() => ({
    title: document.title,
    url: window.location.href.substring(0, 120),
    panelFound: !!document.querySelector('[aria-label*="Results for"]'),
    placeLinksCount: document.querySelectorAll('a[href*="/maps/place/"]').length,
    totalAnchors: document.querySelectorAll('a').length,
    webdriver: navigator.webdriver,
  }));
  console.log('[Legacy] Page state:', JSON.stringify(pageInfo));

  // Try to detect the results panel; fall back to broad extraction if missing
  try {
    await page.waitForSelector(panelSelector, { timeout: 6000 });
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'LEGACY_PANEL_DETECTED', coord, panelSelector }); } catch (e) {}
  } catch (e) {
    try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'LEGACY_PANEL_MISSING', coord, panelSelector }); } catch (e) {}
  }

  const results = new Set<string>();
  const anchorsSeen = new Set<string>();

  for (let iter = 0; iter < maxScrolls; iter++) {
    // gather potential anchors
    const anchors: string[] = await page.evaluate((sel) => {
      const hrefs = new Set<string>();
      const specific = [
        'a[href*="/maps/place/"]',
        'a[href*="/place/"]',
        'a[href*="google.com/maps"]',
        'a[href*="/maps?cid="]'
      ];
      for (const s of specific) {
        document.querySelectorAll(s).forEach((a: Element) => {
          try { const href = (a as HTMLAnchorElement).href; if (href) hrefs.add(href); } catch (e) { }
        });
      }
      if (sel) {
        const panel = document.querySelector(sel);
        if (panel) panel.querySelectorAll('a[href]').forEach((a: Element) => { try { const h = (a as HTMLAnchorElement).href; if (h) hrefs.add(h); } catch (e) { } });
      }
      const containers = Array.from(document.querySelectorAll('div, section, aside')) as HTMLElement[];
      for (const c of containers) {
        const links = c.querySelectorAll('a[href]');
        if (links.length >= 3) links.forEach((a: Element) => { try { const h = (a as HTMLAnchorElement).href; if (h) hrefs.add(h); } catch (e) { } });
      }
      return Array.from(hrefs.values());
    }, panelSelector).catch(() => []);

    for (const a of anchors) {
      if (!a) continue;
      if (anchorsSeen.has(a)) continue;
      anchorsSeen.add(a);
      // If it's an obvious external link (not google/maps) add immediately
      try {
        if (!/\bgoogle\.|\bmaps\./i.test(a)) {
          results.add(a);
          if (results.size >= minAnchors) break;
          continue;
        }
      } catch (e) { }

      // If it points to a place card, open it in a transient page and try to extract
      if (/\/maps\/place\//i.test(a) || /\/place\//i.test(a) || /maps\?cid=/i.test(a)) {
        try {
          const ctx = page.context();
          const p2 = await ctx.newPage();
          try {
            await p2.goto(a, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {});
            await p2.waitForTimeout(900 + randInt(0, 700));
            const website = await extractWebsiteFromPlace(p2);
            if (website) {
              if (!/\bgoogle\.|\bmaps\./i.test(website)) results.add(website);
            }
            // also collect any external anchors on the place page
            const ext = await p2.evaluate(() => Array.from(document.querySelectorAll('a[href^="http"]')).map(a => (a as HTMLAnchorElement).href)).catch(() => [] as string[]);
            for (const ex of ext || []) {
              if (ex && !/\bgoogle\.|\bmaps\./i.test(ex)) results.add(ex);
            }
          } finally {
            try { await p2.close(); } catch (e) { }
          }
        } catch (e) {
          try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'LEGACY_PLACE_OPEN_FAILED', coord, anchor: a, error: String(e) }); } catch (e) {}
        }
      }
      if (results.size >= minAnchors) break;
    }

    if (results.size >= minAnchors) break;

    // Try to detect end-of-list
    const endDetected = await page.evaluate((sel) => {
      const re = /You've reached the end of the list/i;
      const panelEl = sel ? document.querySelector(sel) : null;
      if (panelEl && re.test(panelEl.textContent || '')) return true;
      return re.test(document.body.textContent || '');
    }, panelSelector).catch(() => false);
    if (endDetected) break;

    // Scroll the panel if present otherwise page-level PageDown
    const panel = await page.$(panelSelector);
    if (panel) {
      try { await panel.evaluate((el: HTMLElement) => { el.scrollBy(0, 700); }); } catch (e) { await page.keyboard.press('PageDown'); }
    } else {
      await page.keyboard.press('PageDown');
    }
    await page.waitForTimeout(perScrollDelay + randInt(0, 400));
  }

  // If nothing was found, take a single debug snapshot for investigation
  if (results.size === 0) {
    try {
      const debugDir = path.join(process.cwd(), 'storage', 'datasets', 'default', 'debug');
      await mkdir(debugDir, { recursive: true });
      const ts = Date.now();
      const htmlFile = path.join(debugDir, `legacy_no_anchors_${ts}.html`);
      const pngFile = path.join(debugDir, `legacy_no_anchors_${ts}.png`);
      const content = await page.content();
      // write an abbreviated HTML snapshot to keep files small
      await writeFile(htmlFile, content.slice(0, 20000), 'utf8');
      // take a screenshot when possible — reduces headless vs headful ambiguity
      try {
        await page.screenshot({ path: pngFile, fullPage: true });
      } catch (e) {
        // ignore screenshot failures
      }
      const files = [htmlFile];
      try {
        // include PNG only if it exists (best-effort)
        // We avoid fs.stat here to reduce I/O; include path and let the dashboard normalize
        files.push(pngFile);
      } catch (e) { /* ignore */ }
      await DiskStorageManager.appendLog({ ts: Date.now(), event: 'LEGACY_DEBUG_NO_ANCHORS', coord, files });
    } catch (e) { /* ignore */ }
  }

  return Array.from(results);
}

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
    timeoutHandle = setTimeout(() => reject(new Error('TIMEOUT_EXCEEDED')), timeoutMs);
  });
  try {
    const res = await Promise.race([ processCoordinate(page, coordinate, options), timeoutPromise ]);
    return res as string[];
  } catch (err) {
    if ((err as Error).message === 'TIMEOUT_EXCEEDED') {
      if (onTimeout) {
        try { await onTimeout(); } catch (e) { }
      }
      throw err;
    }
    throw err;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
