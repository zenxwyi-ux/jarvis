from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

from fastapi import (
    BackgroundTasks,
    FastAPI,
    File,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from obsidian.auditor import GroqAuditor
from obsidian.crawler import PlaywrightCrawler
from obsidian.credential_scanner import CredentialScanner
from obsidian.discovery import GMBScraper
from obsidian.dork_engine import DorkEngine
from obsidian.exporter import CSVExporter, PDFExporter
from obsidian.gmail_drafter import GmailDrafter
from obsidian.mailer import EmailDrafter
from obsidian.models import (
    AuditResult,
    DiscoveredLead,
    LeadStatus,
    RetainerLead,
    WSEvent,
)
from obsidian.query_router import route_query, build_social_dork, build_profile_dork
from obsidian.monitor import MonitorEngine
from obsidian.pagespeed import PageSpeedChecker
from obsidian.rate_limiter import RateLimiter
from obsidian.serp import SERPSentinel
from obsidian.social_sentinel import SocialSentinel

_OUTPUT_DIR = Path("output")
_OUTPUT_DIR.mkdir(exist_ok=True)
_CSV_PATH = _OUTPUT_DIR / "leads.csv"

# Enable auto Gmail-drafting for CRITICAL results via env var
_GMAIL_AUTO = os.environ.get("OBSIDIAN_GMAIL_AUTO", "0") == "1"


class ConnectionManager:
    def __init__(self) -> None:
        self._connections: list[WebSocket] = []

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._connections.append(ws)

    def disconnect(self, ws: WebSocket) -> None:
        if ws in self._connections:
            self._connections.remove(ws)

    async def broadcast(self, event: WSEvent) -> None:
        msg = event.to_json()
        dead: list[WebSocket] = []
        for ws in self._connections:
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._connections.remove(ws)


manager = ConnectionManager()
crawler = PlaywrightCrawler()
gmb_scraper = GMBScraper()
psi_checker = PageSpeedChecker()
monitor_eng = MonitorEngine()
gmail = GmailDrafter() if _GMAIL_AUTO else None
social_sentinel = SocialSentinel()
cred_scanner = CredentialScanner()

auditor: GroqAuditor | None = None
drafter: EmailDrafter | None = None
serp_sentinel: SERPSentinel | None = None
dork_engine: DorkEngine | None = None

pdf_exporter = PDFExporter(_OUTPUT_DIR)
csv_exporter = CSVExporter(_CSV_PATH)
rate_limiter = RateLimiter(delay=2.0)

leads_store: list[AuditResult] = []
discovered_store: list[DiscoveredLead] = []
batch_total = 0
batch_done = 0

app = FastAPI(title="Obsidian Agent")

_STATIC_DIR = Path(__file__).parent.parent / "static"
app.mount("/static", StaticFiles(directory=str(_STATIC_DIR)), name="static")


@app.on_event("startup")
async def _startup() -> None:
    global auditor, drafter, serp_sentinel, dork_engine
    await crawler.start()
    await gmb_scraper.start(broadcast=manager.broadcast)
    if _GMAIL_AUTO and gmail:
        await gmail.start()
    auditor = GroqAuditor()
    drafter = EmailDrafter(auditor.client)
    serp_sentinel = SERPSentinel(
        gmb_scraper._context
    )  # Pass the context, not the browser
    dork_engine = DorkEngine(gmb_scraper._context)  # type: ignore[arg-type]
    # Social Sentinel: run credential provisioning (no-op if already done)
    await cred_scanner.provision_if_needed(manager.broadcast)
    await social_sentinel.start()
    print("[Obsidian] All services started.")
    if _GMAIL_AUTO:
        print("[Obsidian] Gmail auto-drafting: ENABLED")


@app.on_event("shutdown")
async def _shutdown() -> None:
    await crawler.stop()
    await gmb_scraper.stop()
    await psi_checker.close()
    await social_sentinel.stop()
    if gmail:
        await gmail.stop()


# ── Static ────────────────────────────────────────────────────────────────────


@app.get("/", response_class=HTMLResponse)
async def serve_dashboard() -> HTMLResponse:
    return HTMLResponse(
        content=(_STATIC_DIR / "index.html").read_text(encoding="utf-8")
    )


@app.get("/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "threat_level": monitor_eng.global_threat_level()}


# ── Upload ────────────────────────────────────────────────────────────────────


@app.post("/upload")
async def upload_targets(file: UploadFile = File(...)) -> JSONResponse:
    content = (await file.read()).decode("utf-8", errors="ignore")
    urls = [l.strip() for l in content.splitlines() if l.strip()]
    return JSONResponse({"urls": urls, "count": len(urls)})


# ── Audit ─────────────────────────────────────────────────────────────────────


class StartPayload(BaseModel):
    urls: list[str]
    keyword: str = ""  # optional SERP keyword
    monitor_mode: bool = False  # add completed leads to retainer


@app.post("/start")
async def start_audit(
    payload: StartPayload, background_tasks: BackgroundTasks
) -> JSONResponse:
    if not payload.urls:
        return JSONResponse({"error": "No URLs provided"}, status_code=400)
    background_tasks.add_task(
        _process_batch, payload.urls, payload.keyword, payload.monitor_mode
    )
    return JSONResponse({"started": True, "count": len(payload.urls)})


# ── Discover ──────────────────────────────────────────────────────────────────


class DiscoverPayload(BaseModel):
    niche: str
    city: str
    max_results: int = 20
    auto_audit: bool = True
    keyword: str = ""


@app.post("/discover")
async def start_discovery(
    payload: DiscoverPayload, background_tasks: BackgroundTasks
) -> JSONResponse:
    if not payload.niche.strip() or not payload.city.strip():
        return JSONResponse({"error": "niche and city are required"}, status_code=400)
    background_tasks.add_task(
        _run_discovery,
        payload.niche,
        payload.city,
        payload.max_results,
        payload.auto_audit,
        payload.keyword,
    )
    return JSONResponse({"started": True})


@app.get("/discovered")
async def get_discovered() -> list[dict[str, Any]]:
    return [d.to_dict() for d in discovered_store]


# ── Monitor ───────────────────────────────────────────────────────────────────


class AddRetainerPayload(BaseModel):
    url: str
    business_name: str
    keyword: str


@app.post("/monitor/add")
async def add_retainer(payload: AddRetainerPayload) -> JSONResponse:
    lead = monitor_eng.add(payload.url, payload.business_name, payload.keyword)
    await manager.broadcast(WSEvent(event="retainer_added", payload=lead.to_dict()))
    return JSONResponse(lead.to_dict())


@app.delete("/monitor/remove/{url:path}")
async def remove_retainer(url: str) -> JSONResponse:
    ok = monitor_eng.remove(url)
    await manager.broadcast(WSEvent(event="retainer_removed", payload={"url": url}))
    return JSONResponse({"removed": ok})


@app.get("/monitor/leads")
async def get_retainer_leads() -> list[dict[str, Any]]:
    return [l.to_dict() for l in monitor_eng.get_all()]


@app.get("/monitor/summary")
async def get_monitor_summary() -> dict[str, Any]:
    return {**monitor_eng.summary(), "threat_level": monitor_eng.global_threat_level()}


@app.post("/monitor/run")
async def run_monitor_cycle(background_tasks: BackgroundTasks) -> JSONResponse:
    leads = monitor_eng.get_all()
    if not leads:
        return JSONResponse({"error": "No retainer leads to monitor"}, status_code=400)
    background_tasks.add_task(_run_monitor_cycle, leads)
    return JSONResponse({"started": True, "count": len(leads)})


# ── Leads / Export ────────────────────────────────────────────────────────────


@app.get("/leads")
async def get_leads() -> list[dict[str, Any]]:
    return [r.to_dict() for r in leads_store]


@app.get("/export/csv")
async def export_csv() -> FileResponse:
    return FileResponse(
        str(_CSV_PATH), filename="obsidian_leads.csv", media_type="text/csv"
    )


@app.get("/export/pdf/{name}")
async def export_pdf(name: str) -> FileResponse:
    path = _OUTPUT_DIR / f"{name}_Audit.pdf"
    if not path.exists():
        return JSONResponse({"error": "PDF not found"}, status_code=404)  # type: ignore[return-value]
    return FileResponse(str(path), filename=path.name, media_type="application/pdf")


# ── Social Sentinel ───────────────────────────────────────────────────────────


class SocialScanPayload(BaseModel):
    niche: str
    city: str
    platforms: list[str] = ["x", "reddit", "instagram"]
    max_per: int = 10
    park_drafts: bool = False


@app.get("/discovery/engine-status")
async def get_engine_status() -> dict:
    """
    Returns the current EngineManager state — active engine, per-engine failure
    counts, and cooldown timers.  Useful for the SOC dashboard's engine-health
    indicator and for debugging block events in production.
    """
    return gmb_scraper.engine_status


@app.post("/social/scan")
async def start_social_scan(
    payload: SocialScanPayload,
    background_tasks: BackgroundTasks,
) -> JSONResponse:
    if not payload.niche.strip() or not payload.city.strip():
        return JSONResponse({"error": "niche and city are required"}, status_code=400)
    background_tasks.add_task(
        _run_social_scan,
        payload.niche,
        payload.city,
        payload.platforms,
        payload.max_per,
        payload.park_drafts,
    )
    return JSONResponse({"started": True})


@app.get("/social/profiles")
async def get_social_profiles() -> list[dict[str, Any]]:
    return [p.to_dict() for p in social_sentinel.get_all_profiles()]


class SendDMPayload(BaseModel):
    handle: str
    platform: str


@app.post("/social/send")
async def send_dm(payload: SendDMPayload) -> JSONResponse:
    """Send a DM to the specified profile using Playwright automation."""
    try:
        success = await social_sentinel.send_dm(payload.handle, payload.platform)
        if success:
            return JSONResponse(
                {"sent": True, "handle": payload.handle, "platform": payload.platform}
            )
        else:
            return JSONResponse(
                {"sent": False, "error": "Failed to send DM - check session or draft"},
                status_code=400,
            )
    except Exception as exc:
        return JSONResponse({"sent": False, "error": str(exc)}, status_code=500)


@app.get("/social/session/status")
async def get_session_status() -> dict[str, Any]:
    from obsidian.credential_scanner import _PROFILE_DIR

    statuses: dict[str, str] = {}
    for platform in ("x", "reddit", "instagram"):
        slot = _PROFILE_DIR / platform
        statuses[platform] = (
            "active" if (slot.exists() and any(slot.iterdir())) else "none"
        )
    return {
        "platforms": statuses,
        "needs_onboarding": cred_scanner.needs_provisioning(),
        "vault_exists": cred_scanner.vault_file.exists(),
    }


@app.get("/social/drafts")
async def get_social_drafts() -> list[dict[str, Any]]:
    """Return all PAS drafts from the Social Sentinel profile store."""
    return [p.to_dict() for p in social_sentinel.get_all_profiles()]


@app.post("/social/session/init")
async def init_social_sessions(background_tasks: BackgroundTasks) -> JSONResponse:
    """Trigger credential provisioning manually (if login_credentials.md is present)."""
    if not cred_scanner.needs_provisioning():
        return JSONResponse(
            {"error": "login_credentials.md not found"}, status_code=400
        )
    background_tasks.add_task(cred_scanner.provision_if_needed, manager.broadcast)
    return JSONResponse({"started": True})


async def _run_social_scan(
    niche: str,
    city: str,
    platforms: list[str],
    max_per: int,
    park_drafts: bool,
) -> None:
    await manager.broadcast(
        WSEvent(
            event="social_scan_started",
            payload={"niche": niche, "city": city, "platforms": platforms},
        )
    )

    # 1. Google Dork discovery
    if not dork_engine:
        await manager.broadcast(
            WSEvent(
                event="social_log",
                payload={"msg": "Dork engine not ready", "level": "crit"},
            )
        )
        return

    dork_results = await dork_engine.search(
        niche=niche,
        city=city,
        platforms=platforms,
        max_per=max_per,
        broadcast=manager.broadcast,
    )

    await manager.broadcast(
        WSEvent(
            event="social_dork_complete",
            payload={"count": len(dork_results)},
        )
    )

    # 2. Profile audit loop
    count = 0
    async for profile in social_sentinel.audit_profiles(
        dork_results, park_drafts, manager.broadcast
    ):
        count += 1
        await manager.broadcast(
            WSEvent(
                event="social_profile_audited",
                payload=profile.to_dict(),
            )
        )

    await manager.broadcast(
        WSEvent(
            event="social_scan_complete",
            payload={"total": count, "niche": niche, "city": city},
        )
    )


# ── WebSocket ─────────────────────────────────────────────────────────────────


@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket) -> None:
    await manager.connect(websocket)
    # Push current monitor state on connect
    await manager.broadcast(
        WSEvent(
            event="monitor_summary",
            payload={
                **monitor_eng.summary(),
                "threat_level": monitor_eng.global_threat_level(),
            },
        )
    )
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)


