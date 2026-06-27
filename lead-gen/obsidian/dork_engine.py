"""
obsidian/dork_engine.py
────────────────────────────────────────────────────────────────────────────────
Google Dork Discovery Engine — finds social-media profile URLs via Google
search instead of hitting platform search endpoints directly (avoids rate
limits and bot-detection on Instagram/X/Reddit).

Humanisation layer (v2):
  • Variable-speed character typing  (50–150 ms jitter per keystroke)
  • Curved Bézier mouse paths        (±2 px noise, random arc control point)
  • Non-linear human scroll          (uneven step sizes + micro-pauses + backtrack)
  • CAPTCHA intercept                (detect → pause → manual solve → resume)
  • Enhanced stealth JS              (webdriver, plugins, permissions, WebGL, chrome)
"""

from __future__ import annotations

import asyncio
import logging
import random
import re
from dataclasses import dataclass
from typing import Callable
from urllib.parse import quote

from playwright.async_api import BrowserContext, Page

logger = logging.getLogger(__name__)

_SERP_DEPTH = 15
_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

# ── Stealth JS v2 — comprehensive fingerprint suppression ─────────────────────
_STEALTH_JS = """
// 1. Mask automation flag
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });

// 2. Realistic language array
Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });

// 3. Non-empty plugin list (real Chrome ships ~3 built-ins)
Object.defineProperty(navigator, 'plugins', {
  get: () => {
    const arr = [
      { name: 'Chrome PDF Plugin',  filename: 'internal-pdf-viewer',           description: 'Portable Document Format' },
      { name: 'Chrome PDF Viewer',  filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '' },
      { name: 'Native Client',      filename: 'internal-nacl-plugin',           description: '' },
    ];
    arr.item = i => arr[i];
    arr.namedItem = n => arr.find(p => p.name === n) || null;
    Object.setPrototypeOf(arr, PluginArray.prototype);
    return arr;
  }
});

// 4. Restore chrome runtime
window.chrome = { runtime: {}, loadTimes: function(){}, csi: function(){}, app: {} };

// 5. Permissions — return 'granted' for notifications so the query path looks normal
const _origQuery = window.navigator.permissions.query.bind(navigator.permissions);
window.navigator.permissions.query = params =>
  params.name === 'notifications'
    ? Promise.resolve({ state: Notification.permission })
    : _origQuery(params);

// 6. Realistic platform string
Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });

// 7. WebGL vendor / renderer — mimic an Intel Mac GPU
const _getParam = WebGLRenderingContext.prototype.getParameter;
WebGLRenderingContext.prototype.getParameter = function(param) {
  if (param === 37445) return 'Intel Inc.';
  if (param === 37446) return 'Intel Iris OpenGL Engine';
  return _getParam.call(this, param);
};

// 8. Correct outer window dimensions (headless sets outerHeight === 0)
Object.defineProperty(window, 'outerWidth',  { get: () => window.innerWidth });
Object.defineProperty(window, 'outerHeight', { get: () => window.innerHeight + 85 });
"""

# CAPTCHA signals
_CAPTCHA_TITLES = [
    "unusual traffic",
    "captcha",
    "are you a robot",
    "verify you're human",
]
_CAPTCHA_SELECTOR = (
    "#captcha-container, #recaptcha, iframe[src*='recaptcha'], iframe[src*='captcha']"
)

# Dork templates per platform.
#
# Design goals:
#   • Force Google to return DEEP profile URLs, not root domains or aggregation pages.
#   • Exclude known non-profile path prefixes so the path-depth filter in
#     discovery._is_social_url has clean material to work with.
#
# Instagram: -inurl:explore -inurl:tags  → kills /explore/ and /tags/ pages
# X:         -inurl:search -inurl:status → kills search pages and single tweets
# LinkedIn:  site:linkedin.com/company/  → pins results to company directories
# Reddit:    site:reddit.com/u            → user profiles only (not subreddits)
_DORK_TEMPLATES: dict[str, str] = {
    "instagram": 'site:instagram.com "{niche}" "{city}" -inurl:explore -inurl:tags',
    "x": '(site:x.com OR site:twitter.com) "{niche}" "{city}" -inurl:search -inurl:status',
    "linkedin": 'site:linkedin.com/company/ "{niche}" "{city}"',
    "reddit": 'site:reddit.com/u "{niche}" "{city}"',
}

