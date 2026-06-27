Obsidian Lead Discovery System
🎯 Current Project Goal
Building Obsidian, a high-performance B2B lead generation engine that automates the "Hormozi Rule of 100." The system discovers, verifies, and audits marketing agencies across Google Maps and social SERPs (Instagram, X, LinkedIn).

🏗️ Core Architecture (discovery.py)
Orchestrator Pattern: A main visible browser context handles high-level navigation (Google Maps feed, Search Engine Result Pages).

Hydra/Worker Pattern: A separate, headless worker context manages parallel tasks (social bio expansion, website triage) using a semaphore capped at 5 concurrent tabs.

Engine Failover: Prioritized rotation: Maps → brave → bing → duckduckgo.

🛠️ Critical Features & Recent Logic Fixes
1. Social Deep-Extraction
Pattern Consistency: Updated regex logic to ensure group 1 always captures the handle/slug across all platforms (Instagram, X, LinkedIn, Reddit).

Path-Depth Gate: Implemented _SHALLOW_PATHS (e.g., /explore, /search, /p/) to ignore root domains and aggregation pages, preventing worker waste.

2. The "Hydra" Multi-Click Refactor (GMB)
The Problem: The script was exiting after one lead due to DOM shifts and "Auto-audit" traps.

The Fix:

Continuous re-scanning of div[role="article"] after every panel close.

Forced pagination via scrollBy(0, 1000) if no new leads are found in the current view.

Stateful tracking using seen_labels to ensure no duplicate processing.

3. Mandatory Triage & Categorization
The "Tap" Sequence: Before yielding, leads move to a pending_analysis buffer.

Verification: Workers navigate to the business website to check for 404s/parked domains.

Categorization: Scrapes H1, Title, and About text to assign niches (e.g., "Dental SEO", "Real Estate Agency").

📋 Current Working Todo
[x] RECURSIVE FEED DETECTION: scroll-and-retry on missing feed (up to 10 attempts, then exit)
[x] ARIA-LABEL SNIPING: a[href*="/maps/place/"] locator replaces div[role='article'] + Nv2PK classes
[x] DYNAMIC SCROLL & RE-SCAN: seen_urls Set + re-scan every 3 clicks for DOM reshuffle recovery
[x] PANEL RECOVERY: soft reset (Escape → search box click → retry) on failed panel open
[x] ACTIVE WORKER LOGGING: prints semaphore slot count before every expansion tab open
[x] Stabilize GMB Loop: Hydra logic now uses a[href*="/maps/place/"] locators + seen_urls dedup

[ ] GMB Sniper Expansion: Refactor _scrape_google_maps to use direct Maps URL navigation in parallel tabs instead of sequential clicks.
[ ] Data Persistence: Ensure lead.category correctly propagates from the triage worker back to the main DiscoveredLead model.
[ ] Environment Setup: Execution Policy is set to RemoteSigned (Scope: CurrentUser) for seamless NPM/PowerShell script execution.

🛑 Blockers / Known Issues
API Rate Limits: Switching to Opencode due to Claude's temporary session limits.

GMB Animation Latency: Requires _jitter and human-like delays to prevent "Soft-Blocks" where Google disables clicks.