# OBSIDIAN SENTINEL // CORE OPERATING MANIFEST

## 1. STRATEGIC IDENTITY
- **Agentic Arbitrage**: Replaces a 20-person sales floor with a 5-person "Operator" team.
- **99% Margins**: Deterministic Playwright scraping + Groq (Llama-3.3-70b) "Logic Overlay" (max 200 tokens/draft).
- **Zero-Footprint**: No paid SaaS APIs where free-tier alternatives (PSI API) or local scrapers exist.

## 2. TECHNICAL ARCHITECTURE (BACKEND)
- **FastAPI / Uvicorn**: Dashboard served at localhost:5000.
- **Browser Persistence**: `launch_persistent_context` at `~/.obsidian/gmail_profile` and `~/.obsidian/social_profile`.
- **Social Sentinel Logic**:
  - `GMBScraper.harvest(niche, city)`: Uses aria-label selectors (2026 GMB layout).
  - `SocialSentinel.onboard()`: Reads `login_credentials.md` ONCE, then renames to `.vault`.
  - **Behavioral Mimicry**: Randomized `asyncio.sleep(3, 7)`, non-linear mouse paths, and "Dorking" via Google to find profiles.
- **Audit Pipeline**: `crawler.py` (pixel/chatbot check) -> `pagespeed.py` (PSI API) -> `serp.py` (rank check) -> `auditor.py` (Groq PAS draft).

## 3. FRONTEND SPEC (SOC DESIGN SYSTEM)
- **Background**: `#040408` (OLED-optimized void).
- **Typography**: `Space Grotesk` (UI) / `Space Mono` (Data).
- **Components**: Double-bezel cards (outer border -> inner background).
- **Motion**: `cubic-bezier(0.34, 1.56, 0.64, 1)` (The "Sentinel Bounce").
- **Tab Layout**: MONITOR | DISCOVER | MANUAL | SOCIAL | LEADS.

## 4. CURRENT "INTERRUPT" STATE
- **RESOLVED**: SOCIAL tab wiring — `/social/drafts` endpoint, WS event handlers, `loadSocialDrafts()`, Refresh button, and `DorkResult.to_dict()` all added.
- **RESOLVED**: GMB Loop CRITICAL REFACTOR — all 4 items implemented (recursive feed detection, aria-label sniping, dynamic re-scan + seen_urls Set, panel recovery soft-reset, active worker logging).
- **Next**: GMB Sniper Expansion (parallel tabs) and Data Persistence for `lead.category` propagation.