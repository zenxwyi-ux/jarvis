from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from playwright.async_api import BrowserContext, Playwright, async_playwright

from obsidian.models import AuditResult

logger = logging.getLogger(__name__)

_PROFILE_DIR = str(Path.home() / ".obsidian" / "gmail_profile")
_GMAIL_URL   = "https://mail.google.com/mail/u/0/#inbox"


class GmailDrafter:
    """
    Persistent-session Gmail automation via Playwright user_data_dir.

    First run:  A visible Chrome window opens — sign in to your Google Workspace
                account manually. The session is saved to ~/.obsidian/gmail_profile/
                and reused on every subsequent run (no repeated login needed).

    Auto-draft: For every Critical audit result, composes a pre-filled PAS draft
                and links the PDF audit report in the body. Saves as draft
                (never sends without explicit user action).
    """

    def __init__(self) -> None:
        self._playwright: Playwright | None = None
        self._context: BrowserContext | None = None

    async def start(self) -> None:
        Path(_PROFILE_DIR).mkdir(parents=True, exist_ok=True)
        self._playwright = await async_playwright().start()
        # launch_persistent_context saves cookies/localStorage across sessions
        self._context = await self._playwright.chromium.launch_persistent_context(
            user_data_dir=_PROFILE_DIR,
            headless=False,   # Gmail requires a visible window for OAuth & compose
            args=[
                "--disable-blink-features=AutomationControlled",
                "--no-sandbox",
                "--start-maximized",
                "--disable-infobars",
            ],
            viewport={"width": 1440, "height": 900},
        )
        logger.info("[Gmail] Session profile: %s", _PROFILE_DIR)
        print(f"[Gmail] Browser started — profile saved at: {_PROFILE_DIR}")

    async def stop(self) -> None:
        if self._context:
            await self._context.close()
        if self._playwright:
            await self._playwright.stop()

    async def draft_for_result(self, result: AuditResult, recipient: str = "") -> bool:
        """Compose a pre-filled Gmail draft for a Critical audit result."""
        if not self._context:
            raise RuntimeError("Call GmailDrafter.start() first.")

        critical_leaks = [lk for lk in result.leaks if lk.severity in ("CRITICAL", "HIGH")]
        subject = (
            f"⚠ {result.business_name} — "
            f"{len(critical_leaks)} Critical Conversion Issue(s) Identified"
        )

        body_parts = [
            result.email_draft,
            "",
            "─" * 52,
            "AUDIT EVIDENCE ATTACHED",
        ]
        if result.mobile_score is not None and result.mobile_score >= 0:
            body_parts.append(f"  Mobile PageSpeed Score : {result.mobile_score}/100")
        if result.serp_rank is not None:
            body_parts.append(f"  Google Ranking         : #{result.serp_rank}")
        else:
            body_parts.append("  Google Ranking         : Not in top 10")
        if result.pdf_path and Path(result.pdf_path).exists():
            body_parts.append(f"  Full PDF Report        : {result.pdf_path}")
        body_parts += ["─" * 52, "", "Obsidian Audit System — obsidian.local"]

        body = "\n".join(body_parts)
        return await self._compose(recipient, subject, body)

    async def _compose(self, to: str, subject: str, body: str) -> bool:
        page = await self._context.new_page()  # type: ignore[union-attr]
        try:
            print("[Gmail] Navigating to inbox…")
            await page.goto(_GMAIL_URL, timeout=30_000, wait_until="domcontentloaded")
            await asyncio.sleep(2.5)

            # Detect if login is required
            if "accounts.google.com" in page.url:
                print(
                    "[Gmail] ⚠  Not signed in. "
                    "Please sign into your Google Workspace account in the browser window. "
                    "Waiting up to 90 seconds…"
                )
                for _ in range(90):
                    await asyncio.sleep(1)
                    if "mail.google.com" in page.url:
                        break
                else:
                    logger.warning("[Gmail] Login timeout — draft skipped")
                    return False

            # Click Compose
            print("[Gmail] Clicking Compose…")
            compose_sel = (
                'div[gh="cm"], '
                'div.T-I.T-I-KE.L3, '
                '[data-tooltip="Compose"], '
                '[aria-label="Compose"]'
            )
            compose_btn = await page.wait_for_selector(compose_sel, timeout=12_000)
            if not compose_btn:
                logger.warning("[Gmail] Compose button not found")
                return False
            await compose_btn.click()
            await asyncio.sleep(1.8)

            # Fill To
            if to:
                to_sel = 'textarea[name="to"], input[name="to"], [aria-label="To"]'
                to_el = await page.wait_for_selector(to_sel, timeout=6_000)
                if to_el:
                    await to_el.click()
                    await to_el.type(to)
                    await page.keyboard.press("Tab")
                    await asyncio.sleep(0.4)

            # Fill Subject
            subj_el = await page.query_selector('input[name="subjectbox"]')
            if subj_el:
                await subj_el.click()
                await subj_el.fill(subject)
                await asyncio.sleep(0.3)

            # Fill Body
            body_sel = (
                'div[aria-label="Message Body"], '
                'div[g_editable="true"], '
                'div.Am[contenteditable="true"]'
            )
            body_el = await page.query_selector(body_sel)
            if body_el:
                await body_el.click()
                await asyncio.sleep(0.3)
                # Type with a micro-delay to simulate human input
                await page.keyboard.type(body, delay=4)

            await asyncio.sleep(1.2)

            # Save draft — close the compose window; Gmail auto-saves
            close_sel = (
                '[data-tooltip="Save & close"], '
                '[aria-label="Save & close"], '
                'img[aria-label="Close"]'
            )
            close_btn = await page.query_selector(close_sel)
            if close_btn:
                await close_btn.click()
            else:
                await page.keyboard.press("Escape")

            await asyncio.sleep(1.5)
            logger.info("[Gmail] ✓ Draft saved: %s", subject[:70])
            print(f"[Gmail] ✓ Draft saved: {subject[:70]}")
            return True

        except Exception as exc:
            logger.error("[Gmail] compose error: %s", exc)
            print(f"[Gmail] ✗ Draft failed: {exc}")
            return False
        finally:
            await page.close()
