from __future__ import annotations

import asyncio
import logging
import os
from typing import AsyncIterator
from urllib.parse import quote

from playwright.async_api import Browser, Playwright, async_playwright

from obsidian.models import DiscoveredLead

logger = logging.getLogger(__name__)

# Mac UA — less scrutinised than Windows Chrome by bot-detection heuristics
_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

_MAPS_BASE = "https://www.google.com/maps/search/"

# OBSIDIAN_HEADLESS=0 → show the browser window for debugging
# OBSIDIAN_HEADLESS=1 (default) → headless for production
_HEADLESS: bool = os.environ.get("OBSIDIAN_HEADLESS", "1") != "0"

_BROWSER_ARGS = [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-dev-shm-usage",
    "--disable-infobars",
    "--disable-extensions",
    "--disable-popup-blocking",
    "--ignore-certificate-errors",
    "--lang=en-US",
    "--window-size=1366,768",
]

# Injected into every page before any script runs
_STEALTH_JS = """
    Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
    Object.defineProperty(navigator, 'plugins', {get: () => [1, 2, 3, 4, 5]});
    Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
    window.chrome = {runtime: {}};
"""

_EXTRA_HEADERS = {
    "Accept-Language": "en-US,en;q=0.9",
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;"
        "q=0.9,image/avif,image/webp,*/*;q=0.8"
    ),
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
}

_CONSENT_LABELS = ["Accept all", "Agree", "I agree", "Accept", "Tout accepter"]

# Detail panel — aria-label/role based: stable across GMB layout changes
_NAME_SELS = ["h1", "h1[class]", "[role='main'] h1"]
_WEBSITE_SELS = [
    "a[data-item-id='authority']",
    "a[aria-label*='website' i]",
    "a[aria-label*='Website' i]",
    "div[data-item-id='authority'] a",
]


