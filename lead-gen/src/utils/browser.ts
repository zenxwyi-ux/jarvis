/**
 * Shared browser/scraping utilities for Playwright-based traversal.
 */

import type { Page } from 'playwright';
import { dismissConsentOverlays } from './stealth';

/**
 * Dismiss common consent/cookie overlays that block Google Maps UI.
 * Shared between MapGridTraversal and LegacyGridTraversal.
 * Delegates to the enhanced stealth consent handler with EU/UK support.
 */
export async function dismissOverlays(page: Page): Promise<void> {
  await dismissConsentOverlays(page);
}
