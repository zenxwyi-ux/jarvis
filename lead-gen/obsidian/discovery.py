"""
obsidian/discovery.py
────────────────────────────────────────────────────────────────────────────────
Multi-Engine Lead Discovery with Automatic Failover

Engine priority (highest confidence → lowest):
  1. google_maps  — logged-in Google Maps  (structured: name / phone / website)
  2. brave        — Brave Search SERP
  3. bing         — Bing Search SERP
  4. duckduckgo   — DuckDuckGo HTML SERP   (most tolerant of automation)

On CAPTCHA / block wall
  • detect_block() resolves in < 200 ms
  • SearchEngineBlocked is raised immediately — NO manual-solve wait
  • EngineManager.pivot() activates the next un-cooled engine
  • Exact same query retried without interrupting the async generator caller
  • Flagged engines cool down for 15 minutes before re-entering rotation
"""

from __future__ import annotations

import asyncio
import logging
import os
import random
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import AsyncIterator, Callable
from urllib.parse import parse_qs, quote, urlparse

from playwright.async_api import BrowserContext, Page, Playwright, async_playwright

from obsidian.models import DiscoveredLead

logger = logging.getLogger(__name__)

# ── Constants ─────────────────────────────────────────────────────────────────

_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

_MAPS_BASE = "https://www.google.com/maps/search/"
_USER_DATA_DIR = Path(__file__).parent / "user_data"
_HEADLESS: bool = os.environ.get("OBSIDIAN_HEADLESS", "1") != "0"
_FIRST_RUN: bool = not (_USER_DATA_DIR / "Default" / "Cookies").exists()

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

