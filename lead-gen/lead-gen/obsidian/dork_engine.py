"""
obsidian/dork_engine.py
────────────────────────────────────────────────────────────────────────────────
Google Dork Discovery Engine — finds social-media profile URLs via Google
search instead of hitting platform search endpoints directly (avoids rate
limits and bot-detection on Instagram/X/Reddit).

Dork templates per platform:
  X:          site:x.com OR site:twitter.com "{niche}" "{city}"
  Reddit:     site:reddit.com/u "{niche}" "{city}"
  Instagram:  site:instagram.com "{niche}" -"p/" "{city}"

The engine reuses the GMBScraper's stealth browser (same privacy/UA profile)
so we don't spin up a fourth browser process.
"""

from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass
from typing import Callable
from urllib.parse import quote, urlparse

from playwright.async_api import Browser

logger = logging.getLogger(__name__)

_SERP_DEPTH   = 15
_UA           = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
_STEALTH_JS = """
    Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
    Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
    window.chrome = {runtime: {}};
"""

# Pattern strings → compiled per platform
_DORK_TEMPLATES: dict[str, str] = {
    "x":         '(site:x.com OR site:twitter.com) "{niche}" "{city}" -inurl:/search',
    "reddit":    'site:reddit.com/u "{niche}" "{city}"',
    "instagram": 'site:instagram.com "{niche}" "{city}" -inurl:/p/',
}

# Regex to validate that a URL actually belongs to the target platform
_PLATFORM_PATTERNS: dict[str, re.Pattern] = {
    "x":         re.compile(r"(x\.com|twitter\.com)/([^/?#]+)$"),
    "reddit":    re.compile(r"reddit\.com/u(?:ser)?/([^/?#]+)"),
    "instagram": re.compile(r"instagram\.com/([^/?#]+)$"),
}


@dataclass
class DorkResult:
    platform: str
    handle:   str
    url:      str
    snippet:  str = ""


class DorkEngine:
    """
    Discovers social-profile URLs for a given (niche, city) pair via Google
    dork queries, using a stealth Playwright browser.
    """

    def __init__(self, browser: Browser) -> None:
        self._browser = browser

    async def search(
        self,
        niche:      str,
        city:       str,
        platforms:  list[str] | None = None,
        max_per:    int = 10,
        broadcast:  Callable | None = None,
    ) -> list[DorkResult]:
        """Run dork queries for all requested platforms and return profile URLs."""
        platforms = platforms or ["x", "reddit", "instagram"]
        results: list[DorkResult] = []

        for platform in platforms:
            _log(broadcast, f"[Dork] Searching {platform} for '{niche}' in {city}…", "info")
            found = await self._dork_platform(platform, niche, city, max_per)
            results.extend(found)
            _log(broadcast, f"[Dork] {platform}: {len(found)} profile(s) found.", "ok")
            # Inter-platform jitter
            await asyncio.sleep(_jitter(4, 7))

        return results

    async def _dork_platform(
        self,
        platform: str,
        niche:    str,
        city:     str,
        max_per:  int,
    ) -> list[DorkResult]:

        template = _DORK_TEMPLATES.get(platform, "")
        if not template:
            return []

        query = template.format(niche=niche, city=city)
        search_url = (
            f"https://www.google.com/search"
            f"?q={quote(query)}&num={_SERP_DEPTH}&hl=en&gl=us&pws=0"
        )

        context = await self._browser.new_context(
            user_agent=_UA,
            locale="en-US",
            extra_http_headers={"Accept-Language": "en-US,en;q=0.9"},
        )
        await context.add_init_script(_STEALTH_JS)
        page = await context.new_page()

        results: list[DorkResult] = []

        try:
            await page.goto(search_url, timeout=25_000, wait_until="domcontentloaded")
            await _dismiss_consent(page)
            await asyncio.sleep(_jitter(2, 4))

            # Collect all organic result links
            links = await page.query_selector_all('#search a[href^="http"]')
            pattern = _PLATFORM_PATTERNS[platform]

            for link in links:
                if len(results) >= max_per:
                    break

                href = await link.get_attribute("href") or ""
                if "google." in href:
                    continue

                # Skip sponsored/ad results
                is_ad = await link.evaluate(
                    "el => Boolean(el.closest('[data-rw]') || el.closest('.ads-ad'))"
                )
                if is_ad:
                    continue

                m = pattern.search(href)
                if not m:
                    continue

                handle = m.group(1) if m.lastindex and m.lastindex >= 1 else ""
                if not handle or handle in ("search", "explore", "home", "feed"):
                    continue

                # Grab the SERP snippet text
                snippet = ""
                try:
                    parent = await link.evaluate_handle(
                        "el => el.closest('[data-sokoban-container]') || el.closest('.g')"
                    )
                    if parent:
                        snippet = (await parent.as_element().text_content() or "")[:200]
                except Exception:
                    pass

                results.append(DorkResult(
                    platform=platform,
                    handle=handle,
                    url=_canonical_url(platform, handle, href),
                    snippet=snippet.strip(),
                ))

        except Exception as exc:
            logger.warning("[Dork] %s dork query failed: %s", platform, exc)

        finally:
            await page.close()
            await context.close()

        return _deduplicate(results)


# ── Helpers ───────────────────────────────────────────────────────────────────

def _canonical_url(platform: str, handle: str, raw: str) -> str:
    """Return a clean profile URL."""
    bases = {
        "x":         f"https://x.com/{handle}",
        "reddit":    f"https://www.reddit.com/user/{handle}",
        "instagram": f"https://www.instagram.com/{handle}/",
    }
    return bases.get(platform, raw)


def _deduplicate(results: list[DorkResult]) -> list[DorkResult]:
    seen: set[str] = set()
    out: list[DorkResult] = []
    for r in results:
        key = r.platform + ":" + r.handle.lower()
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out


import random

def _jitter(lo: float, hi: float) -> float:
    return lo + random.random() * (hi - lo)


async def _dismiss_consent(page) -> None:
    for label in ["Accept all", "I agree", "Agree", "Tout accepter"]:
        try:
            await page.click(f'button:has-text("{label}")', timeout=2_000)
            await asyncio.sleep(0.5)
            break
        except Exception:
            pass


def _log(broadcast: Callable | None, msg: str, level: str = "info") -> None:
    logger.info(msg)
    if broadcast:
        try:
            import asyncio as _asyncio
            loop = _asyncio.get_event_loop()
            from obsidian.models import WSEvent
            loop.create_task(broadcast(WSEvent(event="social_log", payload={"msg": msg, "level": level})))
        except Exception:
            pass