# ── Background tasks ──────────────────────────────────────────────────────────


async def _run_discovery(
    niche: str, city: str, max_results: int, auto_audit: bool, keyword: str
) -> None:
    global discovered_store
    discovered_store = []

    raw_query = f"{niche} {city}".strip()
    routed = route_query(raw_query)

    await manager.broadcast(
        WSEvent(
            event="discovery_started",
            payload={
                "niche": niche,
                "city": city,
                "max": max_results,
                "engine": routed.engine,
                "query": routed.processed_query,
            },
        )
    )

    harvested: list[str] = []

    if routed.engine == "gmb":
        await manager.broadcast(
            WSEvent(
                event="discovery_log",
                payload={
                    "msg": f"[Router] GMB mode: {routed.processed_query}",
                    "level": "info",
                },
            )
        )
        async for lead in gmb_scraper.harvest(
            routed.processed_query, city, max_results
        ):
            discovered_store.append(lead)
            if lead.website:
                harvested.append(lead.website)
            await manager.broadcast(
                WSEvent(event="discovery_found", payload=lead.to_dict())
            )

    elif routed.engine == "dork":
        if not dork_engine:
            await manager.broadcast(
                WSEvent(
                    event="discovery_log",
                    payload={"msg": "[Router] Dork engine not ready", "level": "crit"},
                )
            )
            return

        await manager.broadcast(
            WSEvent(
                event="discovery_log",
                payload={
                    "msg": f"[Router] Dork mode: {routed.dork_string}",
                    "level": "info",
                },
            )
        )

        platforms = []
        raw_lower = raw_query.lower()
        if "instagram" in raw_lower:
            platforms.append("instagram")
        if "x.com" in raw_lower or "twitter" in raw_lower:
            platforms.append("x")
        if "reddit" in raw_lower:
            platforms.append("reddit")
        if "linkedin" in raw_lower:
            platforms.append("linkedin")
        if not platforms:
            platforms = ["x", "instagram", "reddit"]

        dork_results = await dork_engine.search(
            niche=niche,
            city=city,
            platforms=platforms,
            max_per=max_results // len(platforms) if platforms else max_results,
            broadcast=manager.broadcast,
        )

        for dr in dork_results:
            lead = DiscoveredLead(
                business_name=dr.handle,
                website=dr.url,
                phone="",
            )
            discovered_store.append(lead)
            if dr.url:
                harvested.append(dr.url)
            await manager.broadcast(
                WSEvent(event="discovery_found", payload=lead.to_dict())
            )

    elif routed.engine == "web":
        await manager.broadcast(
            WSEvent(
                event="discovery_log",
                payload={
                    "msg": f"[Router] Web mode: {routed.processed_query}",
                    "level": "info",
                },
            )
        )

        # Web / research queries have no local-business intent — skip Maps
        # and go straight to the Brave → Bing → DDG SERP rotation.
        async for lead in gmb_scraper.harvest(
            routed.processed_query, city or "", max_results, skip_maps=True
        ):
            discovered_store.append(lead)
            if lead.website:
                harvested.append(lead.website)
            await manager.broadcast(
                WSEvent(event="discovery_found", payload=lead.to_dict())
            )

    await manager.broadcast(
        WSEvent(
            event="discovery_complete",
            payload={
                "count": len(discovered_store),
                "auto_audit": auto_audit,
                "engine": routed.engine,
            },
        )
    )

    if auto_audit and harvested:
        await _process_batch(harvested, keyword, monitor_mode=False)