# Regex to validate that a URL actually belongs to the target platform
# Each pattern must place the *handle* in the LAST capture group so that
# _dork_platform can always extract it as m.group(m.lastindex).
_PLATFORM_PATTERNS: dict[str, re.Pattern] = {
    "x": re.compile(r"(?:x\.com|twitter\.com)/([^/?#]+)$"),  # group 1 = handle
    "reddit": re.compile(r"reddit\.com/u(?:ser)?/([^/?#]+)"),  # group 1 = handle
    "instagram": re.compile(r"instagram\.com/([^/?#]+)$"),  # group 1 = handle
    "linkedin": re.compile(r"linkedin\.com/company/([^/?#]+)"),  # group 1 = handle
}


@dataclass
class DorkResult:
    platform: str
    handle: str
    url: str
    snippet: str = ""

    def to_dict(self) -> dict:
        return {
            "platform": self.platform,
            "handle": self.handle,
            "url": self.url,
            "snippet": self.snippet,
        }


class DorkEngine:
    """
    Discovers social-profile URLs for a given (niche, city) pair via Google
    dork queries, using a stealth Playwright browser with full human emulation.
    """

    def __init__(self, context: BrowserContext) -> None:
        self._context = context

    async def search(
        self,
        niche: str,
        city: str,
        platforms: list[str] | None = None,
        max_per: int = 10,
        broadcast: Callable | None = None,
    ) -> list[DorkResult]:
        """Run dork queries for all requested platforms and return profile URLs."""
        platforms = platforms or ["x", "reddit", "instagram"]
        results: list[DorkResult] = []

        for platform in platforms:
            _log(
                broadcast,
                f"[Dork] Searching {platform} for '{niche}' in {city}…",
                "info",
            )
            found = await self._dork_platform(platform, niche, city, max_per, broadcast)
            results.extend(found)
            _log(broadcast, f"[Dork] {platform}: {len(found)} profile(s) found.", "ok")
            await asyncio.sleep(_jitter(4, 7))

        return results

    async def _dork_platform(
        self,
        platform: str,
        niche: str,
        city: str,
        max_per: int,
        broadcast: Callable | None = None,
    ) -> list[DorkResult]:

        template = _DORK_TEMPLATES.get(platform, "")
        if not template:
            return []

        query = template.format(niche=niche, city=city)
        search_url = (
            f"https://www.google.com/search"
            f"?q={quote(query)}&num={_SERP_DEPTH}&hl=en&gl=us&pws=0"
        )

        # Reuse the shared persistent context — Google cookies, UA, and stealth
        # JS are already applied; opening a fresh context would lose the session.
        page = await self._context.new_page()

        results: list[DorkResult] = []

        try:
            await page.goto(search_url, timeout=25_000, wait_until="domcontentloaded")
            await _dismiss_consent(page)
            await asyncio.sleep(_jitter(1.5, 3.0))

            # ── CAPTCHA intercept ────────────────────────────────────────────
            if await _is_captcha(page):
                _log(
                    broadcast,
                    "[Dork] ⚠ CAPTCHA detected — pausing for manual solve…",
                    "warn",
                )
                await _captcha_intercept(page)
                _log(broadcast, "[Dork] ▶ Resumed after manual solve.", "info")

            # Human scroll down the SERP (reads as they go)
            await _human_scroll(page, steps=random.randint(4, 7))
            await asyncio.sleep(_jitter(0.8, 1.8))

            # Collect all organic result links
            links = await page.query_selector_all('#search a[href^="http"]')
            pattern = _PLATFORM_PATTERNS[platform]

            for link in links:
                if len(results) >= max_per:
                    break

                href = await link.get_attribute("href") or ""
                if "google." in href:
                    continue

                is_ad = await link.evaluate(
                    "el => Boolean(el.closest('[data-rw]') || el.closest('.ads-ad'))"
                )
                if is_ad:
                    continue

                m = pattern.search(href)
                if not m:
                    continue

                handle = m.group(m.lastindex) if m.lastindex else ""
                if not handle or handle in ("search", "explore", "home", "feed"):
                    continue

                snippet = ""
                try:
                    parent = await link.evaluate_handle(
                        "el => el.closest('[data-sokoban-container]') || el.closest('.g')"
                    )
                    if parent:
                        snippet = (await parent.as_element().text_content() or "")[:200]
                except Exception:
                    pass

                results.append(
                    DorkResult(
                        platform=platform,
                        handle=handle,
                        url=_canonical_url(platform, handle, href),
                        snippet=snippet.strip(),
                    )
                )

        except Exception as exc:
            logger.warning("[Dork] %s dork query failed: %s", platform, exc)

        finally:
            await page.close()
            # Do NOT close self._context — it is the shared persistent session

        return _deduplicate(results)


