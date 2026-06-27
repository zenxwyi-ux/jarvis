from __future__ import annotations

import asyncio
import logging
from urllib.parse import quote, urlparse

from playwright.async_api import Browser

from obsidian.models import SERPData

logger = logging.getLogger(__name__)

_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
_STEALTH_JS = """
    Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
    Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
    window.chrome = {runtime: {}};
"""
_CONSENT_LABELS = ["Accept all", "I agree", "Agree", "Tout accepter"]
_SERP_DEPTH = 10   # check top-10 positions


class SERPSentinel:
    """
    Checks Google's organic SERP to see if a domain holds a top-3 position
    for a given keyword. Uses the GMB scraper's stealth browser.
    """

    def __init__(self, browser: Browser) -> None:
        self._browser = browser

    async def check_rank(self, url: str, keyword: str) -> SERPData:
        domain = _bare_domain(url)
        search_url = (
            f"https://www.google.com/search"
            f"?q={quote(keyword)}&num={_SERP_DEPTH}&hl=en&gl=us&pws=0"
        )
        print(f"[SERP] Checking rank for {domain!r} — keyword: {keyword!r}")

        context = await self._browser.new_context(
            user_agent=_UA,
            locale="en-US",
            extra_http_headers={"Accept-Language": "en-US,en;q=0.9"},
        )
        await context.add_init_script(_STEALTH_JS)
        page = await context.new_page()

        try:
            await page.goto(search_url, timeout=25_000, wait_until="domcontentloaded")
            await _dismiss_consent(page)
            await asyncio.sleep(1.8)

            # Collect all external links from the organic results container
            links = await page.query_selector_all('#search a[href^="http"]')

            rank: int | None = None
            position = 0

            for link in links:
                href = await link.get_attribute("href") or ""
                if "google." in href:
                    continue
                # Skip ad containers (Google marks them with data-rw)
                is_ad = await link.evaluate(
                    "el => Boolean(el.closest('[data-rw]') || el.closest('.ads-ad'))"
                )
                if is_ad:
                    continue

                position += 1
                link_domain = _bare_domain(href)

                if link_domain == domain or link_domain.endswith(f".{domain}"):
                    rank = position
                    break

                if position >= _SERP_DEPTH:
                    break

            result = SERPData(
                keyword=keyword,
                rank=rank,
                in_top3=rank is not None and rank <= 3,
                is_critical=rank is None or rank > 3,
            )
            status = f"#{rank}" if rank else "not in top 10"
            print(f"[SERP] {domain} → {status} for '{keyword}'")
            return result

        except Exception as exc:
            logger.warning("[SERP] check_rank failed: %s", exc)
            return SERPData(keyword=keyword, rank=None, in_top3=False, is_critical=True)
        finally:
            await page.close()
            await context.close()


def _bare_domain(url: str) -> str:
    if not url.startswith("http"):
        url = "https://" + url
    hostname = urlparse(url).hostname or url
    return hostname.replace("www.", "").lower()


async def _dismiss_consent(page) -> None:
    for label in _CONSENT_LABELS:
        try:
            await page.click(f'button:has-text("{label}")', timeout=2_000)
            await asyncio.sleep(0.5)
            break
        except Exception:
            pass
