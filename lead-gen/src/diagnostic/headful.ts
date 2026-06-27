#!/usr/bin/env node
import path from 'path';
import { promises as fs } from 'node:fs';
import { chromium } from 'playwright';
import DiskStorageManager from '../disk/DiskStorageManager';
import { runCoordinateWithTimeout } from '../traversal/MapGridTraversal';
import { launchStealthBrowser, dismissConsentOverlays } from '../utils/stealth';

async function main() {
  const INPUT_PATH = path.resolve(process.cwd(), 'storage', 'key_value_stores', 'default', 'INPUT.json');
  const DEBUG_DIR = path.resolve(process.cwd(), 'storage', 'datasets', 'default', 'debug');

  const raw = await fs.readFile(INPUT_PATH, 'utf8');
  const cfg = JSON.parse(raw);
  const bbox = cfg.boundingBox;
  const lat = (bbox.north + bbox.south) / 2;
  const lng = (bbox.east + bbox.west) / 2;

  console.log('Running headful stealth diagnostic for coordinate', lat, lng);

  // Launch stealth browser (headful for visual debugging)
  const { browser, context } = await launchStealthBrowser({ headless: false });
  const page = await context.newPage();

  const url = `https://www.google.com/maps/search/${encodeURIComponent(cfg.targetNiche || 'hair salon')}/@${lat},${lng},${cfg.zoom ?? 15}z`;
  console.log('Navigating to:', url);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch (e) {
    console.error('Navigation error', String(e));
  }

  // Give the page time to render
  await page.waitForTimeout(5000);

  // Dismiss consent overlays
  console.log('Dismissing consent overlays...');
  await dismissConsentOverlays(page);
  await page.waitForTimeout(3000);

  await fs.mkdir(DEBUG_DIR, { recursive: true });
  const ts = Date.now();
  const png = path.join(DEBUG_DIR, `stealth_${ts}.png`);
  const html = path.join(DEBUG_DIR, `stealth_${ts}.html`);

  try {
    await page.screenshot({ path: png, fullPage: true });
    console.log('Screenshot saved:', png);
  } catch (e) {
    console.error('Screenshot failed', String(e));
  }
  try {
    const content = await page.content();
    await fs.writeFile(html, content, 'utf8');
    console.log('HTML saved:', html);
  } catch (e) {
    console.error('Save HTML failed', String(e));
  }

  try {
    await DiskStorageManager.appendLog({ ts: Date.now(), event: 'STEALTH_SNAPSHOT', coord: { lat, lng }, files: [png, html] });
  } catch (e) { /* ignore */ }

  // Attempt extraction with generous timeout
  let anchors: string[] = [];
  try {
    anchors = await runCoordinateWithTimeout(
      page,
      { lat, lng },
      60000,
      { zoom: cfg.zoom ?? 15, maxScrolls: 10, query: cfg.targetNiche },
      async () => {
        try { await page.screenshot({ path: path.join(DEBUG_DIR, `stealth_timeout_${ts}.png`), fullPage: true }); } catch (e) {}
      }
    );
    await DiskStorageManager.appendLog({ ts: Date.now(), event: 'STEALTH_EXTRACTION', anchorsFound: anchors.length, sample: anchors.slice(0, 10) });
  } catch (e) {
    await DiskStorageManager.appendLog({ ts: Date.now(), event: 'STEALTH_EXTRACTION_ERROR', error: String(e) });
  }

  console.log('Anchors found:', anchors.length);
  if (anchors.length) console.log(anchors.slice(0, 10));

  try { await context.close(); } catch (e) {}
  try { await browser.close(); } catch (e) {}
}

main().catch((err) => {
  console.error('Stealth diagnostic failed', err);
  process.exit(1);
});
