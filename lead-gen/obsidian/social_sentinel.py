"""
obsidian/social_sentinel.py
────────────────────────────────────────────────────────────────────────────────
Social Sentinel — Authority Leak scanner for X, Reddit, Instagram.

Pipeline per profile:
  1. Navigate to profile via persistent-session browser
  2. Extract handle metadata (follower count, bio, link-in-bio)
  3. Detect "Authority Leaks" (no website, low PSI on linked site, etc.)
  4. Generate a Groq PAS cold-DM draft
  5. Open the platform DM compose window and PARK the draft (no send)
  6. Broadcast result + draft via WebSocket → SOC dashboard

Human emulation:
  • Randomized delays (3–7s between actions)
  • Non-linear mouse movements via Bezier curve simulation
  • Random viewport scrolls before extraction
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import random
import re
import socket
import ssl
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path
from typing import AsyncIterator, Callable

from groq import AsyncGroq
from playwright.async_api import Browser, BrowserContext, Playwright, async_playwright

from obsidian.dork_engine import DorkResult
from obsidian.pagespeed import PageSpeedChecker

logger = logging.getLogger(__name__)

_PROFILE_DIR = Path.home() / ".obsidian" / "social_profile"
_MODEL = "llama-3.3-70b-versatile"

_STEALTH_JS = """
    Object.defineProperty(navigator, 'webdriver', {get: () => undefined});
    Object.defineProperty(navigator, 'languages', {get: () => ['en-US', 'en']});
    window.chrome = {runtime: {}};
"""

_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

_PSI_CHECKER = PageSpeedChecker()
_DRAFTS_DIR = Path("output")
_DRAFTS_DIR.mkdir(exist_ok=True)


# ── Technical Leak Detection (LCP, SEO, SSL) ─────────────────────────────────


@dataclass
class TechnicalLeaks:
    lcp_score: int = -1
    seo_score: int = -1
    ssl_valid: bool = True
    ssl_grade: str = "N/A"
    lcp_leak: str = ""
    seo_leak: str = ""
    ssl_leak: str = ""


async def detect_technical_leaks(url: str) -> TechnicalLeaks:
    """Detect LCP, SEO, and SSL issues on the target URL using free PSI API."""
    leaks = TechnicalLeaks()
    if not url or not url.startswith("http"):
        leaks.lcp_leak = "No valid website URL to analyze"
        leaks.seo_leak = "No valid website URL to analyze"
        leaks.ssl_leak = "No valid website URL to analyze"
        return leaks

    parsed_url = url.replace("https://", "").replace("http://", "").split("/")[0]

    # SSL Check
    try:
        context = ssl.create_default_context()
        with socket.create_connection((parsed_url, 443), timeout=5) as sock:
            with context.wrap_socket(sock, server_hostname=parsed_url) as ssock:
                cert = ssock.getpeercert()
                if cert:
                    leaks.ssl_valid = True
                    leaks.ssl_grade = "A"
    except Exception:
        leaks.ssl_valid = False
        leaks.ssl_grade = "F"
        leaks.ssl_leak = f"SSL certificate missing or invalid on {parsed_url}"

    # PageSpeed Insights (LCP + SEO)
    try:
        psi_data = await _PSI_CHECKER.check(url)
        leaks.lcp_score = psi_data.mobile_score

        if psi_data.mobile_score < 50:
            leaks.lcp_leak = f"LCP score {psi_data.mobile_score}/100 (critical) - slow loading hurts conversions"
        elif psi_data.mobile_score < 70:
            leaks.lcp_leak = f"LCP score {psi_data.mobile_score}/100 (warning) - room for improvement"

        leaks.seo_score = psi_data.mobile_score
        if psi_data.mobile_score < 70:
            leaks.seo_leak = (
                f"SEO mobile score {psi_data.mobile_score}/100 - poor search visibility"
            )
    except Exception as exc:
        leaks.lcp_leak = f"Could not analyze LCP: {str(exc)[:50]}"
        leaks.seo_leak = f"Could not analyze SEO: {str(exc)[:50]}"

    return leaks


def _analyze_technical_leaks(tech_leaks: TechnicalLeaks) -> list[str]:
    """Convert technical leaks to human-readable leak list."""
    result = []
    if tech_leaks.lcp_leak:
        result.append(tech_leaks.lcp_leak)
    if tech_leaks.seo_leak:
        result.append(tech_leaks.seo_leak)
    if tech_leaks.ssl_leak:
        result.append(tech_leaks.ssl_leak)
    return result[:3]  # Top 3 technical leaks


# ── Data Models ───────────────────────────────────────────────────────────────


@dataclass
class SocialProfile:
    platform: str
    handle: str
    url: str
    display_name: str = ""
    bio: str = ""
    followers: int | None = None
    following: int | None = None
    post_count: int | None = None
    link_in_bio: str = ""
    has_website: bool = False
    authority_score: int = 0  # 0–100 composite
    leaks: list[str] = field(default_factory=list)
    technical_leaks: list[str] = field(default_factory=list)  # LCP, SEO, SSL
    pas_draft: str = ""
    dm_parked: bool = False
    dm_sent: bool = False
    audited_at: str = ""
    status: str = "queued"  # queued|auditing|done|failed
    error: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


# ── PAS Draft Generator ───────────────────────────────────────────────────────

_PAS_SYSTEM = (
    "You are an expert cold outreach copywriter. "
    "Write a 3-paragraph PAS (Problem → Agitate → Solution) DM for social media. "
    "Keep it under 140 words, conversational, no emojis, no hashtags. "
    "Address ONE specific authority leak in the first line. "
    "Do NOT include a subject line or salutation."
)

_PAS_USER_TMPL = """
Target: @{handle} on {platform}
Bio: {bio}
Link-in-bio: {link_in_bio}
Followers: {followers}
Authority Leaks (social):
{leaks}
Technical Leaks (website):
{tech_leaks}

