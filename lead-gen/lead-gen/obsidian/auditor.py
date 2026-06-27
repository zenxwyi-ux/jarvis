from __future__ import annotations

import json
import os
import re

from groq import AsyncGroq

from obsidian.models import ConversionLeak, CrawlData

_MODEL = "llama-3.3-70b-versatile"

_AUDIT_SYSTEM = (
    "You are a conversion-rate and digital performance expert. "
    "Analyze the provided website diagnostic data and identify exactly 3 conversion leaks. "
    "Return ONLY a JSON array — no markdown, no explanation. "
    'Format: [{"name":"...","severity":"CRITICAL|HIGH|MED|LOW","detail":"..."}]'
)

_AUDIT_USER_TMPL = """Website: {url}
Business: {business_name}
Page title: {title}
Meta description: {meta_desc}
Body snippet: {body}
Tracking pixel detected: {has_pixel}
Live chat / chatbot detected: {has_chatbot}
Page load time (browser): {load_ms}ms
{psi_block}{serp_block}

Severity rules:
- CRITICAL: Mobile PageSpeed < 50 OR not in Google top 10
- HIGH: Missing tracking pixel OR no chatbot AND mobile score < 70
- MED: Minor on-page issues, slow FCP, weak meta
- LOW: Minor copy / UX suggestions

Identify 3 specific leaks. Each detail must be one direct sentence."""

_PSI_BLOCK_TMPL = "Mobile PageSpeed Score: {mobile}/100 (desktop: {desktop}/100) | FCP: {fcp}\n"
_SERP_BLOCK_TMPL = "Google SERP rank for '{kw}': {rank}\n"


class GroqAuditor:
    def __init__(self) -> None:
        api_key = os.environ.get("GROQ_API_KEY")
        if not api_key:
            raise RuntimeError("GROQ_API_KEY environment variable is not set.")
        self.client = AsyncGroq(api_key=api_key)

    async def audit(self, data: CrawlData) -> list[ConversionLeak]:
        psi_block = ""
        if data.pagespeed:
            psi_block = _PSI_BLOCK_TMPL.format(
                mobile=data.pagespeed.mobile_score,
                desktop=data.pagespeed.desktop_score,
                fcp=data.pagespeed.fcp_label,
            )

        serp_block = ""
        if data.serp:
            rank_str = f"#{data.serp.rank}" if data.serp.rank else "not in top 10"
            serp_block = _SERP_BLOCK_TMPL.format(kw=data.serp.keyword, rank=rank_str)

        prompt = _AUDIT_USER_TMPL.format(
            url=data.url,
            business_name=data.business_name,
            title=data.title,
            meta_desc=data.meta_description,
            body=data.body_snippet[:600],
            has_pixel=data.has_pixel,
            has_chatbot=data.has_chatbot,
            load_ms=data.load_time_ms,
            psi_block=psi_block,
            serp_block=serp_block,
        )

        response = await self.client.chat.completions.create(
            model=_MODEL,
            temperature=0.3,
            messages=[
                {"role": "system", "content": _AUDIT_SYSTEM},
                {"role": "user", "content": prompt},
            ],
        )

        raw = response.choices[0].message.content or "[]"
        return _parse_leaks(raw)


def _parse_leaks(raw: str) -> list[ConversionLeak]:
    try:
        data = json.loads(raw)
        return [
            ConversionLeak(
                name=item.get("name", "Unknown"),
                severity=item.get("severity", "MED"),
                detail=item.get("detail", ""),
            )
            for item in data[:3]
        ]
    except json.JSONDecodeError:
        match = re.search(r"\[.*?\]", raw, re.DOTALL)
        if match:
            return _parse_leaks(match.group(0))
        return [ConversionLeak(name="Parse Error", severity="LOW", detail=raw[:100])]
