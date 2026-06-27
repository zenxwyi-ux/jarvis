from __future__ import annotations

import asyncio
import csv
from pathlib import Path

from fpdf import FPDF

from obsidian.models import AuditResult

_SEVERITY_COLORS: dict[str, tuple[int, int, int]] = {
    "HIGH": (220, 53, 69),
    "MED": (255, 153, 0),
    "LOW": (40, 167, 69),
}


class _AuditPDF(FPDF):
    def header(self) -> None:
        self.set_fill_color(15, 15, 15)
        self.rect(0, 0, 210, 20, "F")
        self.set_font("Helvetica", "B", 14)
        self.set_text_color(124, 58, 237)
        self.cell(0, 12, "OBSIDIAN AUDIT REPORT", align="C", new_x="LMARGIN", new_y="NEXT")
        self.set_text_color(30, 30, 30)
        self.ln(4)

    def footer(self) -> None:
        self.set_y(-12)
        self.set_font("Helvetica", "I", 8)
        self.set_text_color(150, 150, 150)
        self.cell(0, 8, f"Page {self.page_no()}", align="C")


class PDFExporter:
    def __init__(self, output_dir: Path) -> None:
        self._dir = output_dir
        self._dir.mkdir(parents=True, exist_ok=True)

    async def generate(self, result: AuditResult) -> Path:
        return await asyncio.to_thread(self._generate_sync, result)

    def _generate_sync(self, result: AuditResult) -> Path:
        pdf = _AuditPDF()
        pdf.add_page()
        pdf.set_auto_page_break(auto=True, margin=15)

        # Business info block
        pdf.set_font("Helvetica", "B", 11)
        pdf.set_text_color(20, 20, 20)
        pdf.cell(0, 7, f"Business: {result.business_name}", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "", 9)
        pdf.set_text_color(80, 80, 80)
        pdf.cell(0, 6, f"URL: {result.url}", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(4)

        # Conversion leaks section
        pdf.set_font("Helvetica", "B", 11)
        pdf.set_text_color(124, 58, 237)
        pdf.cell(0, 7, "CONVERSION LEAKS", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(2)

        col_w = (pdf.w - pdf.l_margin - pdf.r_margin) / 3
        pdf.set_font("Helvetica", "B", 9)
        pdf.set_fill_color(230, 230, 230)
        pdf.set_text_color(20, 20, 20)
        for header in ("ISSUE", "SEVERITY", "DETAIL"):
            pdf.cell(col_w, 7, header, border=1, fill=True)
        pdf.ln()

        pdf.set_font("Helvetica", "", 8)
        for leak in result.leaks:
            r, g, b = _SEVERITY_COLORS.get(leak.severity, (100, 100, 100))
            pdf.cell(col_w, 6, leak.name[:35], border=1)
            pdf.set_text_color(r, g, b)
            pdf.cell(col_w, 6, leak.severity, border=1)
            pdf.set_text_color(20, 20, 20)
            pdf.cell(col_w, 6, leak.detail[:60], border=1)
            pdf.ln()

        pdf.ln(6)

        # Cold email section
        pdf.set_font("Helvetica", "B", 11)
        pdf.set_text_color(124, 58, 237)
        pdf.cell(0, 7, "COLD EMAIL DRAFT", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(2)
        pdf.set_font("Helvetica", "", 9)
        pdf.set_text_color(40, 40, 40)
        pdf.multi_cell(0, 5, result.email_draft)

        safe_name = "".join(
            c if c.isalnum() or c in "._- " else "_" for c in result.business_name
        ).strip()
        out_path = self._dir / f"{safe_name}_Audit.pdf"
        pdf.output(str(out_path))
        return out_path


class CSVExporter:
    _HEADERS = [
        "business_name",
        "url",
        "leak_1",
        "leak_2",
        "leak_3",
        "email_draft",
        "status",
    ]

    def __init__(self, csv_path: Path) -> None:
        self._path = csv_path
        if not self._path.exists():
            with self._path.open("w", newline="", encoding="utf-8") as f:
                csv.writer(f).writerow(self._HEADERS)

    async def append(self, result: AuditResult) -> None:
        await asyncio.to_thread(self._append_sync, result)

    def _append_sync(self, result: AuditResult) -> None:
        leaks = result.leaks + [None] * (3 - len(result.leaks))  # type: ignore[list-item]
        row = [
            result.business_name,
            result.url,
            f"{leaks[0].name}: {leaks[0].detail}" if leaks[0] else "",
            f"{leaks[1].name}: {leaks[1].detail}" if leaks[1] else "",
            f"{leaks[2].name}: {leaks[2].detail}" if leaks[2] else "",
            result.email_draft[:300],
            result.status.value,
        ]
        with self._path.open("a", newline="", encoding="utf-8") as f:
            csv.writer(f).writerow(row)
