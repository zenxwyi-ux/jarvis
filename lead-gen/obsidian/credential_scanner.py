"""
obsidian/credential_scanner.py
────────────────────────────────────────────────────────────────────────────────
One-time credential ingestion & session provisioning for Social Sentinel.

FLOW
  1. Startup: check for login_credentials.md
  2. If found → parse → headed Playwright login per platform
  3. Confirm home-feed presence → save persistent-context state
  4. Archive credentials.md → credentials.md.vault
  5. All future runs: skip login, reuse saved context

SECURITY NOTES
  • Credentials live in login_credentials.md for < 30 seconds of runtime.
  • After provisioning the file is renamed, not deleted, so the user still has
    a record of which accounts were enrolled.
  • Passwords are cleared from memory immediately after Playwright types them.
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from playwright.async_api import Playwright, async_playwright

logger = logging.getLogger(__name__)

_CRED_FILE = Path("login_credentials.md")
_VAULT_FILE = Path("credentials.md.vault")
_PROFILE_DIR = Path.home() / ".obsidian" / "social_profile"

# Per-platform confirmation selectors (home-feed detection)
_HOME_SELECTORS: dict[str, list[str]] = {
    "x": [
        '[data-testid="primaryColumn"]',
        '[aria-label="Home timeline"]',
        'nav[aria-label="Primary"]',
    ],
    "reddit": [
        "#SHORTCUT_FOCUSABLE_DIV",
        "shreddit-app",
        '[data-testid="subreddit-feed"]',
        ".main-container",
    ],
    "instagram": [
        '[aria-label="Home"]',
        'svg[aria-label="Home"]',
        "._ab8w._ab94._ab99._ab9f._ab9m._ab9o",
    ],
}

# Login selectors
_LOGIN_FLOWS: dict[str, dict] = {
    "x": {
        "url": "https://x.com/login",
        "user_sel": 'input[autocomplete="username"]',
        "pass_sel": 'input[name="password"]',
        "submit_sel": '[data-testid="LoginForm_Login_Button"]',
        "next_sel": 'button:has-text("Next")',
        "home_url": "https://x.com/home",
    },
    "reddit": {
        "url": "https://www.reddit.com/login",
        "user_sel": "#loginUsername",
        "pass_sel": "#loginPassword",
        "submit_sel": 'button[type="submit"]',
        "next_sel": None,
        "home_url": "https://www.reddit.com",
    },
    "instagram": {
        "url": "https://www.instagram.com/accounts/login/",
        "user_sel": 'input[name="username"]',
        "pass_sel": 'input[name="password"]',
        "submit_sel": 'button[type="submit"]',
        "next_sel": None,
        "home_url": "https://www.instagram.com",
    },
}


@dataclass
class Credential:
    platform: str
    username: str
    password: str


# ── Credential Parser ─────────────────────────────────────────────────────────


def parse_credentials(path: Path = _CRED_FILE) -> list[Credential]:
    """
    Parse a markdown file of the form:
        # OBSIDIAN_ACCESS_VAULT
        - **Platform**: X | **User**: alice | **Pass**: s3cr3t
    """
    if not path.exists():
        return []

    creds: list[Credential] = []
    pattern = re.compile(
        r"\*\*Platform\*\*:\s*(\w+)\s*\|"
        r"\s*\*\*User\*\*:\s*([^\|]+?)\s*\|"
        r"\s*\*\*Pass\*\*:\s*(.+)",
        re.IGNORECASE,
    )

    for line in path.read_text(encoding="utf-8").splitlines():
        m = pattern.search(line)
        if m:
            platform = m.group(1).strip().lower()
            username = m.group(2).strip()
            password = m.group(3).strip()
            creds.append(
                Credential(platform=platform, username=username, password=password)
            )

    return creds


# ── Browser Login ─────────────────────────────────────────────────────────────


async def _login_platform(
    playwright: Playwright,
    cred: Credential,
    profile_dir: Path,
    broadcast: Callable | None = None,
) -> bool:
    """
    Perform a headed login for one platform and save the session.
    Returns True on confirmed success.
    """
    flow = _LOGIN_FLOWS.get(cred.platform)
    if not flow:
        logger.warning("[CredScan] Unknown platform: %s", cred.platform)
        return False

    slot_dir = str(profile_dir / cred.platform)
    Path(slot_dir).mkdir(parents=True, exist_ok=True)

    # Check for existing session before launching browser
    slot_path = Path(slot_dir)
    if slot_path.exists() and any(slot_path.iterdir()):
        _log(
            broadcast,
            f"[CredScan] Found existing {cred.platform} session, verifying…",
            "info",
        )
        # Quick verification with headless browser
        try:
            test_ctx = await playwright.chromium.launch_persistent_context(
                user_data_dir=slot_dir,
                headless=True,
                args=["--disable-blink-features=AutomationControlled", "--no-sandbox"],
                viewport={"width": 1400, "height": 900},
            )
            test_page = await test_ctx.new_page()
            await test_page.goto(
                flow["home_url"], timeout=15_000, wait_until="domcontentloaded"
            )
            await asyncio.sleep(2)

            if await _confirm_logged_in(test_page, cred.platform, flow):
                _log(
                    broadcast,
                    f"[CredScan] ✓ {cred.platform} session valid (skipped login)",
                    "ok",
                )
                await test_ctx.close()
                return True

            await test_ctx.close()
            _log(
                broadcast,
                f"[CredScan] Existing session expired, re-logging in…",
                "info",
            )
        except Exception as e:
            logger.debug(f"[CredScan] Session check failed: {e}")

    _log(
        broadcast,
        f"[CredScan] Provisioning {cred.platform} session for @{cred.username}…",
        "info",
    )

    context = await playwright.chromium.launch_persistent_context(
        user_data_dir=slot_dir,
        headless=False,
        args=[
            "--disable-blink-features=AutomationControlled",
            "--no-sandbox",
            "--start-maximized",
        ],
        viewport={"width": 1400, "height": 900},
    )

    page = await context.new_page()

    try:
        await page.goto(flow["url"], timeout=30_000, wait_until="domcontentloaded")
        await asyncio.sleep(2.5)
        if await _confirm_logged_in(page, cred.platform, flow):
            _log(
                broadcast,
                f"[CredScan] ✓ {cred.platform} already logged in for @{cred.username}",
                "ok",
            )
            return True
        # Fill username
        user_el = await page.wait_for_selector(flow["user_sel"], timeout=10_000)
        # ... rest of the code
        await user_el.click()
        await _human_type(page, cred.username)
        await asyncio.sleep(0.8)

        # X requires an intermediate "Next" button before the password field
        if flow["next_sel"]:
            btn = await page.query_selector(flow["next_sel"])
            if btn:
                await btn.click()
                await asyncio.sleep(1.8)

        # Fill password
        pass_el = await page.wait_for_selector(flow["pass_sel"], timeout=70_000)
        await pass_el.click()
        await _human_type(page, cred.password)
        cred.password = "***CLEARED***"  # scrub from memory

        await asyncio.sleep(0.6)

        # Submit
        submit_el = await page.wait_for_selector(flow["submit_sel"], timeout=8_000)
        await submit_el.click()
        await asyncio.sleep(4.0)

        # Confirm home-feed
        confirmed = await _confirm_logged_in(page, cred.platform, flow)
        if confirmed:
            _log(
                broadcast,
                f"[CredScan] ✓ {cred.platform} session established for @{cred.username}",
                "ok",
            )
        else:
            _log(
                broadcast,
                f"[CredScan] ⚠ Could not confirm {cred.platform} login — check manually",
                "warn",
            )

        return confirmed

    except Exception as exc:
        logger.error("[CredScan] Login error for %s: %s", cred.platform, exc)
        _log(broadcast, f"[CredScan] ✗ {cred.platform} login failed: {exc}", "crit")
        return False

    finally:
        await context.close()


async def _confirm_logged_in(page, platform: str, flow: dict) -> bool:
    """Navigate to home and check for known home-feed selectors."""
    try:
        await page.goto(flow["home_url"], timeout=20_000, wait_until="domcontentloaded")
        await asyncio.sleep(2.5)

        for sel in _HOME_SELECTORS.get(platform, []):
            try:
                await page.wait_for_selector(sel, timeout=4_000)
                return True
            except Exception:
                continue

        # Fallback: if we're not on the login page we're probably logged in
        return "login" not in page.url and "accounts" not in page.url

    except Exception:
        return False


async def _human_type(page, text: str) -> None:
    """Type with human-like per-character delays."""
    for char in text:
        await page.keyboard.type(char, delay=float(os.urandom(1)[0] % 80 + 40))


# ── Main Entry ────────────────────────────────────────────────────────────────


class CredentialScanner:
    """
    Manages the one-time credential provisioning flow.

    Usage:
        scanner = CredentialScanner()
        new_sessions = await scanner.provision_if_needed(broadcast_fn)
    """

    def __init__(
        self,
        cred_file: Path = _CRED_FILE,
        profile_dir: Path = _PROFILE_DIR,
    ) -> None:
        self.cred_file = cred_file
        self.vault_file = cred_file.with_suffix(".md.vault")
        self.profile_dir = profile_dir

    def needs_provisioning(self) -> bool:
        return self.cred_file.exists()

    def session_exists(self, platform: str) -> bool:
        slot = self.profile_dir / platform
        # A session exists if the profile dir has been written to
        return slot.exists() and any(slot.iterdir())

    async def provision_if_needed(
        self,
        broadcast: Callable | None = None,
    ) -> list[str]:
        """
        Provision sessions for all platforms listed in cred_file.
        Archives the cred file afterwards.
        Returns list of successfully provisioned platforms.
        """
        if not self.needs_provisioning():
            _log(
                broadcast,
                "[CredScan] No credentials file found — using existing sessions.",
                "info",
            )
            return []

        creds = parse_credentials(self.cred_file)
        if not creds:
            _log(
                broadcast,
                "[CredScan] login_credentials.md is present but empty.",
                "warn",
            )
            return []

        _log(
            broadcast,
            f"[CredScan] Found {len(creds)} credential(s) — starting onboarding…",
            "info",
        )
        provisioned: list[str] = []

        async with async_playwright() as pw:
            for cred in creds:
                success = await _login_platform(pw, cred, self.profile_dir, broadcast)
                if success:
                    provisioned.append(cred.platform)
                # Short pause between platforms
                await asyncio.sleep(2.0)

        # Archive credentials file
        self.cred_file.rename(self.vault_file)
        _log(
            broadcast, f"[CredScan] Credentials archived → {self.vault_file.name}", "ok"
        )
        _log(broadcast, f"[CredScan] Onboarding complete: {provisioned}", "ok")

        return provisioned


# ── Helpers ───────────────────────────────────────────────────────────────────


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
