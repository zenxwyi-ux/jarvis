from __future__ import annotations

import json
import logging
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from obsidian.models import MonitorStatus, RetainerLead

logger = logging.getLogger(__name__)

_DATA_DIR     = Path("data")
_RETAINER_FILE = _DATA_DIR / "retainer_leads.json"


class MonitorEngine:
    """
    Persistent retainer lead registry backed by data/retainer_leads.json.
    Tracks SEO rank, PageSpeed score, last audit timestamp, and overall health
    for every client under the retainer model.
    """

    def __init__(self) -> None:
        _DATA_DIR.mkdir(exist_ok=True)
        self._leads: dict[str, RetainerLead] = {}
        self._load()

    # ── Persistence ──────────────────────────────────────────────────────────

    def _load(self) -> None:
        if not _RETAINER_FILE.exists():
            return
        try:
            raw: dict = json.loads(_RETAINER_FILE.read_text(encoding="utf-8"))
            for url, data in raw.items():
                self._leads[url] = RetainerLead(**data)
            logger.info("[Monitor] Loaded %d retainer leads", len(self._leads))
        except Exception as exc:
            logger.warning("[Monitor] Failed to load state: %s", exc)

    def _save(self) -> None:
        _RETAINER_FILE.write_text(
            json.dumps(
                {url: asdict(lead) for url, lead in self._leads.items()},
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    # ── CRUD ─────────────────────────────────────────────────────────────────

    def add(self, url: str, business_name: str, keyword: str) -> RetainerLead:
        if url in self._leads:
            return self._leads[url]
        lead = RetainerLead(url=url, business_name=business_name, keyword=keyword)
        self._leads[url] = lead
        self._save()
        print(f"[Monitor] Added retainer lead: {business_name} ({url})")
        return lead

    def remove(self, url: str) -> bool:
        if url in self._leads:
            del self._leads[url]
            self._save()
            return True
        return False

    def get_all(self) -> list[RetainerLead]:
        return list(self._leads.values())

    def get(self, url: str) -> RetainerLead | None:
        return self._leads.get(url)

    # ── State Updates ────────────────────────────────────────────────────────

    def update_after_audit(
        self,
        url: str,
        mobile_score: int | None,
        serp_rank: int | None,
        is_critical: bool,
    ) -> None:
        lead = self._leads.get(url)
        if not lead:
            return

        lead.last_audited       = datetime.now().isoformat()
        lead.last_mobile_score  = mobile_score
        lead.last_rank          = serp_rank
        lead.audit_count       += 1

        if is_critical:
            lead.critical_count += 1
            lead.monitor_status  = MonitorStatus.CRITICAL.value
        elif (mobile_score is not None and 0 <= mobile_score < 70) or (
            serp_rank is not None and serp_rank > 3
        ):
            lead.monitor_status = MonitorStatus.WARNING.value
        else:
            lead.monitor_status = MonitorStatus.HEALTHY.value

        self._save()

    # ── Analytics ────────────────────────────────────────────────────────────

    def summary(self) -> dict:
        leads = self.get_all()
        return {
            "total":    len(leads),
            "critical": sum(1 for l in leads if l.monitor_status == MonitorStatus.CRITICAL.value),
            "warning":  sum(1 for l in leads if l.monitor_status == MonitorStatus.WARNING.value),
            "healthy":  sum(1 for l in leads if l.monitor_status == MonitorStatus.HEALTHY.value),
            "unknown":  sum(1 for l in leads if l.monitor_status == MonitorStatus.UNKNOWN.value),
        }

    def global_threat_level(self) -> str:
        s = self.summary()
        if s["critical"] > 0:
            return "CRITICAL"
        if s["warning"] > 0:
            return "WARNING"
        if s["total"] == 0:
            return "STANDBY"
        return "OPERATIONAL"
