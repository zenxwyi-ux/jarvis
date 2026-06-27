from __future__ import annotations

import time
from urllib.parse import urlparse

from playwright.async_api import Browser, async_playwright

from obsidian.models import CrawlData

_CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

_PIXEL_SIGNATURES = ["fbq(", "gtag(", "ttq.", "_fbq", "snaptr(", "twq("]
_CHATBOT_SELECTORS = [
    "#intercom-container",
    ".drift-widget",
    "#crisp-chatbox",
    ".tidio-chat",
    "#hubspot-messages-iframe-container",
    "[data-testid='live-chat']",
]


def _extract_business_name(url: str, title: str) -> str:
    if title and title.strip():
        return title.split("|")[0].split("-")[0].strip()[:60]
    hostname = urlparse(url).hostname or url
    return hostname.replace("www.", "").split(".")[0].title()


class PlaywrightCrawler:
    def __init__(self) -> None:
        self._browser: Browser | None = None
        self._playwright_ctx: object | None = None

    async def start(self) -> None:
        self._playwright_ctx = await async_playwright().start()
        self._browser = await self._playwright_ctx.chromium.launch(headless=True)  # type: ignore[union-attr]

    async def stop(self) -> None:
        if self._browser:
            await self._browser.close()
        if self._playwright_ctx:
            await self._playwright_ctx.stop()  # type: ignore[union-attr]

    async def scrape(self, url: str) -> CrawlData:
        if not url.startswith(("http://", "https://")):
            url = "https://" + url

        context = await self._browser.new_context(user_agent=_CHROME_UA)  # type: ignore[union-attr]
        page = await context.new_page()

        try:
            t0 = time.monotonic()
            await page.goto(url, timeout=30_000, wait_until="domcontentloaded")
            load_time_ms = int((time.monotonic() - t0) * 1000)

            title = await page.title()
            meta_desc = await page.evaluate(
                "() => { const m = document.querySelector('meta[name=\"description\"]'); "
                "return m ? m.getAttribute('content') : ''; }"
            )
            body_text = await page.evaluate(
                "() => document.body ? document.body.innerText.slice(0, 800) : ''"
            )
            page_source = await page.content()

            has_pixel = any(sig in page_source for sig in _PIXEL_SIGNATURES)
            has_chatbot = False
            for sel in _CHATBOT_SELECTORS:
                el = await page.query_selector(sel)
                if el:
                    has_chatbot = True
                    break

            business_name = _extract_business_name(url, title)

            return CrawlData(
                url=url,
                business_name=business_name,
                title=title,
                meta_description=meta_desc or "",
                body_snippet=body_text or "",
                has_pixel=has_pixel,
                has_chatbot=has_chatbot,
                load_time_ms=load_time_ms,
            )

        except Exception as exc:
            return CrawlData(
                url=url,
                business_name=_extract_business_name(url, ""),
                title="",
                meta_description="",
                body_snippet="",
                has_pixel=False,
                has_chatbot=False,
                load_time_ms=0,
                error=str(exc)[:200],
            )
        finally:
            await page.close()
            await context.close()