# Full fingerprint suppression — applied to every page via context.add_init_script()
_STEALTH_JS = """
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
Object.defineProperty(navigator, 'plugins', {
  get: () => {
    const arr = [
      { name: 'Chrome PDF Plugin',  filename: 'internal-pdf-viewer',            description: 'Portable Document Format' },
      { name: 'Chrome PDF Viewer',  filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
      { name: 'Native Client',      filename: 'internal-nacl-plugin',            description: '' },
    ];
    arr.item = i => arr[i];
    arr.namedItem = n => arr.find(p => p.name === n) || null;
    Object.setPrototypeOf(arr, PluginArray.prototype);
    return arr;
  }
});
window.chrome = { runtime: {}, loadTimes: function(){}, csi: function(){}, app: {} };
const _origQuery = window.navigator.permissions.query.bind(navigator.permissions);
window.navigator.permissions.query = params =>
  params.name === 'notifications'
    ? Promise.resolve({ state: Notification.permission })
    : _origQuery(params);
Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
const _getParam = WebGLRenderingContext.prototype.getParameter;
WebGLRenderingContext.prototype.getParameter = function(param) {
  if (param === 37445) return 'Intel Inc.';
  if (param === 37446) return 'Intel Iris OpenGL Engine';
  return _getParam.call(this, param);
};
Object.defineProperty(window, 'outerWidth',  { get: () => window.innerWidth });
Object.defineProperty(window, 'outerHeight', { get: () => window.innerHeight + 85 });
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

# GMB Maps detail-panel selectors
_NAME_SELS = ["h1", "h1[class]", "[role='main'] h1"]
_WEBSITE_SELS = [
    "a[data-item-id='authority']",
    "a[aria-label*='website' i]",
    "a[aria-label*='Website' i]",
    "div[data-item-id='authority'] a",
]

# Block detection signals
_BLOCK_TITLES: frozenset[str] = frozenset(
    [
        "unusual traffic",
        "captcha",
        "are you a robot",
        "verify you're human",
        "recaptcha",
        "access denied",
    ]
)
_BLOCK_SELECTOR = (
    "#captcha-container, #recaptcha, .g-recaptcha, "
    "iframe[src*='recaptcha'], [id*='captcha' i]"
)

# Google auth cookie names — presence of any one = signed in
_GOOGLE_SESSION_COOKIES = {"SID", "SSID", "__Secure-1PSID", "HSID", "APISID", "SAPISID"}

# ── Deep social extraction ────────────────────────────────────────────────────

MAX_PAGES = 5  # maximum SERP pages to walk before stopping

_SOCIAL_DOMAINS: frozenset[str] = frozenset(
    [
        "instagram.com",
        "x.com",
        "twitter.com",
        "linkedin.com",
        "tiktok.com",
        "facebook.com",
    ]
)

# Engine-specific "Next page" selectors — most-reliable first
_NEXT_PAGE_SELS: dict[str, list[str]] = {
    "google_maps": [],
    "brave": ["a.pagination__next", "button.pagination__next", "a[rel='next']"],
    "bing": ["a.sb_pagN", ".b_pag a.sb_pagN", "a[title='Next page']"],
    "duckduckgo": ["input.btn--alt[type='submit']", "a.btn--alt", "button.btn--alt"],
}

# Per-platform selectors that point to the external website link inside a bio.
# Ordered: most stable / precise selector first.
_PROFILE_BIO_SELS: dict[str, list[str]] = {
    "instagram.com": [
        "header a[href*='://'][rel*='nofollow']",  # canonical bio link
        "a[href*='linktr.ee'], a[href*='beacons.ai']",  # common link-in-bio tools
        "header section a[href^='http']:not([href*='instagram'])",
        "div._aa_c a[href^='http']",  # 2024 layout
        "a[href^='https://l.instagram.com/?u=']",  # IG redirect wrapper
    ],
    "x.com": [
        "a[data-testid='UserUrl']",
        "div[data-testid='UserProfileHeader_Items'] a[href^='http']",
        "a[href*='://'][data-focusable='true']",
    ],
    "twitter.com": [
        "a[data-testid='UserUrl']",
        "div[data-testid='UserProfileHeader_Items'] a[href^='http']",
    ],
    "linkedin.com": [
        "a.link-without-visited-state[href*='://']:not([href*='linkedin'])",
        "div.org-top-card a[href^='http']:not([href*='linkedin'])",
        "section.top-card a[href^='http']:not([href*='linkedin'])",
    ],
}


# GMB side-panel category selectors (stable aria/role selectors preferred)
_CATEGORY_SELS: list[str] = [
    "button.DkEaL",
    "div[role='main'] button[jsaction*='category']",
    "span[data-attrid='category']",
    "div.skqShb button",
]

# GMB panel close / back-button selectors — tried in order
_BACK_BTN_SELS: list[str] = [
    "button[aria-label='Back']",
    "button[aria-label='Close']",
    "button[data-value='Back']",
    "button[jsaction*='pane.back']",
    "button[jsaction*='closeButton']",
]

# ── Engine Registry ────────────────────────────────────────────────────────────


@dataclass
class EngineSpec:
    """Describes one search provider and its SERP CSS selectors."""

    name: str
    search_url_fn: Callable[[str], str]
    sel_container: str | None = None  # None → use the GMB Maps-specific path
    sel_title: str | None = None
    sel_link: str | None = None
    sel_snippet: str | None = None
    is_maps: bool = False


_ENGINES: list[EngineSpec] = [
    EngineSpec(
        name="google_maps",
        search_url_fn=lambda q: _MAPS_BASE + quote(q),
        is_maps=True,
    ),
    EngineSpec(
        name="brave",
        search_url_fn=lambda q: (
            f"https://search.brave.com/search?q={quote(q)}&source=web"
        ),
        sel_container="div.snippet",
        sel_title="a.result-header",
        sel_link="a.result-header",
        sel_snippet="p.snippet-description",
    ),
    EngineSpec(
        name="bing",
        search_url_fn=lambda q: f"https://www.bing.com/search?q={quote(q)}",
        sel_container="li.b_algo",
        sel_title="h2 a",
        sel_link="h2 a",
        sel_snippet=".b_caption p",
    ),
    EngineSpec(
        # HTML endpoint — far more scrape-friendly than the JS-rendered version
        name="duckduckgo",
        search_url_fn=lambda q: f"https://html.duckduckgo.com/html/?q={quote(q)}",
        sel_container="article.element, .result",  # user spec + fallback
        sel_title="div.result__title, .result__title a",
        sel_link=".result__title a, h2 a",
        sel_snippet=".result__snippet",
    ),
]


# ── Exception ─────────────────────────────────────────────────────────────────


class SearchEngineBlocked(Exception):
    """
    Raised the instant a CAPTCHA or bot-wall is detected.
    The caller must NOT wait for a manual solve — pivot immediately.
    """

    def __init__(self, engine: str) -> None:
        super().__init__(f"[{engine}] CAPTCHA / block detected — pivoting")
        self.engine = engine


# ── EngineManager ─────────────────────────────────────────────────────────────


class EngineManager:
    """
    Prioritized, cooldown-aware search engine selector.

    Usage:
        mgr = EngineManager()
        engine = mgr.active          # current best engine
        mgr.pivot()                  # block current, advance to next
        mgr.reset()                  # restore primary if cooldown expired
        mgr.status()                 # full state dict for dashboard
    """

    _COOLDOWN = 900.0  # 15 minutes

    def __init__(self, engines: list[EngineSpec] | None = None) -> None:
        self._engines = engines or _ENGINES
        self._active_idx: int = 0
        self._failures: dict[str, int] = {e.name: 0 for e in self._engines}
        self._cooldown: dict[str, float] = {}

    @property
    def active(self) -> EngineSpec:
        return self._engines[self._active_idx]

    def _available(self, engine: EngineSpec) -> bool:
        return time.monotonic() >= self._cooldown.get(engine.name, 0.0)

    def flag(self, name: str) -> None:
        """Mark an engine as blocked and start its 15-minute cooldown."""
        self._failures[name] = self._failures.get(name, 0) + 1
        self._cooldown[name] = time.monotonic() + self._COOLDOWN
        logger.warning(
            "[EngineManager] '%s' flagged — cooling %.0f min  (total blocks: %d)",
            name,
            self._COOLDOWN / 60,
            self._failures[name],
        )

    def pivot(self) -> EngineSpec:
        """
        Flag the active engine and activate the next available one.
        If all engines are cooling, returns the soonest-recovering engine
        (caller must asyncio.sleep for cooldown_remaining()).
        """
        blocked = self.active.name
        self.flag(blocked)

        for idx, engine in enumerate(self._engines):
            if engine.name != blocked and self._available(engine):
                self._active_idx = idx
                logger.info("[EngineManager] ↪ %s → %s", blocked, engine.name)
                return engine

        # All cooling — advance to soonest recovery
        soonest_idx, soonest = min(
            enumerate(self._engines),
            key=lambda ie: self._cooldown.get(ie[1].name, 0.0),
        )
        self._active_idx = soonest_idx
        wait = max(0.0, self._cooldown[soonest.name] - time.monotonic())
        logger.warning(
            "[EngineManager] All engines cooling — %.0fs until '%s' recovers",
            wait,
            soonest.name,
        )
        return soonest

    def cooldown_remaining(self, name: str) -> float:
        return max(0.0, self._cooldown.get(name, 0.0) - time.monotonic())

    def reset(self) -> None:
        """Attempt to restore the primary (highest-quality) engine."""
        if self._available(self._engines[0]):
            self._active_idx = 0

    def skip_to_serp(self) -> None:
        """
        Bypass Google Maps and activate the first SERP engine (Brave).
        Used for 'web' mode queries that have no local-business intent.
        """
        for idx, engine in enumerate(self._engines):
            if not engine.is_maps and self._available(engine):
                self._active_idx = idx
                return

    def status(self) -> dict[str, object]:
        now = time.monotonic()
        return {
            "active": self.active.name,
            "engines": [
                {
                    "name": e.name,
                    "failures": self._failures.get(e.name, 0),
                    "cooldown_remaining": max(
                        0, round(self._cooldown.get(e.name, 0.0) - now)
                    ),
                    "available": self._available(e),
                }
                for e in self._engines
            ],
        }


# ── GMBScraper (multi-engine) ─────────────────────────────────────────────────


class GMBScraper:
    """
    Stealth, multi-engine lead scraper.

    Primary:  Google Maps — structured name / phone / website data.
    Failover: Brave → Bing → DuckDuckGo — SERP result normalization.

    CAPTCHA detected  →  SearchEngineBlocked raised  →  EngineManager.pivot()
    →  same query retried on the next engine without interrupting the caller.
    All results are normalized into DiscoveredLead so the downstream pipeline
    (Auditor, Sentinel) is completely engine-agnostic.
    """

    def __init__(self) -> None:
        self._playwright: Playwright | None = None
        self._context: BrowserContext | None = None  # orchestrator (visible)
        self._worker_browser: object | None = None  # headless expansion browser
        self._worker_context: BrowserContext | None = None  # headless expansion context
        self._engine_mgr: EngineManager = EngineManager()
        self._broadcast: Callable | None = None
        # Throttle: max 5 concurrent social-profile expansion tabs
        self._semaphore: asyncio.Semaphore = asyncio.Semaphore(5)

    async def start(self, broadcast: Callable | None = None) -> None:
        self._broadcast = broadcast
        _USER_DATA_DIR.mkdir(parents=True, exist_ok=True)
        self._playwright = await async_playwright().start()

        launch_headless = _HEADLESS and not _FIRST_RUN
        mode = "headless" if launch_headless else "VISIBLE — first-run / debug"

        self._context = await self._playwright.chromium.launch_persistent_context(
            user_data_dir=str(_USER_DATA_DIR),
            headless=launch_headless,
            args=_BROWSER_ARGS,
            user_agent=_UA,
            viewport={"width": 1366, "height": 768},
            locale="en-US",
            timezone_id="America/New_York",
            extra_http_headers=_EXTRA_HEADERS,
        )
        # Stealth JS applied ONCE at context level — every new_page() inherits it
        await self._context.add_init_script(_STEALTH_JS)

        logger.info("[GMB] Orchestrator context started — %s", mode)
        print(f"[GMB] Orchestrator context started — {mode}")
        await _ensure_google_session(self._context)

        # Worker browser — always headless so expansion tabs don't steal focus
        # from the orchestrator window. Uses its own Chromium process so the
        # two contexts never share cookies, fingerprints, or tab focus.
        self._worker_browser = await self._playwright.chromium.launch(
            headless=True,
            args=_BROWSER_ARGS,
        )
        self._worker_context = await self._worker_browser.new_context(  # type: ignore[union-attr]
            user_agent=_UA,
            locale="en-US",
            extra_http_headers=_EXTRA_HEADERS,
        )
        await self._worker_context.add_init_script(_STEALTH_JS)
        print("[GMB] Worker context started — headless (social expansion)")

    async def stop(self) -> None:
        if self._worker_context:
            await self._worker_context.close()
        if self._worker_browser:
            await self._worker_browser.close()  # type: ignore[union-attr]
        if self._context:
            await self._context.close()
        if self._playwright:
            await self._playwright.stop()

    # ── Public harvest API ────────────────────────────────────────────────────

    async def harvest(
        self,
        niche: str,
        city: str,
        max_results: int = 20,
        skip_maps: bool = False,
    ) -> AsyncIterator[DiscoveredLead]:
        """
        Yield DiscoveredLead objects for `niche city`.

        skip_maps=True  →  start from the Brave SERP engine (web / research mode).
        Automatic failover: if any engine is blocked, the next one is tried
        instantly without raising to the caller.
        """
        if not self._context:
            raise RuntimeError("Call GMBScraper.start() first.")

        query = f"{niche} {city}".strip()
        self._engine_mgr.reset()

        if skip_maps:
            self._engine_mgr.skip_to_serp()

        for _attempt in range(len(_ENGINES)):
            engine = self._engine_mgr.active
            page = await self._context.new_page()
            blocked = False

            self._emit(
                f"[Discovery] Engine: {engine.name}  |  query: {query!r}", "info"
            )

            try:
                async for lead in self._scrape_with_engine(
                    page, engine, query, max_results
                ):
                    yield lead

            except SearchEngineBlocked:
                blocked = True
                self._emit(
                    f"[Discovery] ⚡ {engine.name} blocked — pivoting NOW.", "warn"
                )

            except Exception as exc:
                logger.error("[Discovery] %s — unexpected error: %s", engine.name, exc)
                self._emit(f"[Discovery] ✗ {engine.name} error: {exc}", "crit")

            finally:
                if not page.is_closed():
                    await page.close()

            if not blocked:
                return  # success (or non-block error) — stop retrying

            next_eng = self._engine_mgr.pivot()
            self._emit(f"[Discovery] ↪ Rotated to: {next_eng.name}", "ok")

            # If the soonest engine is still cooling, wait it out
            wait = self._engine_mgr.cooldown_remaining(next_eng.name)
            if wait > 0:
                self._emit(
                    f"[Discovery] ⏳ All engines cooling — "
                    f"waiting {wait:.0f}s for {next_eng.name}",
                    "warn",
                )
                await asyncio.sleep(wait + 1.0)

        self._emit("[Discovery] ✗ All engines exhausted for this query.", "crit")

    # ── Scrape dispatchers ────────────────────────────────────────────────────

    async def _scrape_with_engine(
        self,
        page: Page,
        engine: EngineSpec,
        query: str,
        max_results: int,
    ) -> AsyncIterator[DiscoveredLead]:
        if engine.is_maps:
            async for lead in self._scrape_google_maps(page, query, max_results):
                yield lead
        else:
            async for lead in self._scrape_serp(page, engine, query, max_results):
                yield lead

    async def _scrape_google_maps(
        self, page: Page, query: str, max_results: int
    ) -> AsyncIterator[DiscoveredLead]:
        """
        Interactive GMB extraction — item-level panel clicking.

        For each listing in the Maps feed:
          1. Locate all place links via semantic a[href*="/maps/place/"] selector.
          2. Click the link to open the side panel.
          3. Wait 1.5 s for the animation to complete.
          4. Extract name / website / phone / category from the panel DOM.
          5. Close panel and move to the next item.

        CRITICAL REFACTOR ( PROJECT.md ):
          • Recursive feed detection — scroll-and-retry instead of hard exit.
          • ARIA-label sniping via page.locator (stable across Google layout changes).
          • seen_urls Set prevents re-processing the same business after DOM reshuffles.
          • Article list re-evaluated every 3 clicks so reshuffled entries are picked up.
          • Panel Recovery: soft reset on click failure before giving up.
          • Active worker count logged before every expansion for observability.
        """
        search_url = _MAPS_BASE + quote(query)
        print(f"[google_maps] → {search_url}")

        await page.goto(search_url, timeout=30_000, wait_until="domcontentloaded")
        await _dismiss_consent(page)

        if await detect_block(page):
            raise SearchEngineBlocked("google_maps")

        # ── RECURSIVE FEED DETECTION ─────────────────────────────────────────
        # Try to locate a feed element. If not found, scroll the left panel
        # to trigger lazy-loading, then retry (up to 10 attempts before giving up).
        feed = None
        for _scroll_attempt in range(10):
            # Primary: semantic role-based selectors
            feed = await page.query_selector('div[role="feed"]')
            if not feed:
                # Fallback: aria-label variant used in some layouts
                feed = await page.query_selector('[aria-label*="Results for"]')
            if feed:
                break
            # Feed not loaded yet — scroll the left panel to force lazy-load
            print(
                f"[google_maps] Feed not visible (attempt {_scroll_attempt + 1}/10) — scrolling left panel…"
            )
            await page.mouse.wheel(0, 500)
            await asyncio.sleep(_jitter(1.5, 2.5))

        if not feed:
            print(
                "[google_maps] ✗ Feed not found after 10 scroll attempts — CAPTCHA or layout change."
            )
            logger.warning("[GMB] Maps feed not found after lazy-load retries.")
            return

        # ── STATE ────────────────────────────────────────────────────────────
        seen_urls: set[str] = set()  # prevents re-processing after DOM reshuffle
        seen_labels: set[str] = set()  # fallback label track
        delivered: int = 0
        idle_rounds: int = 0
        click_count: int = 0  # tracks clicks since last full re-scan

        while delivered < max_results and idle_rounds < 15:
            # ── ARIA-LABEL SNIPING: semantic a[href*="/maps/place/"] locators ─
            # Re-query every iteration — old ElementHandle references go stale
            # after DOM mutations caused by panel open/close.
            place_links = await page.locator('a[href*="/maps/place/"]').all()
            if not place_links:
                # No place links found — the feed may have collapsed; scroll + retry
                idle_rounds += 1
                await page.mouse.wheel(0, 500)
                await asyncio.sleep(_jitter(1.5, 2.5))
                continue

            found_new = False
            for link in place_links:
                if delivered >= max_results:
                    break
                if idle_rounds >= 15:
                    break

                try:
                    href = (await link.get_attribute("href") or "").strip()
                    # Normalise to just the place path so same-link variants map to one entry
                    place_path = href.split("?")[0].rstrip("/")
                    if place_path and place_path in seen_urls:
                        continue  # already processed this business
                    if place_path:
                        seen_urls.add(place_path)

                    label = (await link.get_attribute("aria-label") or "").strip()
                    if label and label in seen_labels:
                        continue
                    if label:
                        seen_labels.add(label)

                except Exception:
                    continue

                found_new = True
                click_count += 1

                # ── Click link to open side panel ───────────────────────────
                panel_open = await self._click_open_panel_recovery(page, link)
                if not panel_open:
                    if await detect_block(page):
                        raise SearchEngineBlocked("google_maps")
                    continue

                # ── Extract from open side panel ────────────────────────────
                lead = await self._extract_side_panel(page)
                await self._close_panel(page)
                await asyncio.sleep(_jitter(0.8, 1.4))

                if not lead or not lead.website:
                    continue

                # ── Triage: verify the site is live and categorise it ──────
                print(
                    f"[GMB] Active worker tabs: {self._semaphore._value}/{self._semaphore._value + (5 - self._semaphore._value)}"
                )
                lead = await self._verify_and_categorize(lead)
                if not lead:
                    continue

                delivered += 1
                print(
                    f"[google_maps] ✓ [{delivered}] "
                    f"{lead.business_name} | {lead.website} [{lead.category}]"
                )
                yield lead

                # ── DYNAMIC SCROLL & RE-SCAN ─────────────────────────────────
                # Re-evaluate the article list every 3 clicks so reshuffled
                # entries are picked up (Google re-cycles the DOM after each panel).
                if click_count % 3 == 0:
                    print(f"[google_maps] Re-scanning feed after {click_count} clicks…")
                    seen_urls.clear()  # re-check all place links fresh
                    seen_labels.clear()

                # Scroll the feed to expose more results
                await feed.evaluate("el => el.scrollBy(0, 900)")
                await asyncio.sleep(_jitter(1.0, 1.8))

            if not found_new:
                idle_rounds += 1
                await feed.evaluate("el => el.scrollBy(0, 1000)")
                await asyncio.sleep(_jitter(1.5, 2.5))

        print(f"[google_maps] Harvest complete — {delivered} leads.")

    async def _click_open_panel_recovery(self, page: Page, link) -> bool:
        """
        Click the place link and wait for the side panel to open.
        If the click fails to open a panel, perform a soft reset:
          1. Press Escape to clear any partial overlay.
          2. Click the search box to re-focus.
          3. Try clicking the link one more time.
        Returns True if the panel opened, False otherwise.
        """
        try:
            await link.scroll_into_view_if_needed()
            await asyncio.sleep(_jitter(0.3, 0.7))
            await link.click()
            await page.wait_for_selector("h1", timeout=2_000)
            await asyncio.sleep(1.5)
            return True
        except Exception:
            pass

        # ── PANEL RECOVERY: Soft Reset ─────────────────────────────────────
        print("[google_maps] Panel click missed — attempting soft reset…")
        try:
            await page.keyboard.press("Escape")
            await asyncio.sleep(_jitter(0.4, 0.8))

            # Re-focus the search box to clear any stale overlay state
            search_box = await page.query_selector('input[id="searchboxinput"]')
            if search_box:
                await search_box.click()
                await asyncio.sleep(_jitter(0.3, 0.6))

            # Retry the original link click once
            await link.scroll_into_view_if_needed()
            await asyncio.sleep(_jitter(0.3, 0.7))
            await link.click()
            await page.wait_for_selector("h1", timeout=2_500)
            await asyncio.sleep(1.5)
            print("[google_maps] ✓ Panel recovered on retry.")
            return True
        except Exception:
            print("[google_maps] ✗ Soft reset failed — skipping this listing.")
            return False

    async def _click_open_panel(self, page: Page, article) -> bool:
        """
        Scroll the article into view, click it, and wait for the side panel h1.
        Returns False if the panel doesn't open within 2 seconds (soft block).
        """
        try:
            await article.scroll_into_view_if_needed()
            await asyncio.sleep(_jitter(0.3, 0.7))
            await article.click()
            await page.wait_for_selector("h1", timeout=2_000)
            await asyncio.sleep(1.5)  # panel slide-in animation
            return True
        except Exception:
            return False

    async def _extract_side_panel(self, page: Page) -> DiscoveredLead | None:
        """
        Extract lead data from the currently open GMB side panel.
        Reads name, website, phone, and category from the panel DOM.
        """
        try:
            name = await _first_text(page, _NAME_SELS)
            if not name:
                return None

            website = await _first_href(page, _WEBSITE_SELS)
            phone = await _phone_from_aria(page)
            category = await _first_text(page, _CATEGORY_SELS)
            maps_url = page.url if "/maps/" in page.url else ""

            if website:
                if "google.com/url" in website:
                    qs = parse_qs(urlparse(website).query)
                    website = (qs.get("q") or qs.get("url") or [""])[0]
                if "?" in website:
                    website = website.split("?")[0]
                website = website.rstrip("/")

            if not website:
                return None

            return DiscoveredLead(
                business_name=name.strip()[:80],
                website=website,
                phone=phone,
                category=category,
                maps_url=maps_url,
            )

        except Exception as exc:
            logger.debug("[GMB] _extract_side_panel: %s", exc)
            return None

    async def _close_panel(self, page: Page) -> None:
        """
        Click the Back / Close button on the GMB side panel to return to the
        list view. Falls back to pressing Escape if no button is found.
        """
        for sel in _BACK_BTN_SELS:
            try:
                btn = await page.query_selector(sel)
                if btn:
                    await btn.click()
                    await asyncio.sleep(_jitter(0.6, 1.0))
                    return
            except Exception:
                continue
        # Fallback
        await page.keyboard.press("Escape")
        await asyncio.sleep(0.5)

    async def _scrape_serp(
        self,
        page: Page,
        engine: EngineSpec,
        query: str,
        max_results: int,
    ) -> AsyncIterator[DiscoveredLead]:
        """
        Generic SERP parser for Brave, Bing, and DuckDuckGo.

        • Walks up to MAX_PAGES pages via engine-specific Next selectors.
        • Recognises social profile URLs as valid targets instead of skipping.
        • For social hits, opens a fresh tab and extracts the real business
          website from the profile bio before yielding the lead.
        • Scrolls to the absolute bottom before each Next click so platforms
          see a human reading all results before paginating.
        """
        start_url = engine.search_url_fn(query)
        print(f"[{engine.name}] → {start_url}")

        await page.goto(start_url, timeout=30_000, wait_until="domcontentloaded")
        await _dismiss_consent(page)
        await asyncio.sleep(_jitter(1.5, 3.0))

        if await detect_block(page):
            raise SearchEngineBlocked(engine.name)

        delivered = 0

        for page_num in range(1, MAX_PAGES + 1):
            await _human_scroll(page)

            # Container selector is a comma-separated fallback list
            containers: list = []
            for sel in (engine.sel_container or "").split(","):
                sel = sel.strip()
                if sel:
                    containers = await page.query_selector_all(sel)
                    if containers:
                        break

            if not containers:
                print(f"[{engine.name}] p{page_num}: no result containers.")
                break

            # ── Parse all containers on this page ────────────────────────
            raw_leads: list[DiscoveredLead] = []
            for container in containers:
                lead = await _parse_serp_result(container, engine)
                if lead:
                    raw_leads.append(lead)

            # ── Concurrent social-profile bio expansion ───────────────────
            # All social leads on the page are expanded in parallel (≤5 tabs).
            # Non-social leads are passed through unchanged.
            social_idx = [i for i, l in enumerate(raw_leads) if l.social_profile]
            if social_idx:
                expanded = await asyncio.gather(
                    *[
                        self._expand_profile_throttled(raw_leads[i].social_profile)
                        for i in social_idx
                    ]
                )
                for i, url in zip(social_idx, expanded):
                    raw_leads[i].website = url or raw_leads[i].social_profile
                    tag = "bio→" if url else "profile"
                    print(
                        f"[{engine.name}] ↳ [{tag}] "
                        f"{raw_leads[i].social_profile} → {raw_leads[i].website}"
                    )

            # ── Triage: verify + categorise all leads concurrently ───────
            # _verify_and_categorize is already semaphore-gated (max 5 tabs).
            # Returns None for dead / parked sites; valid leads pass through.
            verified = await asyncio.gather(
                *[self._verify_and_categorize(l) for l in raw_leads]
            )
            valid_leads = [l for l in verified if l is not None]

            dropped = len(raw_leads) - len(valid_leads)
            if dropped:
                print(
                    f"[{engine.name}] Triage: {dropped} lead(s) dropped (dead/parked)."
                )

            # ── Yield in original page order ──────────────────────────────
            for lead in valid_leads:
                if delivered >= max_results:
                    return
                delivered += 1
                print(
                    f"[{engine.name}] ✓ [{delivered}] "
                    f"{lead.business_name} | {lead.website} [{lead.category}]"
                )
                yield lead

            if delivered >= max_results:
                return

            # Scroll to absolute bottom (human finishes reading), then paginate
            await _scroll_to_bottom(page)
            navigated = await _goto_next_page(page, engine.name)
            if not navigated:
                print(f"[{engine.name}] No Next page found after p{page_num}.")
                break

            print(f"[{engine.name}] → page {page_num + 1}")
            await asyncio.sleep(_jitter(2.0, 4.5))
            if await detect_block(page):
                raise SearchEngineBlocked(engine.name)

        print(f"[{engine.name}] Done — {delivered} leads.")

    async def _expand_profile_throttled(self, social_url: str) -> str:
        """
        Semaphore-gated wrapper — ensures at most 5 expansion tabs run
        concurrently so RAM stays sane and platforms don't see a burst of
        parallel sessions from the same IP.
        """
        async with self._semaphore:
            return await self._expand_profile(social_url)

    async def _expand_profile(self, social_url: str) -> str:
        """
        Open a social profile in the HEADLESS worker context (separate from
        the visible orchestrator window) and extract the external website link
        from the bio / About section.

        Worker tabs are invisible — the operator sees only the orchestrator
        window doing the Maps / SERP navigation; expansions happen silently
        in the background Chromium process.

        Handles:
          • Instagram link-redirect wrapper  (l.instagram.com/?u=)
          • Direct <a href> in profile header
          • LinkedIn company / personal pages

        Returns a clean website URL or "" if nothing usable is found.
        """
        domain = urlparse(social_url).netloc.lstrip("www.")
        sels: list[str] | None = None
        for platform_key, platform_sels in _PROFILE_BIO_SELS.items():
            if platform_key in domain:
                sels = platform_sels
                break

        if not sels or not self._worker_context:
            return ""

        # Open in the headless worker context — never touches the orchestrator tab
        expand_page = await self._worker_context.new_page()
        try:
            await expand_page.goto(
                social_url, timeout=20_000, wait_until="domcontentloaded"
            )
            await asyncio.sleep(_jitter(2.0, 3.5))

            for sel in sels:
                try:
                    el = await expand_page.query_selector(sel)
                    if not el:
                        continue

                    href = (await el.get_attribute("href") or "").strip()
                    if not href:
                        continue

                    # Decode Instagram's link-redirect wrapper
                    if "l.instagram.com/?u=" in href:
                        qs = parse_qs(urlparse(href).query)
                        href = (qs.get("u") or [""])[0] or href

                    if not href.startswith("http"):
                        continue

                    # Reject links that point back to the same social platform
                    href_domain = urlparse(href).netloc.lstrip("www.")
                    if any(s in href_domain for s in _SOCIAL_DOMAINS):
                        continue

                    return _normalise_url(href)

                except Exception:
                    continue

            return ""

        except Exception as exc:
            logger.debug("[Expand] %s — %s", social_url, exc)
            return ""

        finally:
            await expand_page.close()

    # _extract_detail removed — superseded by _click_open_panel +
    # _extract_side_panel + _close_panel (article-level interaction pattern)

    # ── Lead Triage ───────────────────────────────────────────────────────────

    async def _verify_and_categorize(
        self, lead: DiscoveredLead
    ) -> DiscoveredLead | None:
        """
        Open the lead's website in a headless worker tab and run three checks:

        1. HTTP status — 4xx / 5xx → drop immediately (no tab kept open).
        2. Parked-domain scan — any _PARKED_SIGNALS phrase in combined text → drop.
        3. Keyword categorisation — update lead.category from page text unless
           the GMB side panel already supplied one.

        The semaphore caps concurrent taps at 5 so RAM stays manageable.
        Returns the (possibly updated) lead, or None if the site is dead/parked.
        """
        url = lead.website
        if not url or not self._worker_context:
            return lead  # nothing to verify — pass through unchanged

        async with self._semaphore:
            tap = await self._worker_context.new_page()
            try:
                resp = await tap.goto(
                    url, timeout=15_000, wait_until="domcontentloaded"
                )

                # Hard kill on HTTP errors (404, 410, 5xx …)
                if resp and resp.status >= 400:
                    logger.debug("[Triage] %s → HTTP %d — dropped", url, resp.status)
                    self._emit(
                        f"[Triage] ✗ {lead.business_name} → {resp.status} — dropped",
                        "warn",
                    )
                    return None

                content = await _analyze_content(tap)
                combined = " ".join(content.values()).lower()

                # Parked / coming-soon kill
                if any(sig in combined for sig in _PARKED_SIGNALS):
                    logger.debug("[Triage] %s → parked domain — dropped", url)
                    self._emit(
                        f"[Triage] ✗ {lead.business_name} — parked domain dropped",
                        "warn",
                    )
                    return None

                # Categorise (GMB-supplied category wins; fallback to regex)
                if not lead.category or lead.category == "Uncategorized":
                    lead.category = _categorize(combined)

                # Upgrade a placeholder business name from the real H1
                if content.get("h1") and (
                    not lead.business_name or len(lead.business_name) < 4
                ):
                    lead.business_name = content["h1"][:80]

                self._emit(f"[Triage] ✓ {lead.business_name} [{lead.category}]", "ok")
                return lead

            except Exception as exc:
                logger.debug("[Triage] %s — unreachable: %s", url, exc)
                self._emit(
                    f"[Triage] ✗ {lead.business_name} — unreachable, dropped", "warn"
                )
                return None

            finally:
                await tap.close()

    # ── Internal emit helper ──────────────────────────────────────────────────

    def _emit(self, msg: str, level: str = "info") -> None:
        """Log locally and optionally broadcast a discovery_log WS event."""
        logger.info(msg)
        if self._broadcast:
            try:
                loop = asyncio.get_event_loop()
                from obsidian.models import WSEvent

                loop.create_task(
                    self._broadcast(
                        WSEvent(
                            event="discovery_log", payload={"msg": msg, "level": level}
                        )
                    )
                )
            except Exception:
                pass

    @property
    def engine_status(self) -> dict[str, object]:
        """Expose EngineManager state for the /discovery/engine-status endpoint."""
        return self._engine_mgr.status()


# ── Module-level helpers ──────────────────────────────────────────────────────


async def detect_block(page: Page) -> bool:
    """
    Sub-200 ms CAPTCHA / block-wall check.
    Returns True if blocked — caller raises SearchEngineBlocked, does NOT wait.
    """
    try:
        title = (await page.title()).lower()
        if any(sig in title for sig in _BLOCK_TITLES):
            return True
        el = await page.query_selector(_BLOCK_SELECTOR)
        return el is not None
    except Exception:
        return False


async def _parse_serp_result(container, engine: EngineSpec) -> DiscoveredLead | None:
    """
    Extract a normalised DiscoveredLead from a single SERP result container.
    Selectors may be comma-separated fallback lists; the first match wins.

    Social profile URLs (Instagram, X, LinkedIn …) are NOT filtered out.
    Instead the lead is returned with website="" and social_profile=<url> so
    the caller can trigger _expand_profile() to mine the real business website
    from the profile bio.
    """
    try:
        name = ""
        for sel in (engine.sel_title or "").split(","):
            el = await container.query_selector(sel.strip())
            if el:
                name = (await el.inner_text()).strip()[:80]
                if name:
                    break

        href = ""
        for sel in (engine.sel_link or "").split(","):
            el = await container.query_selector(sel.strip())
            if el:
                href = (await el.get_attribute("href") or "").strip()
                if href:
                    break

        url = _normalise_url(href)
        if not name or not url:
            return None

        # Social profile → stage for bio expansion; don't discard.
        if _is_social_url(url):
            return DiscoveredLead(
                business_name=name,
                website="",  # filled by _expand_profile()
                phone="",
                social_profile=url,
            )

        return DiscoveredLead(business_name=name, website=url, phone="")

    except Exception:
        return None


# Generic / aggregation path segments that are NOT individual profiles.
# Any URL whose first path segment matches one of these is rejected so the
# expansion workers are never wasted on root pages or search-result pages.
_SHALLOW_PATHS: frozenset[str] = frozenset(
    [
        # Instagram
        "explore",
        "tags",
        "reels",
        "stories",
        "accounts",
        # X / Twitter
        "search",
        "status",
        "home",
        "notifications",
        "messages",
        "i",
        # LinkedIn
        "jobs",
        "feed",
        "mynetwork",
        "learning",
        # Generic
        "p",
        "login",
        "signup",
        "help",
        "about",
        "privacy",
        "terms",
    ]
)


# ── Parked-domain kill signals ────────────────────────────────────────────────
# Any of these phrases in the page body → lead is dead weight, drop it.
_PARKED_SIGNALS: tuple[str, ...] = (
    "domain for sale",
    "buy this domain",
    "parked domain",
    "domain is for sale",
    "sedoparking",
    "hugedomains",
    "dan.com offers",
    "this website is for sale",
    "this domain is for sale",
    "under construction",
    "coming soon",
    "web hosting by",
    "register domain",
)

# ── Regex category matchers ───────────────────────────────────────────────────
# Each entry: (compiled pattern, category label).
# Checked in order — first match wins.  Patterns are intentionally specific
# enough to avoid false positives from generic marketing copy.
_CATEGORY_RULES: list[tuple[re.Pattern, str]] = [
    (
        re.compile(
            r"\b(real\s*estate\s*agent|realtor|realty\s*group|homes?\s+for\s+sale|mls\s+listing)\b",
            re.I,
        ),
        "Real Estate Agency",
    ),
    (
        re.compile(
            r"\b(saas|software\s+as\s+a\s+service|ai\s+platform|machine\s+learning|automation\s+agency|no.?code\s+platform)\b",
            re.I,
        ),
        "Tech / AI",
    ),
    (
        re.compile(
            r"\b(dental\s+(clinic|office|care)|dentist|orthodont|teeth\s+whitening|oral\s+health)\b",
            re.I,
        ),
        "Dental Practice",
    ),
    (
        re.compile(
            r"\b(med\s*spa|medspa|botox|dermal\s+filler|aesthetic\s+(clinic|studio)|laser\s+treatment|skin\s+clinic)\b",
            re.I,
        ),
        "Med Spa",
    ),
    (
        re.compile(
            r"\b(law\s+firm|attorney\s+at\s+law|legal\s+services|litigation|counsel\s+at\s+law)\b",
            re.I,
        ),
        "Law Firm",
    ),
    (
        re.compile(
            r"\b(restaurant|food\s+truck|dining|our\s+menu|cuisine|catering\s+service|head\s+chef)\b",
            re.I,
        ),
        "Restaurant / Food",
    ),
    (
        re.compile(
            r"\b(personal\s*trainer|fitness\s+(studio|coach)|crossfit|yoga\s+studio|pilates\s+studio)\b",
            re.I,
        ),
        "Fitness / Wellness",
    ),
    (
        re.compile(
            r"\b(digital\s*marketing\s*agency|seo\s*agency|advertising\s*agency|branding\s*agency|ppc\s*management|lead\s*generation\s*agency)\b",
            re.I,
        ),
        "Marketing Agency",
    ),
    (
        re.compile(
            r"\b(recruitment\s*agency|staffing\s+(firm|agency)|talent\s+acquisition|executive\s+search|hr\s+consulting)\b",
            re.I,
        ),
        "Staffing / HR",
    ),
    (
        re.compile(
            r"\b(financial\s*(advisor|planner)|accounting\s*firm|cpa\s*firm|tax\s+preparation|bookkeeping\s+service|wealth\s+management)\b",
            re.I,
        ),
        "Finance / Accounting",
    ),
    (
        re.compile(
            r"\b(general\s*contractor|home\s*remodel|hvac\s+(service|repair)|plumbing\s+(service|company)|electrical\s+(contractor|service))\b",
            re.I,
        ),
        "Home Services",
    ),
    (
        re.compile(
            r"\b(shopify\s+store|woocommerce|e.?commerce\s+(brand|store)|online\s+retail)\b",
            re.I,
        ),
        "E-Commerce",
    ),
    (
        re.compile(
            r"\b(medical\s*(clinic|center|practice)|urgent\s*care|chiropractic|physical\s*therapy|healthcare\s*provider)\b",
            re.I,
        ),
        "Healthcare",
    ),
]


def _categorize(text: str) -> str:
    """Return first matching category label for `text`, or 'Uncategorized'."""
    for pattern, label in _CATEGORY_RULES:
        if pattern.search(text):
            return label
    return "Uncategorized"


def _is_social_url(url: str) -> bool:
    """
    Return True only if the URL points to a specific social profile —
    i.e. it belongs to a known social domain AND has a non-trivial path.

    Rejected (root / shallow / aggregation):
      https://instagram.com/
      https://x.com/
      https://instagram.com/explore/tags/marketing/
      https://x.com/search?q=agency

    Accepted (individual profile):
      https://instagram.com/DigitalAgency_TX
      https://x.com/MarketingCo_Austin
      https://linkedin.com/company/acme-marketing
    """
    parsed = urlparse(url)
    domain = parsed.netloc.lstrip("www.")

    if not any(s in domain for s in _SOCIAL_DOMAINS):
        return False

    # Must have at least one real path segment (the username / handle)
    path = parsed.path.strip("/")
    if not path:
        return False  # root domain — instagram.com/ or x.com/

    first_seg = path.split("/")[0].lower()
    if first_seg in _SHALLOW_PATHS:
        return False  # explore, tags, search, status …

    return True


async def _scroll_to_bottom(page: Page) -> None:
    """
    Scroll to the absolute bottom of the page in human-like increments.
    Called before attempting to click Next so the platform sees a reader
    who consumed all results on the current page.
    """
    for _ in range(14):
        await page.mouse.wheel(0, random.randint(180, 360))
        await asyncio.sleep(_jitter(0.15, 0.45))
    # Brief pause at the bottom — a human would scan for the Next button
    await asyncio.sleep(_jitter(0.5, 1.2))


async def _goto_next_page(page: Page, engine_name: str) -> bool:
    """
    Click the Next-page control for the given engine.
    Tries each selector in priority order.
    Returns True if navigation succeeded, False if no Next button was found.
    """
    for sel in _NEXT_PAGE_SELS.get(engine_name, []):
        try:
            btn = await page.query_selector(sel)
            if not btn:
                continue
            await btn.scroll_into_view_if_needed()
            await asyncio.sleep(_jitter(0.3, 0.7))
            await btn.click()
            await page.wait_for_load_state("domcontentloaded", timeout=15_000)
            await asyncio.sleep(_jitter(1.0, 2.5))
            return True
        except Exception:
            continue
    return False


def _normalise_url(raw: str) -> str:
    """
    Strip engine-specific redirect wrappers and tracking params.
      • DuckDuckGo: //duckduckgo.com/l/?uddg=<encoded>
      • Bing:       /search?q=...  (relative — dropped)
    """
    if not raw:
        return ""
    if "duckduckgo.com/l/" in raw:
        qs = parse_qs(urlparse(raw).query)
        raw = (qs.get("uddg") or [""])[0] or raw
    if not raw.startswith("http"):
        return ""
    if "?" in raw:
        raw = raw.split("?")[0]
    return raw.rstrip("/")


async def _analyze_content(page: Page) -> dict[str, str]:
    """
    Scrape the key text nodes from an already-loaded page for triage.

    Returns a dict with keys: title, h1, h2, meta_description, about.
    All values are stripped and capped to avoid token bloat downstream.
    """
    data: dict[str, str] = {}

    try:
        data["title"] = (await page.title() or "").strip()[:200]
    except Exception:
        data["title"] = ""

    for tag in ("h1", "h2"):
        try:
            el = await page.query_selector(tag)
            data[tag] = (await el.inner_text()).strip()[:200] if el else ""
        except Exception:
            data[tag] = ""

    try:
        el = await page.query_selector('meta[name="description"]')
        data["meta_description"] = (
            ((await el.get_attribute("content")) or "").strip()[:300] if el else ""
        )
    except Exception:
        data["meta_description"] = ""

    # About section — walk common structural patterns, take first real hit
    about = ""
    for sel in (
        "[id*='about' i] p",
        "[class*='about' i] p",
        "section:first-of-type p",
        "main > p:first-of-type",
        ".hero p",
        ".banner p",
        "header + section p",
    ):
        try:
            el = await page.query_selector(sel)
            if el:
                text = (await el.inner_text()).strip()
                if len(text) > 30:
                    about = text[:400]
                    break
        except Exception:
            continue
    data["about"] = about

    return data


def _jitter(lo: float, hi: float) -> float:
    return lo + random.random() * (hi - lo)


async def _human_scroll(page: Page, steps: int = 4) -> None:
    """Non-linear scroll with uneven step sizes, micro-pauses, and back-scroll."""
    for _ in range(steps):
        await page.mouse.wheel(0, random.randint(90, 280))
        await asyncio.sleep(_jitter(0.25, 0.65))
    if random.random() < 0.3:
        await page.mouse.wheel(0, -random.randint(40, 100))
        await asyncio.sleep(_jitter(0.2, 0.5))


async def _ensure_google_session(context: BrowserContext) -> None:
    cookies = await context.cookies("https://google.com")
    logged_in = any(c["name"] in _GOOGLE_SESSION_COOKIES for c in cookies)

    if logged_in:
        print("[GMB] ✓ Google session detected — proceeding.")
        logger.info("[GMB] Google session active.")
        return

    print("[GMB] ⚠  No Google session found — opening login page.")
    print("[GMB]    Sign in to Google, then press ENTER in this terminal.\n")

    page = await context.new_page()
    await page.goto("https://accounts.google.com/", wait_until="domcontentloaded")

    loop = asyncio.get_event_loop()
    await loop.run_in_executor(None, input, "[GMB] Press ENTER after signing in…\n")
    await page.close()

    cookies = await context.cookies("https://google.com")
    logged_in = any(c["name"] in _GOOGLE_SESSION_COOKIES for c in cookies)
    if logged_in:
        print("[GMB] ✓ Google session saved.")
        logger.info("[GMB] Google session saved.")
    else:
        print("[GMB] ⚠  Session unconfirmed — some requests may be rate-limited.")


async def _dismiss_consent(page: Page) -> None:
    for label in _CONSENT_LABELS:
        try:
            await page.click(f'button:has-text("{label}")', timeout=2_500)
            await asyncio.sleep(0.6)
            break
        except Exception:
            pass


async def _first_text(page: Page, selectors: list[str]) -> str:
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


async def _first_href(page: Page, selectors: list[str]) -> str:
    for sel in selectors:
        try:
            el = await page.query_selector(sel)
            if el:
                href = (await el.get_attribute("href") or "").strip()
                if href and "google." not in href and href.startswith("http"):
                    return href
        except Exception:
            continue
    return ""


async def _phone_from_aria(page: Page) -> str:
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
