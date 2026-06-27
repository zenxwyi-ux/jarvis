/**
 * Stealth browser launch configuration for Google Maps scraping.
 * Applies anti-detection measures to avoid bot fingerprinting.
 */
import { chromium, Browser, BrowserContext } from 'playwright';
import path from 'path';

const USER_DATA_DIR = path.resolve(process.cwd(), 'storage', '.browser-profile');

/**
 * Launch a stealth Chromium browser with anti-detection flags.
 * Uses a persistent context to maintain cookies/state across runs.
 */
export async function launchStealthBrowser(options?: {
  headless?: boolean;
}): Promise<{ browser: Browser; context: BrowserContext }> {
  const headless = options?.headless ?? true;

  // Anti-detection launch arguments
  const args = [
    '--disable-blink-features=AutomationControlled',
    '--disable-features=IsolateOrigins,site-per-process',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-infobars',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-extensions',
    '--disable-translate',
    '--metrics-recording-only',
    '--safebrowsing-disable-auto-update',
    '--disable-dev-shm-usage',
    '--window-size=1366,768',
  ];

  // Use persistent context to preserve cookies/state and appear more human
  const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless,
    args,
    viewport: { width: 1366, height: 768 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    permissions: ['geolocation'],
    geolocation: { latitude: 51.505, longitude: -0.13 },
    // Emulate a real screen color depth
    colorScheme: 'light',
    deviceScaleFactor: 1,
    hasTouch: false,
    // Ignore HTTPS errors for sites with expired certs
    ignoreHTTPSErrors: true,
  });

  // Apply stealth patches to all new pages
  context.on('page', async (page) => {
    await applyStealthPatches(page);
  });

  // Patch existing pages
  for (const page of context.pages()) {
    await applyStealthPatches(page);
  }

  // Get the browser instance from the context
  const browser = context.browser()!;

  return { browser, context };
}

/**
 * Apply stealth patches to a page to remove automation fingerprints.
 */
async function applyStealthPatches(page: import('playwright').Page): Promise<void> {
  try {
    // Use addInitScript to inject stealth code before any page scripts run
    await page.addInitScript(() => {
      // Remove webdriver flag
      Object.defineProperty(navigator, 'webdriver', {
        get: () => false,
      });

      // Override plugins to appear non-headless
      Object.defineProperty(navigator, 'plugins', {
        get: () => [
          { name: 'Chrome PDF Viewer', filename: 'internal-pdf-viewer' },
          { name: 'Chromium PDF Viewer', filename: 'internal-pdf-viewer' },
          { name: 'Microsoft Edge PDF Viewer', filename: 'internal-pdf-viewer' },
          { name: 'PDF Viewer', filename: 'internal-pdf-viewer' },
          { name: 'WebKit built-in PDF', filename: 'internal-pdf-viewer' },
        ],
      });

      // Override languages
      Object.defineProperty(navigator, 'languages', {
        get: () => ['en-GB', 'en-US', 'en'],
      });

      // Override chrome runtime
      (window as any).chrome = {
        runtime: {},
        loadTimes: function () { return {}; },
        csi: function () { return {}; },
      };

      // Remove automation-related properties
      try {
        delete (navigator as any).__proto__.webdriver;
      } catch (e) {}
    });
  } catch (e) {
    // Page may have navigated or been closed
  }
}

/**
 * Dismiss consent overlays and wait for the page to settle.
 * Enhanced version with EU/UK-specific selectors.
 */
export async function dismissConsentOverlays(page: import('playwright').Page): Promise<void> {
  // First pass: try known selectors via Playwright (more reliable than evaluate)
  const consentSelectors = [
    '#L2AGLb',                           // EU "Accept all" button (direct ID)
    '#introAgreeButton',                  // Older consent button
    'button[aria-label="Accept all"]',    // EU consent
    'button[aria-label="Accept All"]',    // EU consent (alt casing)
    'button[aria-label="Agree"]',         // Alternative
    'button[aria-label="I agree"]',       // Alternative
    'button[aria-label="Accept the use of cookies and other data for the purposes described"]',
    'form[action*="consent.google.com"] button',  // Consent form buttons
    'div[role="dialog"] button:first-child',       // First button in any dialog
    'button:has-text("Accept all")',       // Text-based
    'button:has-text("Accept All")',       // Text-based (alt)
    'button:has-text("I agree")',          // Text-based
    'button:has-text("Agree")',            // Text-based
    'button:has-text("Reject all")',       // Some EU variants require reject
    'a:has-text("Accept all")',            // Sometimes it's an anchor
  ];

  for (const selector of consentSelectors) {
    try {
      const button = await page.$(selector);
      if (button) {
        const isVisible = await button.isVisible().catch(() => false);
        if (isVisible) {
          console.log(`[Stealth] Consent overlay detected. Bypassing via: ${selector}`);
          await button.click();
          await page.waitForTimeout(1500);
          // Verify overlay is gone
          const stillVisible = await button.isVisible().catch(() => false);
          if (!stillVisible) return;
        }
      }
    } catch (e) {
      // Selector not found or not clickable
    }
  }

  // Second pass: text pattern matching via page.evaluate
  try {
    await page.evaluate(() => {
      const patterns = [
        /before you continue/i,
        /accept all/i,
        /i agree/i,
        /i accept/i,
        /agree to.*cookies/i,
        /continue to google maps/i,
        /yes,? i agree/i,
        /accept the use/i,
        /reject all/i,
      ];
      const buttons = Array.from(document.querySelectorAll('button, a, div[role="button"]')) as HTMLElement[];
      for (const b of buttons) {
        const txt = (b.textContent || '').trim();
        if (!txt || txt.length > 100) continue;
        for (const p of patterns) {
          try {
            if (p.test(txt) && b.offsetParent !== null) {
              b.click();
              return;
            }
          } catch (e) { /* ignore */ }
        }
      }
    });
    await page.waitForTimeout(800);
  } catch (e) {
    // ignore
  }

  // Third pass: check for iframe-embedded consent (some regions use this)
  try {
    const frames = page.frames();
    for (const frame of frames) {
      if (frame === page.mainFrame()) continue;
      const url = frame.url();
      if (url.includes('consent') || url.includes('cookie')) {
        const btn = await frame.$('button[aria-label*="Accept"], button:has-text("Accept")');
        if (btn) {
          await btn.click();
          await page.waitForTimeout(1000);
          return;
        }
      }
    }
  } catch (e) {
    // ignore frame access errors
  }
}