async def _run_monitor_cycle(leads: list[RetainerLead]) -> None:
    await manager.broadcast(
        WSEvent(event="monitor_cycle_started", payload={"count": len(leads)})
    )

    for lead in leads:
        await manager.broadcast(
            WSEvent(
                event="monitor_lead_started",
                payload={"url": lead.url, "business_name": lead.business_name},
            )
        )
        await _process_lead(lead.url, keyword=lead.keyword, is_monitor_run=True)

    summary = monitor_eng.summary()
    await manager.broadcast(
        WSEvent(
            event="monitor_cycle_complete",
            payload={**summary, "threat_level": monitor_eng.global_threat_level()},
        )
    )


async def _process_batch(
    urls: list[str], keyword: str = "", monitor_mode: bool = False
) -> None:
    global batch_total, batch_done, leads_store
    batch_total = len(urls)
    batch_done = 0
    leads_store = []

    tasks = [
        _process_lead(url, keyword=keyword, is_monitor_run=monitor_mode) for url in urls
    ]
    await asyncio.gather(*tasks)

    await manager.broadcast(
        WSEvent(event="batch_complete", payload={"total": batch_total})
    )


async def _process_lead(
    url: str, keyword: str = "", is_monitor_run: bool = False
) -> None:
    global batch_done

    result = AuditResult(url=url, business_name=url, status=LeadStatus.QUEUED)
    leads_store.append(result)

    await manager.broadcast(
        WSEvent(event="lead_started", payload={"url": url, "total": batch_total})
    )

    async with rate_limiter:
        try:
            # ── 1. Crawl site ────────────────────────────────────────────────
            result.status = LeadStatus.CRAWLING
            await manager.broadcast(
                WSEvent(event="lead_status", payload={"url": url, "status": "crawling"})
            )
            crawl_data = await crawler.scrape(url)
            result.business_name = crawl_data.business_name

            if crawl_data.error:
                await _fail(result, crawl_data.error)
                return

            # ── 2. PageSpeed Insights (parallel-ish — fires after crawl) ────
            await manager.broadcast(
                WSEvent(
                    event="lead_status", payload={"url": url, "status": "pagespeed"}
                )
            )
            psi = await psi_checker.check(url)
            crawl_data.pagespeed = psi
            result.mobile_score = psi.mobile_score

            # ── 3. SERP rank check (if keyword provided) ────────────────────
            if keyword and serp_sentinel:
                await manager.broadcast(
                    WSEvent(
                        event="lead_status",
                        payload={"url": url, "status": "serp check"},
                    )
                )
                serp = await serp_sentinel.check_rank(url, keyword)
                crawl_data.serp = serp
                result.serp_rank = serp.rank

            # ── 4. Determine criticality ─────────────────────────────────────
            result.is_critical = bool(
                (psi.is_critical) or (crawl_data.serp and crawl_data.serp.is_critical)
            )

            # ── 5. AI Audit ──────────────────────────────────────────────────
            result.status = LeadStatus.AUDITING
            await manager.broadcast(
                WSEvent(event="lead_status", payload={"url": url, "status": "auditing"})
            )
            result.leaks = await auditor.audit(crawl_data)  # type: ignore[union-attr]

            # ── 6. Draft PAS email ───────────────────────────────────────────
            result.status = LeadStatus.DRAFTING
            await manager.broadcast(
                WSEvent(event="lead_status", payload={"url": url, "status": "drafting"})
            )
            result.email_draft = await drafter.draft(result.business_name, result.leaks)  # type: ignore[union-attr]

            # ── 7. Export PDF + CSV ──────────────────────────────────────────
            pdf_path = await pdf_exporter.generate(result)
            result.pdf_path = str(pdf_path)
            result.status = LeadStatus.DONE
            await csv_exporter.append(result)

            # ── 8. Gmail auto-draft for CRITICAL results ─────────────────────
            if result.is_critical and gmail and _GMAIL_AUTO:
                await manager.broadcast(
                    WSEvent(
                        event="lead_status",
                        payload={"url": url, "status": "drafting gmail"},
                    )
                )
                result.gmail_drafted = await gmail.draft_for_result(result)

            # ── 9. Update retainer state ──────────────────────────────────────
            if is_monitor_run or monitor_eng.get(url):
                monitor_eng.update_after_audit(
                    url=url,
                    mobile_score=result.mobile_score,
                    serp_rank=result.serp_rank,
                    is_critical=result.is_critical,
                )
                await manager.broadcast(
                    WSEvent(
                        event="retainer_updated",
                        payload={
                            **monitor_eng.summary(),
                            "threat_level": monitor_eng.global_threat_level(),
                            "lead": result.to_dict(),
                        },
                    )
                )

            batch_done += 1
            await manager.broadcast(
                WSEvent(
                    event="lead_done",
                    payload={
                        **result.to_dict(),
                        "done": batch_done,
                        "total": batch_total,
                    },
                )
            )

        except Exception as exc:
            await _fail(result, str(exc)[:200])


async def _fail(result: AuditResult, error: str) -> None:
    global batch_done
    result.status = LeadStatus.FAILED
    batch_done += 1
    await csv_exporter.append(result)
    await manager.broadcast(
        WSEvent(
            event="lead_failed",
            payload={
                "url": result.url,
                "error": error,
                "done": batch_done,
                "total": batch_total,
            },
        )
    )