class GMBScraper:
    """
    Stealth Google Maps scraper.
    Owns its own Playwright browser with anti-detection args — separate from
    the audit crawler so fingerprints don't cross-contaminate.
    """

    def __init__(self) -> None:
        self._playwright: Playwright | None = None
        self._browser: Browser | None = None

    async def start(self) -> None:
        self._playwright = await async_playwright().start()
        self._browser = await self._playwright.chromium.launch(
            headless=_HEADLESS,
            args=_BROWSER_ARGS,
        )
        mode = "headless" if _HEADLESS else "VISIBLE (debug mode)"
        logger.info("[GMB] Browser started — %s", mode)
        print(f"[GMB] Browser started — {mode}")

    async def stop(self) -> None:
        if self._browser:
            await self._browser.close()
        if self._playwright:
            await self._playwright.stop()

    async def harvest(
        self,
        niche: str,
        city: str,
        max_results: int = 20,
    ) -> AsyncIterator[DiscoveredLead]:
        if not self._browser:
            raise RuntimeError("Call GMBScraper.start() first.")

        query = f"{niche} {city}"
        search_url = _MAPS_BASE + quote(query)
        print(f"[GMB] Searching: {query!r}  →  {search_url}")

        context = await self._browser.new_context(
            user_agent=_UA,
            viewport={"width": 1366, "height": 768},
            locale="en-US",
            timezone_id="America/New_York",
            extra_http_headers=_EXTRA_HEADERS,
        )
        await context.add_init_script(_STEALTH_JS)
        page = await context.new_page()

        try:
            print("[GMB] Navigating to Maps…")
            await page.goto(search_url, timeout=30_000, wait_until="domcontentloaded")
            await _dismiss_consent(page)

            # Wait for the results feed using role selector — immune to class renames
            print("[GMB] Waiting for results feed…")
            try:
                feed = await page.wait_for_selector(
                    'div[role="feed"]', timeout=20_000
                )
            except Exception:
                print("[GMB] ✗ Feed not found — blocked or no results")
                logger.warning("[GMB] Feed not found. Possible CAPTCHA or zero results.")
                return

            if not feed:
                return

            print("[GMB] Feed found. Harvesting…")
            visited: set[str] = set()
            delivered = 0
            idle_rounds = 0

            while delivered < max_results and idle_rounds < 18:
                # Primary: aria-label on the listing anchor
                # Fallback: any anchor whose href contains /maps/place/
                all_links = await page.query_selector_all(
                    'div[role="feed"] a[href*="/maps/place/"]'
                )

                fresh = []
                for a in all_links:
                    href = await a.get_attribute("href") or ""
                    if href and href not in visited:
                        fresh.append((a, href))

                if not fresh:
                    idle_rounds += 1
                    print(f"[GMB] Scrolling feed (idle_rounds={idle_rounds})…")
                    # Scroll the feed element — not the page body
                    await feed.evaluate("el => el.scrollBy(0, 900)")
                    await asyncio.sleep(1.6)
                    continue

                idle_rounds = 0

                for link, href in fresh:
                    if delivered >= max_results:
                        break
                    visited.add(href)

                    lead = await self._extract_detail(page, link, href)
                    if lead:
                        delivered += 1
                        print(f"[GMB] ✓ [{delivered}] {lead.business_name} | {lead.website}")
                        yield lead

                # Scroll after each processed batch
                await feed.evaluate("el => el.scrollBy(0, 900)")
                await asyncio.sleep(1.2)

            print(f"[GMB] Harvest complete — {delivered} leads.")

        except Exception as exc:
            logger.error("[GMB] Fatal harvest error: %s", exc)
            print(f"[GMB] ✗ Fatal: {exc}")
        finally:
            await page.close()
            await context.close()

    async def _extract_detail(self, page, link, maps_url: str) -> DiscoveredLead | None:
        try:
            await link.scroll_into_view_if_needed()
            await link.click()
            # Wait for detail panel — h1 appearing signals the panel is ready
            try:
                await page.wait_for_selector("h1", timeout=5_000)
            except Exception:
                await asyncio.sleep(2.0)

            # Business name — aria-label fallback if h1 is empty
            name = await _first_text(page, _NAME_SELS)
            if not name:
                aria = await link.get_attribute("aria-label") or ""
                name = aria.split("·")[0].split(",")[0].strip()

            # Website link
            website = await _first_href(page, _WEBSITE_SELS)

            # Phone — GMB puts the number directly in the button aria-label
            phone = await _phone_from_aria(page)

            # Normalise website
            if website:
                # Strip Google redirect wrapper if present
                if "google.com/url" in website:
                    from urllib.parse import parse_qs, urlparse
                    qs = parse_qs(urlparse(website).query)
                    website = (qs.get("q") or qs.get("url") or [""])[0]
                # Drop tracking params
                if "?" in website:
                    website = website.split("?")[0]
                website = website.rstrip("/")

            if not name or not website:
                return None

            return DiscoveredLead(
                business_name=name.strip()[:80],
                website=website,
                phone=phone,
                maps_url=maps_url,
            )

        except Exception as exc:
            logger.debug("[GMB] _extract_detail: %s", exc)
            return None


# ── Helpers ──────────────────────────────────────────────────────────────────

async def _dismiss_consent(page) -> None:
    for label in _CONSENT_LABELS:
        try:
            await page.click(f'button:has-text("{label}")', timeout=2_500)
            await asyncio.sleep(0.6)
            print(f"[GMB] Dismissed consent: {label!r}")
            break
        except Exception:
            pass


async def _first_text(page, selectors: list[str]) -> str:
    for sel in selectors:
        try:
            el = await page.query_selector(sel)
            if el:
                text = (await el.inner_text()).strip()
                if text:
                    return text
        except Exception:
            continue
    return ""


async def _first_href(page, selectors: list[str]) -> str:
    for sel in selectors:
        try:
            el = await page.query_selector(sel)
            if el:
                href = (await el.get_attribute("href") or "").strip()
                # Reject Google's own domains
                if href and "google." not in href and href.startswith("http"):
                    return href
        except Exception:
            continue
    return ""


async def _phone_from_aria(page) -> str:
    # 2026 GMB layout stores phone in button aria-label: "Phone: (305) 555-1234"
    for selector in [
        'button[aria-label^="Phone:"]',
        'button[data-item-id^="phone"]',
        'button[aria-label*="phone" i]',
    ]:
        try:
            btn = await page.query_selector(selector)
            if btn:
                aria = await btn.get_attribute("aria-label") or ""
                phone = aria.replace("Phone:", "").replace("phone:", "").strip()
                if phone:
                    return phone[:20]
        except Exception:
            continue
    return ""
