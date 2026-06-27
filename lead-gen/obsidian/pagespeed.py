from __future__ import annotations

import logging
import os

import httpx

from obsidian.models import PageSpeedData

logger = logging.getLogger(__name__)

_PSI_ENDPOINT = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"
_PSI_API_KEY = os.environ.get("PSI_API_KEY", "")
_CRITICAL_THRESHOLD = 50  # mobile score below this = CRITICAL LEAK
_WARNING_THRESHOLD = 70  # mobile score below this = WARNING


class PageSpeedChecker:
    """
    Calls Google's PageSpeed Insights API with optional API key for higher quota.
    Without key: ~100 requests/day per IP (free tier)
    With key: Higher quota based on API key quota
    """

    def __init__(self) -> None:
        self._client = httpx.AsyncClient(timeout=60.0)

    async def close(self) -> None:
        await self._client.aclose()

    async def check(self, url: str) -> PageSpeedData:
        try:
            mobile, desktop = await _parallel_check(self._client, url)
            m_score = _score(mobile)
            d_score = _score(desktop)
            fcp = _fcp(mobile)
            return PageSpeedData(
                mobile_score=m_score,
                desktop_score=d_score,
                fcp_label=fcp,
                is_critical=m_score < _CRITICAL_THRESHOLD,
            )
        except Exception as exc:
            logger.warning("[PSI] %s — %s", url, exc)
            return PageSpeedData(
                mobile_score=-1, desktop_score=-1, fcp_label="N/A", is_critical=False
            )


async def _parallel_check(client: httpx.AsyncClient, url: str) -> tuple[dict, dict]:
    import asyncio

    params = {"url": url, "strategy": "mobile"}
    if _PSI_API_KEY:
        params["key"] = _PSI_API_KEY
    m, d = await asyncio.gather(
        client.get(_PSI_ENDPOINT, params={**params, "strategy": "mobile"}),
        client.get(_PSI_ENDPOINT, params={**params, "strategy": "desktop"}),
    )
    m.raise_for_status()
    d.raise_for_status()
    return m.json(), d.json()


def _score(data: dict) -> int:
    try:
        return int(
            (data["lighthouseResult"]["categories"]["performance"]["score"] or 0) * 100
        )
    except (KeyError, TypeError):
        return -1


def _fcp(data: dict) -> str:
    try:
        return data["lighthouseResult"]["audits"]["first-contentful-paint"][
            "displayValue"
        ]
    except (KeyError, TypeError):
        return "N/A"