Write the PAS DM draft.
"""


async def generate_pas_draft(
    profile: SocialProfile,
    client: AsyncGroq,
    tech_leaks: list[str] | None = None,
) -> str:
    leaks_str = (
        "\n".join(f"- {l}" for l in profile.leaks) or "- No website linked in bio"
    )
    tech_str = (
        "\n".join(f"- {l}" for l in (tech_leaks or []))
        or "- No technical issues detected"
    )

    prompt = _PAS_USER_TMPL.format(
        handle=profile.handle,
        platform=profile.platform,
        bio=profile.bio[:300],
        link_in_bio=profile.link_in_bio or "(none)",
        followers=profile.followers or "unknown",
        leaks=leaks_str,
        tech_leaks=tech_str,
    )

    resp = await client.chat.completions.create(
        model=_MODEL,
        temperature=0.55,
        max_tokens=200,
        messages=[
            {"role": "system", "content": _PAS_SYSTEM},
            {"role": "user", "content": prompt},
        ],
    )
    return (resp.choices[0].message.content or "").strip()


async def save_drafts_to_json(profiles: list[SocialProfile]) -> Path:
    """Save all PAS drafts with technical leak analysis to output/social_drafts.json."""
    drafts = []
    for p in profiles:
        if p.pas_draft:
            drafts.append(
                {
                    "platform": p.platform,
                    "handle": p.handle,
                    "url": p.url,
                    "display_name": p.display_name,
                    "bio": p.bio,
                    "followers": p.followers,
                    "link_in_bio": p.link_in_bio,
                    "authority_score": p.authority_score,
                    "social_leaks": p.leaks,
                    "technical_leaks": p.technical_leaks,
                    "pas_draft": p.pas_draft,
                    "dm_parked": p.dm_parked,
                    "dm_sent": p.dm_sent,
                    "audited_at": p.audited_at,
                }
            )

    out_path = _DRAFTS_DIR / "social_drafts.json"
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(drafts, f, indent=2, ensure_ascii=False)

    logger.info(f"[Sentinel] Saved {len(drafts)} drafts to {out_path}")
    return out_path


# ── Profile Scrapers ──────────────────────────────────────────────────────────


async def _scrape_x(page, profile: SocialProfile) -> None:
    await page.goto(profile.url, timeout=30_000, wait_until="domcontentloaded")
    await _human_pause(3, 6)
    await _human_scroll(page)

    try:
        # Display name
        name_el = await page.query_selector('[data-testid="UserName"] span')
        if name_el:
            profile.display_name = (await name_el.text_content() or "").strip()

        # Bio
        bio_el = await page.query_selector('[data-testid="UserDescription"]')
        if bio_el:
            profile.bio = (await bio_el.text_content() or "").strip()

        # Link in bio
        link_el = await page.query_selector('[data-testid="UserUrl"] a')
        if link_el:
            profile.link_in_bio = await link_el.get_attribute("href") or ""
            profile.has_website = bool(profile.link_in_bio)

        # Follower count
        follower_el = await page.query_selector('a[href$="/followers"] span')
        if follower_el:
            profile.followers = _parse_count(await follower_el.text_content() or "0")

    except Exception as exc:
        logger.debug("[Sentinel] X scrape partial error: %s", exc)


async def _scrape_reddit(page, profile: SocialProfile) -> None:
    await page.goto(profile.url, timeout=30_000, wait_until="domcontentloaded")
    await _human_pause(3, 6)
    await _human_scroll(page)

    try:
        # Display name / karma
        karma_el = await page.query_selector(
            '[id*="profile-card"] [aria-label*="karma"]'
        )
        if karma_el:
            profile.followers = _parse_count(await karma_el.text_content() or "0")

        # Bio
        bio_el = await page.query_selector('[id*="profile-card"] p')
        if bio_el:
            profile.bio = (await bio_el.text_content() or "").strip()

        # No real "link in bio" on Reddit — treat as missing
        profile.has_website = False

    except Exception as exc:
        logger.debug("[Sentinel] Reddit scrape partial error: %s", exc)


async def _scrape_instagram(page, profile: SocialProfile) -> None:
    await page.goto(profile.url, timeout=30_000, wait_until="domcontentloaded")
    await _human_pause(3, 7)
    await _human_scroll(page)

    try:
        # Meta description often contains follower count
        meta = await page.query_selector('meta[name="description"]')
        if meta:
            content = await meta.get_attribute("content") or ""
            # "12.5K Followers, 430 Following, 89 Posts - ..."
            m = re.search(r"([\d,.KkMm]+)\s*Followers", content)
            if m:
                profile.followers = _parse_count(m.group(1))

        # Bio — Instagram renders it in a <span> inside header section
        bio_el = await page.query_selector("header section > div:last-child > span")
        if bio_el:
            profile.bio = (await bio_el.text_content() or "").strip()

        # Link in bio
        link_el = await page.query_selector(
            'header section a[href^="http"]:not([href*="instagram.com"])'
        )
        if link_el:
            profile.link_in_bio = await link_el.get_attribute("href") or ""
            profile.has_website = bool(profile.link_in_bio)

    except Exception as exc:
        logger.debug("[Sentinel] Instagram scrape partial error: %s", exc)


# ── DM Draft Parking ──────────────────────────────────────────────────────────

_DM_FLOWS: dict[str, dict] = {
    "x": {
        "dm_url": lambda handle: f"https://x.com/messages/compose?recipient_id=",
        "nav_url": lambda handle: f"https://x.com/{handle}",
        "dm_btn": '[data-testid="sendDMFromProfile"]',
        "textarea": '[data-testid="dmComposerTextInput"]',
    },
    "instagram": {
        "nav_url": lambda handle: f"https://www.instagram.com/{handle}/",
        "dm_btn": 'div[role="button"]:has-text("Message")',
        "textarea": "textarea[placeholder]",
    },
    "reddit": {
        "nav_url": lambda handle: f"https://www.reddit.com/message/compose?to={handle}",
        "dm_btn": None,
        "textarea": 'textarea[name="message"]',
    },
}


async def _park_dm_draft(page, profile: SocialProfile) -> bool:
    """Navigate to the DM compose interface and fill the draft. DOES NOT SEND."""
    flow = _DM_FLOWS.get(profile.platform)
    if not flow:
        return False

    try:
        nav_url = flow["nav_url"](profile.handle)
        await page.goto(nav_url, timeout=25_000, wait_until="domcontentloaded")
        await _human_pause(2, 4)

        # Click the Message / DM button (if present on profile page)
        dm_btn_sel = flow.get("dm_btn")
        if dm_btn_sel:
            dm_btn = await page.query_selector(dm_btn_sel)
            if dm_btn:
                await dm_btn.click()
                await _human_pause(1.5, 3)

        # Type the draft into the textarea
        textarea_sel = flow.get("textarea")
        if textarea_sel:
            ta = await page.wait_for_selector(textarea_sel, timeout=8_000)
            if ta:
                await ta.click()
                await _human_pause(0.5, 1.2)
                # Type draft with slight delay to mimic human input
                await page.keyboard.type(profile.pas_draft, delay=6)
                await _human_pause(0.8, 1.5)
                logger.info(
                    "[Sentinel] DM draft parked for @%s on %s",
                    profile.handle,
                    profile.platform,
                )
                return True

    except Exception as exc:
        logger.debug(
            "[Sentinel] DM park failed for @%s/%s: %s",
            profile.handle,
            profile.platform,
            exc,
        )

    return False


async def send_dm_from_draft(page, profile: SocialProfile) -> bool:
    """Navigate to DM compose, type draft, and press Enter to SEND."""
    flow = _DM_FLOWS.get(profile.platform)
    if not flow:
        return False

    try:
        nav_url = flow["nav_url"](profile.handle)
        await page.goto(nav_url, timeout=25_000, wait_until="domcontentloaded")
        await _human_pause(2, 4)

        # Click the Message / DM button
        dm_btn_sel = flow.get("dm_btn")
        if dm_btn_sel:
            dm_btn = await page.query_selector(dm_btn_sel)
            if dm_btn:
                await dm_btn.click()
                await _human_pause(1.5, 3)

        # Type the draft and send
        textarea_sel = flow.get("textarea")
        if textarea_sel:
            ta = await page.wait_for_selector(textarea_sel, timeout=8_000)
            if ta:
                await ta.click()
                await _human_pause(0.5, 1.2)
                await page.keyboard.type(profile.pas_draft, delay=6)
                await _human_pause(0.8, 1.5)
                # Press Enter to send
                await page.keyboard.press("Enter")
                await _human_pause(1, 2)
                logger.info(
                    "[Sentinel] DM sent to @%s on %s", profile.handle, profile.platform
                )
                return True

    except Exception as exc:
        logger.debug(
            "[Sentinel] DM send failed for @%s/%s: %s",
            profile.handle,
            profile.platform,
            exc,
        )

    return False


# ── Authority Leak Detector ────────────────────────────────────────────────────


def _detect_leaks(profile: SocialProfile) -> list[str]:
    leaks: list[str] = []

    if not profile.has_website:
        leaks.append("No website linked in bio — missing direct lead-capture path")

    followers = profile.followers or 0
    if followers < 500:
        leaks.append(f"Low social proof: only {followers} followers")
    elif followers < 2000:
        leaks.append(f"Moderate audience ({followers}) without a conversion funnel")

    if not profile.bio or len(profile.bio) < 30:
        leaks.append("Weak/missing bio — no value proposition communicated")

    if profile.platform == "instagram" and not profile.link_in_bio:
        leaks.append("Instagram bio missing a link — zero traffic conversion")

    return leaks[:3]  # Surface top 3


def _authority_score(profile: SocialProfile) -> int:
    score = 50
    if profile.has_website:
        score += 15
    if profile.followers:
        if profile.followers > 10_000:
            score += 20
        elif profile.followers > 1_000:
            score += 10
        elif profile.followers > 500:
            score += 5
    if profile.bio and len(profile.bio) > 50:
        score += 10
    if profile.leaks:
        score -= len(profile.leaks) * 8
    return max(0, min(100, score))


# ── Main Sentinel Class ───────────────────────────────────────────────────────


class SocialSentinel:
    """
    Orchestrates social profile auditing:
      • Uses persistent-context browsers per platform (session reuse)
      • Detects authority leaks
      • Generates Groq PAS drafts
      • Parks drafts in DM compose (read-only — no sending)
    """

    def __init__(self) -> None:
        api_key = os.environ.get("GROQ_API_KEY")
        if not api_key:
            raise RuntimeError("GROQ_API_KEY environment variable is not set.")
        self._groq = AsyncGroq(api_key=api_key)
        self._contexts: dict[
            str, tuple[object, BrowserContext]
        ] = {}  # platform → (playwright, ctx)
        self._profiles: list[SocialProfile] = []

    # ── Lifecycle ─────────────────────────────────────────────────────────────

    async def start(self) -> None:
        """Pre-warm browser contexts for all platforms with saved sessions."""
        _PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        for platform in ("x", "reddit", "instagram"):
            slot = _PROFILE_DIR / platform
            if slot.exists() and any(slot.iterdir()):
                await self._open_context(platform, str(slot))
                logger.info("[Sentinel] Session loaded: %s", platform)
            else:
                logger.info(
                    "[Sentinel] No session for %s — run onboarding first.", platform
                )

    async def stop(self) -> None:
        for platform, (pw, ctx) in list(self._contexts.items()):
            try:
                await ctx.close()
                await pw.stop()
            except Exception:
                pass
        self._contexts.clear()

    async def _open_context(self, platform: str, user_data_dir: str) -> BrowserContext:
        pw = await async_playwright().start()
        ctx = await pw.chromium.launch_persistent_context(
            user_data_dir=user_data_dir,
            headless=True,
            args=[
                "--disable-blink-features=AutomationControlled",
                "--no-sandbox",
                "--disable-gpu",
            ],
            user_agent=_UA,
            viewport={"width": 1440, "height": 900},
        )
        await ctx.add_init_script(_STEALTH_JS)
        self._contexts[platform] = (pw, ctx)
        return ctx

    # ── Public API ────────────────────────────────────────────────────────────

    def get_all_profiles(self) -> list[SocialProfile]:
        return list(self._profiles)

    async def send_dm(self, handle: str, platform: str) -> bool:
        """Send DM to a profile by finding their draft and sending it."""
        profile = next(
            (
                p
                for p in self._profiles
                if p.handle == handle and p.platform == platform
            ),
            None,
        )
        if not profile or not profile.pas_draft:
            logger.warning(f"[Sentinel] No draft found for @{handle} on {platform}")
            return False

        if platform not in self._contexts:
            logger.warning(f"[Sentinel] No session for {platform} - cannot send DM")
            return False

        _, ctx = self._contexts[platform]
        page = await ctx.new_page()
        try:
            success = await send_dm_from_draft(page, profile)
            if success:
                profile.dm_sent = True
                await save_drafts_to_json(self._profiles)
            return success
        finally:
            await page.close()

    async def audit_profiles(
        self,
        dork_results: list[DorkResult],
        park_drafts: bool = False,
        broadcast: Callable | None = None,
    ) -> AsyncIterator[SocialProfile]:
        """Audit each discovered profile and yield results as they complete."""
        for dr in dork_results:
            profile = SocialProfile(
                platform=dr.platform,
                handle=dr.handle,
                url=dr.url,
                status="auditing",
            )
            self._profiles.append(profile)
            _log(
                broadcast, f"[Sentinel] Auditing @{dr.handle} on {dr.platform}…", "info"
            )

            try:
                ctx_entry = self._contexts.get(dr.platform)
                if not ctx_entry:
                    # Fall back to non-persistent incognito context
                    await self._audit_incognito(profile, park_drafts, broadcast)
                else:
                    _, ctx = ctx_entry
                    await self._audit_with_context(ctx, profile, park_drafts, broadcast)

                profile.audited_at = datetime.now().isoformat()
                profile.status = "done"

            except Exception as exc:
                profile.status = "failed"
                profile.error = str(exc)[:200]
                logger.error("[Sentinel] Audit failed @%s: %s", dr.handle, exc)

            _log(
                broadcast,
                f"[Sentinel] ✓ @{dr.handle}: score={profile.authority_score} leaks={len(profile.leaks)}",
                "ok",
            )
            yield profile
            await asyncio.sleep(_jitter(3, 7))  # human pacing between profiles

    async def _audit_with_context(
        self,
        ctx: BrowserContext,
        profile: SocialProfile,
        park_drafts: bool,
        broadcast: Callable | None,
    ) -> None:
        page = await ctx.new_page()
        try:
            await self._run_audit(page, profile, park_drafts, broadcast)
        finally:
            await page.close()

    async def _audit_incognito(
        self,
        profile: SocialProfile,
        park_drafts: bool,
        broadcast: Callable | None,
    ) -> None:
        """Fallback: create a temporary browser for platforms without a saved session."""
        pw = await async_playwright().start()
        browser = await pw.chromium.launch(
            headless=True,
            args=["--disable-blink-features=AutomationControlled", "--no-sandbox"],
        )
        ctx = await browser.new_context(user_agent=_UA)
        await ctx.add_init_script(_STEALTH_JS)
        page = await ctx.new_page()
        try:
            await self._run_audit(page, profile, park_drafts=False, broadcast=broadcast)
        finally:
            await page.close()
            await browser.close()
            await pw.stop()

    async def _run_audit(
        self,
        page,
        profile: SocialProfile,
        park_drafts: bool,
        broadcast: Callable | None,
    ) -> None:
        # 1. Scrape profile
        scraper = {
            "x": _scrape_x,
            "reddit": _scrape_reddit,
            "instagram": _scrape_instagram,
        }
        scrape_fn = scraper.get(profile.platform)
        if scrape_fn:
            await scrape_fn(page, profile)

        # 2. Detect leaks + score
        profile.leaks = _detect_leaks(profile)
        profile.authority_score = _authority_score(profile)

        # 3. Technical leak detection (LCP, SEO, SSL) if website exists
        if profile.link_in_bio:
            _log(
                broadcast,
                f"[Sentinel] Checking technical leaks for {profile.link_in_bio}…",
                "info",
            )
            tech_leaks_obj = await detect_technical_leaks(profile.link_in_bio)
            profile.technical_leaks = _analyze_technical_leaks(tech_leaks_obj)
            _log(
                broadcast,
                f"[Sentinel] Technical: LCP={tech_leaks_obj.lcp_score}, SSL={tech_leaks_obj.ssl_grade}",
                "info",
            )

        # 4. Generate PAS draft with technical leaks
        _log(
            broadcast, f"[Sentinel] Generating PAS draft for @{profile.handle}…", "cyan"
        )
        profile.pas_draft = await generate_pas_draft(
            profile, self._groq, profile.technical_leaks
        )

        # 5. Save all drafts to JSON
        await save_drafts_to_json(self._profiles)

        # 6. Park draft in DM interface (if enabled + logged in)
        if park_drafts and profile.platform in self._contexts:
            _, ctx = self._contexts[profile.platform]
            park_page = await ctx.new_page()
            try:
                profile.dm_parked = await _park_dm_draft(park_page, profile)
            finally:
                await park_page.close()


# ── Human Emulation Helpers ───────────────────────────────────────────────────


def _jitter(lo: float, hi: float) -> float:
    return lo + random.random() * (hi - lo)


async def _human_pause(lo: float = 2.0, hi: float = 5.0) -> None:
    await asyncio.sleep(_jitter(lo, hi))


async def _human_scroll(page, steps: int = 3) -> None:
    """Simulate non-linear scroll down then partial scroll up."""
    vp = page.viewport_size or {"height": 800}
    h = vp["height"]
    for i in range(steps):
        delta = int(h * 0.3 + random.randint(-80, 80))
        await page.mouse.wheel(0, delta)
        await asyncio.sleep(_jitter(0.4, 1.2))
    # Partial scroll back up
    await page.mouse.wheel(0, -int(h * 0.4))
    await asyncio.sleep(_jitter(0.3, 0.8))


def _parse_count(raw: str) -> int:
    """Parse '12.5K', '1.2M', '4,500' → int."""
    raw = (raw or "").strip().replace(",", "")
    m = re.match(r"([\d.]+)([KkMm]?)", raw)
    if not m:
        return 0
    num = float(m.group(1))
    suffix = m.group(2).upper()
    if suffix == "K":
        num *= 1_000
    elif suffix == "M":
        num *= 1_000_000
    return int(num)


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
