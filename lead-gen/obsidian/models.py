from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any


class LeadStatus(str, Enum):
    QUEUED    = "queued"
    CRAWLING  = "crawling"
    AUDITING  = "auditing"
    DRAFTING  = "drafting"
    DONE      = "done"
    FAILED    = "failed"


class MonitorStatus(str, Enum):
    UNKNOWN  = "unknown"
    HEALTHY  = "healthy"
    WARNING  = "warning"
    CRITICAL = "critical"


@dataclass
class ConversionLeak:
    name: str
    severity: str     # CRITICAL | HIGH | MED | LOW
    detail: str


@dataclass
class PageSpeedData:
    mobile_score: int
    desktop_score: int
    fcp_label: str    # "2.1 s"
    is_critical: bool  # mobile_score < 50


@dataclass
class SERPData:
    keyword: str
    rank: int | None   # None = not in top 10
    in_top3: bool
    is_critical: bool  # rank > 3 or not found


@dataclass
class CrawlData:
    url: str
    business_name: str
    title: str
    meta_description: str
    body_snippet: str
    has_pixel: bool
    has_chatbot: bool
    load_time_ms: int
    pagespeed: PageSpeedData | None = None
    serp: SERPData | None = None
    error: str | None = None


@dataclass
class AuditResult:
    url: str
    business_name: str
    leaks: list[ConversionLeak] = field(default_factory=list)
    email_draft: str = ""
    pdf_path: str = ""
    status: LeadStatus = LeadStatus.QUEUED
    mobile_score: int | None = None
    serp_rank: int | None = None
    is_critical: bool = False
    gmail_drafted: bool = False
    audited_at: str = field(default_factory=lambda: datetime.now().isoformat())

    def to_dict(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "business_name": self.business_name,
            "leaks": [
                {"name": lk.name, "severity": lk.severity, "detail": lk.detail}
                for lk in self.leaks
            ],
            "email_draft": self.email_draft,
            "pdf_path": self.pdf_path,
            "status": self.status.value,
            "mobile_score": self.mobile_score,
            "serp_rank": self.serp_rank,
            "is_critical": self.is_critical,
            "gmail_drafted": self.gmail_drafted,
            "audited_at": self.audited_at,
        }


@dataclass
class RetainerLead:
    url: str
    business_name: str
    keyword: str
    last_audited: str | None = None
    last_rank: int | None = None
    last_mobile_score: int | None = None
    monitor_status: str = MonitorStatus.UNKNOWN.value
    audit_count: int = 0
    critical_count: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "business_name": self.business_name,
            "keyword": self.keyword,
            "last_audited": self.last_audited,
            "last_rank": self.last_rank,
            "last_mobile_score": self.last_mobile_score,
            "monitor_status": self.monitor_status,
            "audit_count": self.audit_count,
            "critical_count": self.critical_count,
        }


@dataclass
class DiscoveredLead:
    business_name:  str
    website:        str
    phone:          str
    maps_url:       str = ""
    social_profile: str = ""   # source social URL when extracted via bio expansion
    category:       str = ""   # GMB business category from side panel

    def to_dict(self) -> dict[str, Any]:
        return {
            "business_name":  self.business_name,
            "website":        self.website,
            "phone":          self.phone,
            "maps_url":       self.maps_url,
            "social_profile": self.social_profile,
            "category":       self.category,
        }


@dataclass
class WSEvent:
    event: str
    payload: dict[str, Any]

    def to_json(self) -> str:
        return json.dumps({"event": self.event, "payload": self.payload})