# ── Human Emulation ───────────────────────────────────────────────────────────


async def _human_type(page: Page, selector: str, text: str) -> None:
    """
    Click a field then type character-by-character at 50–150 ms per key,
    with occasional longer pauses (~8 % of keystrokes) to mimic hesitation.
    """
    await page.click(selector)
    await asyncio.sleep(_jitter(0.3, 0.7))
    for char in text:
        await page.keyboard.type(char)
        delay = random.randint(50, 150) / 1_000
        if random.random() < 0.08:  # stumble pause
            delay += random.uniform(0.2, 0.5)
        await asyncio.sleep(delay)


async def _curved_mouse_move(page: Page, x: int, y: int) -> None:
    """
    Move the mouse from the viewport centre to (x, y) along a quadratic
    Bézier arc with ±2 px jitter per step — robots move in straight lines,
    humans don't.

    Bézier formula: B(t) = (1-t)²·P0 + 2(1-t)t·P1 + t²·P2
    """
    vp = page.viewport_size or {"width": 1280, "height": 800}
    start_x = vp["width"] // 2
    start_y = vp["height"] // 2

    # Random arc control point (perpendicular offset from the direct path)
    mid_x = (start_x + x) / 2 + random.uniform(-60, 60)
    mid_y = (start_y + y) / 2 + random.uniform(-40, 40)

    steps = random.randint(18, 30)
    for i in range(steps + 1):
        t = i / steps
        bx = (1 - t) ** 2 * start_x + 2 * (1 - t) * t * mid_x + t**2 * x
        by = (1 - t) ** 2 * start_y + 2 * (1 - t) * t * mid_y + t**2 * y
        await page.mouse.move(bx + random.uniform(-2, 2), by + random.uniform(-2, 2))
        await asyncio.sleep(random.uniform(0.008, 0.022))


async def _human_scroll(page: Page, steps: int = 5) -> None:
    """
    Scroll in small, uneven increments (90–280 px) with brief pauses, as if
    reading results while moving. Occasionally scrolls slightly back up.
    """
    for _ in range(steps):
        delta = random.randint(90, 280)
        await page.mouse.wheel(0, delta)
        await asyncio.sleep(_jitter(0.25, 0.75))

    # ~35 % chance of a brief scroll-back (re-reading behaviour)
    if random.random() < 0.35:
        await page.mouse.wheel(0, -random.randint(40, 120))
        await asyncio.sleep(_jitter(0.3, 0.6))


# ── CAPTCHA Intercept ─────────────────────────────────────────────────────────


async def _is_captcha(page: Page) -> bool:
    """Return True if the current page looks like a CAPTCHA / unusual-traffic wall."""
    title = (await page.title()).lower()
    if any(sig in title for sig in _CAPTCHA_TITLES):
        return True
    try:
        return await page.query_selector(_CAPTCHA_SELECTOR) is not None
    except Exception:
        return False


async def _captcha_intercept(page: Page) -> None:
    """
    Pause execution so the operator can solve the CAPTCHA manually in the
    headed browser window.

    Primary:  page.pause() — opens Playwright Inspector; operator clicks "Resume".
    Fallback: blocks on terminal ENTER press if Inspector is unavailable.
    """
    try:
        await page.pause()
    except Exception:
        loop = asyncio.get_event_loop()
        await loop.run_in_executor(
            None,
            input,
            "\n[Obsidian] CAPTCHA detected — solve it in the browser window, "
            "then press ENTER to resume…\n",
        )
        await asyncio.sleep(2.0)


# ── Misc Helpers ──────────────────────────────────────────────────────────────


def _canonical_url(platform: str, handle: str, raw: str) -> str:
    bases = {
        "x": f"https://x.com/{handle}",
        "reddit": f"https://www.reddit.com/user/{handle}",
        "instagram": f"https://www.instagram.com/{handle}/",
        "linkedin": f"https://www.linkedin.com/company/{handle}/",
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


def _jitter(lo: float, hi: float) -> float:
    return lo + random.random() * (hi - lo)


async def _dismiss_consent(page: Page) -> None:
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

            loop.create_task(
                broadcast(
                    WSEvent(event="social_log", payload={"msg": msg, "level": level})
                )
            )
        except Exception:
            pass
