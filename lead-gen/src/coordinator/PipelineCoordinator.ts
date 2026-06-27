import fs from "fs";
import path from "path";
import crypto from "crypto";
import { chromium, Browser } from "playwright";
import { ConfigInput, Lead } from "../types";
import DiskStorageManager from "../disk/DiskStorageManager";
import IngestionRouter from "./IngestionRouter";
import { generateGrid, runCoordinateWithTimeout } from "../traversal/MapGridTraversal";
import * as LegacyTraversal from "../legacy/LegacyGridTraversal";
import { isAggregator as canonicalIsAggregator, normalizeUrl as canonicalNormalizeUrl } from './canonical';
import { passesTriage } from "../triage/LinkTriage";
import { writeFile, rename, mkdir, access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { dismissConsentOverlays } from '../utils/stealth';
import { loadPipelineConfig } from '../utils/pipelineConfig';

const INPUT_PATH = path.resolve(process.cwd(), "storage", "key_value_stores", "default", "INPUT.json");
const STATUS_FILE = path.resolve(process.cwd(), "storage", "datasets", "default", "status.json");
const DATASETS_DIR = path.resolve(process.cwd(), "storage", "datasets", "default");

// NOTE: canonical helpers (normalizeUrl, isAggregator, leadFilename) are
// provided by src/coordinator/canonical.ts and imported above. The
// duplication was removed to keep a single source of truth.

type AuditTask = { url: string; coord: { lat: number; lng: number }; rawAnchor: string };

export class PipelineCoordinator {
  browser: Browser | null = null;
  config: ConfigInput;
  // Simple in-memory worker pool
  private workerConcurrency = 3;
  private activeWorkers = 0;
  private taskQueue: AuditTask[] = [];
  private shuttingDown = false;
  // Legacy toggle (set in ctor) — declared here for TS correctness
  private useLegacy: boolean = false;
  // successful leads handed to ingestion
  private successCount = 0;
  // Centralized ingestion router (single checkpoint for uniqueness + writes)
  private ingestion: IngestionRouter;
  // metrics
  private totalCoordinatesProcessed = 0;
  private errorCounts: Record<string, number> = {};
  // status write throttling
  private statusMinIntervalMs = 1000; // 1s
  private lastStatusWrite = 0;
  private pendingStatusTimer: NodeJS.Timeout | null = null;

  constructor(config: ConfigInput) {
    this.config = config;
     // Reduce worker concurrency for headful debugging to avoid rate limiting
     const headlessEnv = process.env.PLAYWRIGHT_HEADLESS;
     const isHeadful = headlessEnv === 'false' || headlessEnv === '0';
    this.workerConcurrency = isHeadful ? 1 : 3;
    // Centralized ingestion router replaces per-worker write logic
    this.ingestion = new IngestionRouter();
    // LEGACY_ENGINE env toggles the older, more aggressive scraping behavior.
    const legacyFlag = process.env.LEGACY_ENGINE;
    this.useLegacy = legacyFlag === '1' || (legacyFlag || '').toLowerCase() === 'true';
  }

  static loadConfigFromDisk(): ConfigInput {
    // Use the shared pipeline config loader — single source of truth
    const pipelineConfig = loadPipelineConfig();
    // Return as ConfigInput for backward compatibility with PipelineCoordinator
    return {
      boundingBox: pipelineConfig.boundingBox,
      targetNiche: pipelineConfig.targetNiche,
      region: pipelineConfig.region,
      stepMeters: pipelineConfig.stepMeters,
      zoom: pipelineConfig.zoom,
      perCoordinateTimeoutMs: pipelineConfig.perCoordinateTimeoutMs,
      defaultCountry: pipelineConfig.defaultCountry,
    };
  }

  async init() {
    await DiskStorageManager.ensureStorageDirs();
    const headlessEnv = process.env.PLAYWRIGHT_HEADLESS;
    const headless = headlessEnv === undefined ? true : !(headlessEnv === 'false' || headlessEnv === '0');

    // Launch browser with anti-detection arguments
    this.browser = await chromium.launch({
      headless,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-infobars',
        '--disable-dev-shm-usage',
        '--window-size=1366,768',
      ],
    });
    console.log('[Obsidian] Browser launched (headless=' + headless + ')');

    // start worker loop
    this.workerLoop().catch((err) => console.error("Worker loop terminated", err));
  }

  async shutdown() {
    this.shuttingDown = true;
    // wait for workers to drain
    while (this.activeWorkers > 0 || this.taskQueue.length > 0) {
      console.log(`Waiting for ${this.activeWorkers} active workers and ${this.taskQueue.length} queued tasks`);
      await new Promise((r) => setTimeout(r, 500));
    }
    // wait for any in-flight ingestion writes
    try { await this.ingestion.waitForIdle(); } catch (e) {}
    // ensure final status is flushed before closing
    try { await this.writeStatus(); } catch (e) {}
    if (this.browser) await this.browser.close();
  }

  // push a new audit task into the queue (non-blocking)
  pushAuditTask(task: AuditTask) {
    this.taskQueue.push(task);
    // update status file asynchronously
    void this.writeStatusThrottled();
  }

  // worker loop consumes tasks with concurrency limit
  private async workerLoop() {
    while (!this.shuttingDown) {
      if (this.activeWorkers < this.workerConcurrency && this.taskQueue.length > 0) {
        const task = this.taskQueue.shift()!;
        this.activeWorkers++;
        void this.writeStatusThrottled();
        // fire-and-forget but ensure errors are logged
        this.runAuditTask(task)
          .catch((err) => console.error("Audit task error", err))
          .finally(() => {
            this.activeWorkers--;
            void this.writeStatusThrottled();
          });
      } else {
        // avoid tight loop
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  }

   // compact audit worker: headful-friendly extraction for Google Maps place links
   // and simple fetch-based checks for direct site links. Writes verified leads
   // to disk using DiskStorageManager.writeLead.
    private async runAuditTask(task: AuditTask) {
    // Early aggregator block — catches URLs that slipped past dispatch filter
    if (canonicalIsAggregator(task.url)) {
      return;
    }

      const timeoutMs = 15000; // per-task timeout
      const timeout = setTimeout(() => {
        // This timeout is kept for compatibility with the finally block
        // but we primarily use fetchTimeoutMs for actual timeouts
      }, timeoutMs);
      const fetchTimeoutMs = (this.config.auditFetchTimeoutMs ?? 30000);
      const fetchController = new AbortController();
      const fetchTimeout = setTimeout(() => fetchController.abort(), fetchTimeoutMs);

      // Extracted address from Google Maps place card (if applicable)
      let extractedAddress: string | null = null;

     try {
       const niche = (this.config.targetNiche || '').toLowerCase();
       let candidateTarget = task.url; // the URL we'll ultimately fetch for niche check

        // If this looks like a Google Maps place URL, render it headfully to extract
        // the explicit website link from the place detail pane.
        try {
          const urlObj = new URL(task.url);
          const isGoogleMaps = /(^|\.)google\./i.test(urlObj.hostname) || task.url.includes('/maps/');
          if (isGoogleMaps && this.browser) {
            const ctx = await this.browser.newContext({ viewport: { width: 1200, height: 900 } });
            const page = await ctx.newPage();
            try {
              await page.goto(task.url, { waitUntil: 'networkidle', timeout: 15000 }).catch(() => {});
              // small wait to allow dynamic content to render
              await page.waitForTimeout(1500);
              
              // Try to get the website link directly from the place detail pane
              // Google Maps uses a[data-item-id="authority"] for the website link
              let websiteLink = await page.evaluate(() => {
                const authorityLink = document.querySelector('a[data-item-id="authority"]');
                if (authorityLink && authorityLink.href) {
                  return authorityLink.href;
                }
                // Fallback: look for buttons/links containing "Website" in aria-label or text
                const websiteButtons = Array.from(document.querySelectorAll('button, a, div, span'))
                  .filter(el => {
                    const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
                    const textContent = (el.textContent || '').toLowerCase();
                    return ariaLabel.includes('website') || textContent.includes('website');
                  });
                for (const btn of websiteButtons) {
                  // Look for a link inside or near the button
                  const link = btn.querySelector('a[href]') || 
                             (btn.tagName === 'A' && btn.href ? btn : null);
                  if (link && link.href) {
                    return link.href;
                  }
                }
                return null;
              });
              
                if (websiteLink) {
                  // Block aggregator links extracted from Google Maps place cards
                  if (canonicalIsAggregator(websiteLink)) {
                    await DiskStorageManager.appendLog({ ts: Date.now(), event: 'AGGREGATOR_BLOCKED', url: websiteLink, sourceAnchor: task.url });
                    return;
                  }
                  candidateTarget = websiteLink;
                } else {
                 // Fallback to original behavior if specific selector fails
                 // gather http anchors and pick the first external site (not google/maps)
                 const externalHrefs: string[] = await page.evaluate(() => {
                   const outs: string[] = [];
                   Array.from(document.querySelectorAll('a[href^="http"]')).forEach((a) => {
                     try { outs.push((a as HTMLAnchorElement).href); } catch (e) {}
                   });
                   return outs;
                 }).catch(() => []);
                 // prefer non-google hosts
                 const ext = externalHrefs.find(h => !/google\./i.test(h) && !/maps\./i.test(h));
                  if (ext) {
                    if (canonicalIsAggregator(ext)) {
                      await DiskStorageManager.appendLog({ ts: Date.now(), event: 'AGGREGATOR_BLOCKED', url: ext, sourceAnchor: task.url });
                      return;
                    }
                    candidateTarget = ext;
                  }
                 // also try to find links whose visible text includes 'website'
                 if (!ext) {
                   const labelled: string | null = await page.evaluate(() => {
                     const els = Array.from(document.querySelectorAll('a')).filter(a => (a.textContent||'').toLowerCase().includes('website')) as HTMLAnchorElement[];
                     return (els[0] && els[0].href) ? els[0].href : null;
                   }).catch(() => null);
                     if (labelled) {
                       if (canonicalIsAggregator(labelled)) {
                         await DiskStorageManager.appendLog({ ts: Date.now(), event: 'AGGREGATOR_BLOCKED', url: labelled, sourceAnchor: task.url });
                         return;
                       }
                       candidateTarget = labelled;
                     }
                  }
                }
               
               // Extract physical address using multi-layered fallback strategy
               try {
                 // Primary: button[data-item-id="address"]
                 const addressElement = await page.$('button[data-item-id="address"]');
                 if (addressElement) {
                   const addressText = await addressElement.evaluate(el => el.textContent || '');
                   if (addressText && addressText.trim().length > 0) {
                     // Clean up garbled characters from icons/special chars
                     extractedAddress = addressText.replace(/[^\x20-\x7E]/g, '').trim();
                   }
                 }
                 
                 // Secondary: aria-label containing "Address:" or "Located in:"
                 if (!extractedAddress) {
                   const ariaLabelElements = await page.$$('button[aria-label*="Address:"], button[aria-label*="Located in:"]');
                   for (const el of ariaLabelElements) {
                     const ariaLabel = await el.evaluate(el => el.getAttribute('aria-label') || '');
                     if (ariaLabel) {
                       // Extract address from patterns like "Address: 123 Main St, Miami, FL 33101"
                       const addressMatch = ariaLabel.match(/(?:Address:|Located in:)\s*(.+)/i);
                       if (addressMatch && addressMatch[1]) {
                         extractedAddress = addressMatch[1].replace(/[^\x20-\x7E]/g, '').trim();
                         break;
                       }
                     }
                   }
                 }
                 
                 // Tertiary: Heuristic - look for address-like text patterns
                 if (!extractedAddress) {
                   // Look for common address patterns (Miami-specific as requested)
                   const addressPatterns = [
                     /\d+\s+[A-Za-z0-9\s,]+,\s*Miami,\s*FL\s*\d{5}/,
                     /\d+\s+[A-Za-z0-9\s,]+,\s*FL\s*\d{5}/,
                     /\d+\s+[A-Za-z0-9\s]+(?:St|Street|Ave|Avenue|Blvd|Boulevard|Dr|Drive|Ln|Lane|Way|Rd|Road)\s*,?\s*[A-Za-z\s]+\s*,?\s*[A-Z]{2}\s*\d{5}/
                   ];
                   
                   // Get all text content from the page and try to match patterns
                   const pageText = await page.evaluate(() => document.body.innerText || '');
                   for (const pattern of addressPatterns) {
                     const match = pageText.match(pattern);
                     if (match && match[0]) {
                       extractedAddress = match[0].replace(/[^\x20-\x7E]/g, '').trim();
                       break;
                     }
                   }
                   
                   // If still no address, look for elements with address-like classes
                   if (!extractedAddress) {
                     // Try common Google Maps class names for address elements
                     const classSelectors = [
                       '.CsEnBe',  // Common class for address elements
                       '.LrzXr',   // Another potential class
                       'button[data-tooltip*="Address"]',
                       '.section-details'
                     ];
                     
                     for (const selector of classSelectors) {
                       const elements = await page.$$(selector);
                       for (const el of elements) {
                         const text = await el.evaluate(el => el.textContent || '');
                         if (text && text.length > 10 && text.length < 200) {  // Reasonable address length
                           // Check if it looks like an address (has numbers and letters)
                           if (/\d/.test(text) && /[a-zA-Z]/.test(text)) {
                             extractedAddress = text.replace(/[^\x20-\x7E]/g, '').trim();
                             break;
                           }
                         }
                       }
                       if (extractedAddress) break;
                     }
                   }
                 }
               } catch (addrErr) {
                 // Ignore address extraction errors - we'll still have the website and other data
                 console.warn('Address extraction failed:', addrErr.message);
               }
             } finally {
              try { await page.close(); } catch (e) {}
              try { await ctx.close(); } catch (e) {}
            }
          }
        } catch (e) {
          // ignore extraction errors and continue with the original task.url
        }

      // Try a lightweight HTTP fetch first with a realistic User-Agent. If the
      // response is non-OK (403/4xx/5xx) attempt a Playwright-rendered fallback
      // which may bypass simple blocking or JS-driven sites.
      let raw: string | null = null;
      try {
        const resp = await fetch(candidateTarget, {
          signal: fetchController.signal,
          redirect: 'follow',
          headers: {
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36',
            'accept-language': 'en-US,en;q=0.9'
          }
        });
        if (resp && resp.status >= 200 && resp.status < 400) {
          raw = await resp.text();
        } else {
          // record status and fall back to headful rendering if we have a browser
          await DiskStorageManager.appendLog({ ts: Date.now(), status: resp.status, error: 'WEBSITE_AUDIT_FAILED:STATUS', task });
          this.errorCounts['WEBSITE_AUDIT_FAILED:STATUS'] = (this.errorCounts['WEBSITE_AUDIT_FAILED:STATUS'] || 0) + 1;
        }
      } catch (e) {
        // fetch may throw on abort or network errors; we'll try fallback below if appropriate
      } finally {
        clearTimeout(fetchTimeout);
      }

      // Playwright fallback: if raw is still null and we have a browser available,
      // try to render the page and grab the DOM content. This helps when servers
      // block direct HTTP clients but allow real browsers.
      if (!raw && this.browser) {
        let ctx2 = null as any;
        let page2 = null as any;
        try {
          ctx2 = await this.browser.newContext({ viewport: { width: 1200, height: 900 } });
          page2 = await ctx2.newPage();
          await page2.goto(candidateTarget, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
          // small wait for dynamic content
          await page2.waitForTimeout(1000);
          raw = await page2.content();
          await DiskStorageManager.appendLog({ ts: Date.now(), event: 'FETCH_FALLBACK_RENDER', task: { ...task, candidateTarget } });
        } catch (e) {
          try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'FETCH_FALLBACK_FAILED', task: { ...task, candidateTarget }, error: String(e) }); } catch (ee) {}
        } finally {
          try { if (page2) await page2.close(); } catch (e) {}
          try { if (ctx2) await ctx2.close(); } catch (e) {}
        }
      }

      if (!raw) {
        // nothing we could fetch or render — leave a record and bail out
        await DiskStorageManager.appendLog({ ts: Date.now(), error: 'WEBSITE_AUDIT_FAILED:UNREACHABLE', task });
        this.errorCounts['WEBSITE_AUDIT_FAILED:UNREACHABLE'] = (this.errorCounts['WEBSITE_AUDIT_FAILED:UNREACHABLE'] || 0) + 1;
        return;
      }
      const snippet = raw.slice(0, 20000);
      const lower = snippet.toLowerCase();
      // Broad niche matching: accept the exact niche OR related terms
      const nicheTerms: Record<string, string[]> = {
        'hair salon': ['hair', 'salon', 'barber', 'grooming', 'stylist', 'beauty', 'hairdresser'],
        'barber': ['barber', 'hair', 'grooming', 'shave'],
        'dentist': ['dental', 'dentist', 'teeth', 'oral'],
        'restaurant': ['restaurant', 'dining', 'food', 'menu', 'cuisine'],
        'gym': ['gym', 'fitness', 'workout', 'exercise'],
        'clothing boutique': ['boutique', 'fashion', 'clothing', 'apparel', 'wear', 'style', 'dress', 'shop'],
      };
      const keywords = nicheTerms[niche] || [niche];
      const passesNiche = niche ? keywords.some(kw => lower.includes(kw)) : true;
      if (!passesNiche) {
        await DiskStorageManager.appendLog({ ts: Date.now(), error: 'WEBSITE_AUDIT_FAILED:NICHE_MISMATCH', task });
        this.errorCounts['WEBSITE_AUDIT_FAILED:NICHE_MISMATCH'] = (this.errorCounts['WEBSITE_AUDIT_FAILED:NICHE_MISMATCH'] || 0) + 1;
        return;
      }

      // lightweight detail extraction
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(snippet);
      const name = titleMatch ? titleMatch[1].trim() : null;
      const phoneMatch = snippet.match(/(?:\+?\d{1,4}[\s-.]?)?\(?\d{2,4}\)?[\s-.]?\d{3,4}[\s-.]?\d{3,4}/);
      const phone = phoneMatch ? phoneMatch[0] : null;

      // Opportunity detection: flag sites missing a Meta (Facebook) Pixel or lacking
      // a responsive/mobile viewport meta tag. Marketing agencies pay a premium
      // for leads that are immediately actionable (no pixel, non-mobile-friendly).
      const hasMetaPixel = /fbq\(|fbevents\.js|facebook\.com\/tr|connect\.facebook\.net/i.test(raw);
      const hasViewportMeta = /<meta\s+name=["']viewport["']/i.test(raw);
      const opportunity = (!hasMetaPixel || !hasViewportMeta);

       // Final aggregator check before writing lead
       if (canonicalIsAggregator(candidateTarget)) {
         await DiskStorageManager.appendLog({ ts: Date.now(), event: 'AGGREGATOR_BLOCKED', url: candidateTarget });
         return;
       }

      const lead: Lead = {
        url: candidateTarget,
        scrapedAt: new Date().toISOString(),
        sourceCoordinate: task.coord,
        name,
        phone,
        address: extractedAddress,
        metadata: {
          rawAnchor: task.rawAnchor,
          opportunity: opportunity,
          missingMetaPixel: !hasMetaPixel,
          missingViewportMeta: !hasViewportMeta
        }
      };

      // Submit the candidate lead to the centralized ingestion router
      try {
        const wrote = await this.ingestion.ingest(lead);
        if (wrote) {
          this.successCount++;
          await this.writeStatusThrottled();
          console.log(`Audit worker handed lead to ingest: ${candidateTarget}`);
        }
      } catch (e) {
        // log ingestion errors but don't fail the worker
        await DiskStorageManager.appendLog({ ts: Date.now(), event: 'INGESTION_EXCEPTION', error: String(e), url: candidateTarget });
      }
    } catch (err) {
      const errMsg = String(err);
      if ((err as any).name === 'AbortError' || errMsg.includes('The operation was aborted')) {
        await DiskStorageManager.appendLog({ ts: Date.now(), error: 'WEBSITE_AUDIT_FAILED:TIMEOUT', task });
        this.errorCounts['WEBSITE_AUDIT_FAILED:TIMEOUT'] = (this.errorCounts['WEBSITE_AUDIT_FAILED:TIMEOUT'] || 0) + 1;
      } else {
        console.error('runAuditTask failed', err);
        await DiskStorageManager.appendLog({ ts: Date.now(), error: errMsg, task });
        const key = `ERROR:${errMsg.slice(0,60)}`;
        this.errorCounts[key] = (this.errorCounts[key] || 0) + 1;
      }
      await this.writeStatusThrottled();
    } finally {
      clearTimeout(timeout);
    }
  }

  async run() {
    if (!this.browser) throw new Error("Browser not initialized");
    // Optional run-time lead target (stop after this many unique leads written).
    const leadTarget = process.env.LEAD_TARGET ? Number(process.env.LEAD_TARGET) : undefined;
    // Build a resume set by reading previously appended logs. We treat a
    // coordinate as "processed" if a COORD_ANCHORS event exists for it in
    // storage/datasets/default/logs.jsonl. This allows repeated short-lived
    // runs (as done by the PowerShell loop) to continue where the last run
    // left off instead of restarting at the first coordinate.
    const processedCoords = new Set<string>();
    try {
      const logsPath = path.join(process.cwd(), 'storage', 'datasets', 'default', 'logs.jsonl');
      if (fs.existsSync(logsPath)) {
        const raw = fs.readFileSync(logsPath, 'utf8');
        if (raw && raw.length) {
          for (const line of raw.split(/\r?\n/)) {
            if (!line) continue;
            try {
              const obj = JSON.parse(line);
              if (obj && obj.event === 'COORD_ANCHORS' && obj.coord && typeof obj.coord.lat === 'number' && typeof obj.coord.lng === 'number') {
                processedCoords.add(`${Number(obj.coord.lat).toFixed(6)},${Number(obj.coord.lng).toFixed(6)}`);
              }
            } catch (e) {
              // ignore malformed log lines
            }
          }
        }
      }
    } catch (e) {
      console.warn('Failed to read logs.jsonl for resume; continuing without skip:', (e as Error).message || e);
    }
    // Select traversal implementation based on env toggle
    const grid = (this.useLegacy ? LegacyTraversal.generateGrid : generateGrid)(this.config.boundingBox, this.config.stepMeters || 150);

    // Controlled sweep: allow an optional override to limit coordinates processed
    const limit = (process.env.SWEEP_LIMIT && Number(process.env.SWEEP_LIMIT)) || undefined;
    let seen = 0;
    for (const coord of grid) {
      // Skip coordinates already processed in previous runs
      try {
        const key = `${Number(coord.lat).toFixed(6)},${Number(coord.lng).toFixed(6)}`;
        if (processedCoords.has(key)) {
          console.log(`Skipping previously processed coordinate ${coord.lat},${coord.lng}`);
          continue;
        }
      } catch (e) {
        // if something goes wrong with normalization, proceed with the coord
      }
      if (limit !== undefined && seen >= limit) break;
      seen++;
      this.totalCoordinatesProcessed++;
      console.log(`Processing coordinate ${coord.lat},${coord.lng}`);
      const context = await this.browser!.newContext({
        viewport: { width: 1366, height: 768 },
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        locale: 'en-GB',
        timezoneId: 'Europe/London',
        permissions: ['geolocation'],
        geolocation: { latitude: coord.lat, longitude: coord.lng },
        colorScheme: 'light',
        deviceScaleFactor: 1,
        hasTouch: false,
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();

      // Apply stealth patches to remove automation fingerprints
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
        Object.defineProperty(navigator, 'languages', { get: () => ['en-GB', 'en-US', 'en'] });
        (window as any).chrome = { runtime: {}, loadTimes: () => ({}), csi: () => ({}) };
      });

      const onTimeout = async () => {
        // capture a debug snapshot (screenshot + HTML) to help diagnose why anchors are missing
        try {
          const debugDir = path.resolve(process.cwd(), 'storage', 'datasets', 'default', 'debug');
          await mkdir(debugDir, { recursive: true });
          const ts = Date.now();
          const png = path.join(debugDir, `timeout_${ts}.png`);
          const htmlFile = path.join(debugDir, `timeout_${ts}.html`);
          try { await page.screenshot({ path: png, fullPage: true }); } catch (e) { /* ignore */ }
          try {
            const content = await page.content();
            await writeFile(htmlFile, content.slice(0, 20000), 'utf8');
          } catch (e) { /* ignore */ }
          await DiskStorageManager.appendLog({ ts: Date.now(), event: 'DEBUG_TIMEOUT_SNAPSHOT', coord, files: [png, htmlFile] });
        } catch (e) {
          // ignore snapshot failures
        }
        // ensure page/context are closed on timeout
        try {
          await page.close();
        } catch (e) {}
        try {
          await context.close();
        } catch (e) {}
        await DiskStorageManager.appendLog({ ts: Date.now(), error: "TIMEOUT_EXCEEDED", coord });
      };

      try {
        const runCoord = this.useLegacy ? LegacyTraversal.runCoordinateWithTimeout : runCoordinateWithTimeout;
        const anchors = await runCoord(
          page,
          coord,
          this.config.perCoordinateTimeoutMs ?? 60000,
          { zoom: this.config.zoom ?? 18, query: this.config.targetNiche },
          onTimeout
        );

        // dedupe anchors and push triaged tasks immediately (non-blocking)
        const dedup = Array.from(new Set(anchors));
        // diagnostic: log the number of anchors found for this coordinate (sample up to 5)
        try {
          await DiskStorageManager.appendLog({ ts: Date.now(), event: 'COORD_ANCHORS', coord, anchorsFound: dedup.length, sample: dedup.slice(0,5) });
        } catch (e) { /* ignore logging errors */ }
        await this.writeStatusThrottled();
        for (const rawHref of dedup) {
          const tri = passesTriage(rawHref);
          if (!tri.ok || !tri.url) continue;

          // Workers are dumb: immediately push AuditTask with original URL.
          // The centralized IngestionRouter will decide uniqueness and perform writes.
          this.pushAuditTask({ url: tri.url, coord, rawAnchor: rawHref });
        }
        // If a lead target was requested, check whether we've reached it and
        // stop the traversal early. We consult the ingestion router stats so
        // the log-based telemetry remains authoritative.
        try {
          if (leadTarget && this.ingestion.getStats().writtenDomains >= leadTarget) {
            console.log(`Lead target ${leadTarget} reached; stopping traversal`);
            break;
          }
        } catch (e) { /* ignore */ }
      } catch (err) {
        console.error("Coordinate processing failed", err);
        await DiskStorageManager.appendLog({ ts: Date.now(), error: String(err), coord });
        this.errorCounts[String(err).slice(0,60)] = (this.errorCounts[String(err).slice(0,60)] || 0) + 1;
        await this.writeStatusThrottled();
      } finally {
        try {
          await page.close();
        } catch (e) {}
        try {
          await context.close();
        } catch (e) {}
      }
    }

    // After traversal completes, wait for workers to finish
    console.log("Grid traversal complete — waiting for workers to finish");
    while (this.activeWorkers > 0 || this.taskQueue.length > 0) {
      console.log(`Waiting for ${this.activeWorkers} active workers and ${this.taskQueue.length} queued tasks`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // expose a lightweight status object for monitoring
  getStatus() {
    const ingestionStats = this.ingestion.getStats();
    return {
      // Top-level uniqueLeadsWritten mirrors ingestion.writtenDomains so the
      // dashboard and any external monitors have a single canonical field.
      uniqueLeadsWritten: ingestionStats.writtenDomains,
      // Expose whether the legacy traversal is enabled (set from env at startup)
      useLegacy: this.useLegacy,
      timestamp: new Date().toISOString(),
      status: this.shuttingDown ? 'SHUTTING_DOWN' : 'PROCESSING',
      metrics: {
        totalCoordinates: 0, // TODO: populate if you track total grid size upstream
        processedCoordinates: this.totalCoordinatesProcessed,
        rawAnchorsFound: 0, // this would require aggregating COORD_ANCHORS events
        ingestion: {
          uniqueLeadsWritten: ingestionStats.writtenDomains,
          pendingWrites: ingestionStats.pendingWrites,
          aggregatorsBlocked: ingestionStats.errorCounts?.AGGREGATOR_BLOCKED || 0
        }
      },
      activeWorkers: this.activeWorkers,
      queuedTasks: this.taskQueue.length,
      successCount: this.successCount,
      errorCounts: this.errorCounts,
    };
  }

  private async writeStatus(): Promise<void> {
    const status = this.getStatus();
    try {
      // ensure dataset dirs exist (defensive) then write atomically: write to temp file then rename
      await DiskStorageManager.ensureStorageDirs();
      const tmp = STATUS_FILE + ".tmp";
      await writeFile(tmp, JSON.stringify(status), { encoding: "utf-8" });
      await rename(tmp, STATUS_FILE);
    } catch (e) {
      // swallow errors to avoid taking down the pipeline
      console.error("Failed to write status.json", e);
    }
  }

  private async writeStatusThrottled(): Promise<void> {
    const now = Date.now();
    const delta = now - this.lastStatusWrite;
    if (delta >= this.statusMinIntervalMs) {
      this.lastStatusWrite = now;
      await this.writeStatus();
      return;
    }
    if (this.pendingStatusTimer) return;
    const wait = this.statusMinIntervalMs - delta;
    this.pendingStatusTimer = setTimeout(async () => {
      this.pendingStatusTimer = null;
      this.lastStatusWrite = Date.now();
      await this.writeStatus();
    }, wait) as unknown as NodeJS.Timeout;
  }
}

export default PipelineCoordinator;
