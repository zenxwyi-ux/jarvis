from __future__ import annotations

import asyncio


class RateLimiter:
    """Async semaphore-based rate limiter with a fixed delay between releases."""

    def __init__(self, delay: float = 2.0) -> None:
        self._semaphore = asyncio.Semaphore(1)
        self._delay = delay

    async def __aenter__(self) -> "RateLimiter":
        await self._semaphore.acquire()
        return self

    async def __aexit__(self, *_: object) -> None:
        await asyncio.sleep(self._delay)
        self._semaphore.release()
