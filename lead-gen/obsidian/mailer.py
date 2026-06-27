from __future__ import annotations

from groq import AsyncGroq

from obsidian.models import ConversionLeak

_MODEL = "llama-3.3-70b-versatile"

_MAIL_SYSTEM = (
    "You are a direct-response copywriter specializing in B2B cold outreach. "
    "Write using the PAS framework: Problem, Agitate, Solution. "
    "Max 150 words. No filler phrases. No subject line. Plain text only. "
    "First line must hook with a specific problem. Last line is a soft CTA."
)

_MAIL_USER_TMPL = """Business: {business_name}
Identified conversion leaks:
{leaks_block}

Write the cold email now."""


class EmailDrafter:
    def __init__(self, client: AsyncGroq) -> None:
        self._client = client

    async def draft(self, business_name: str, leaks: list[ConversionLeak]) -> str:
        leaks_block = "\n".join(
            f"- [{lk.severity}] {lk.name}: {lk.detail}" for lk in leaks
        )
        prompt = _MAIL_USER_TMPL.format(
            business_name=business_name, leaks_block=leaks_block
        )

        response = await self._client.chat.completions.create(
            model=_MODEL,
            temperature=0.7,
            messages=[
                {"role": "system", "content": _MAIL_SYSTEM},
                {"role": "user", "content": prompt},
            ],
        )

        return (response.choices[0].message.content or "").strip()
