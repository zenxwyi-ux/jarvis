import { readFileSync, writeFileSync, existsSync } from "fs";
import { join, basename } from "path";

function escapePdf(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/\n/g, " ");
}

export async function generatePdf(markdownPath: string, outputPath: string, basePath?: string): Promise<string> {
  const resolvedMd = join(basePath || process.cwd(), markdownPath);
  const resolvedPdf = outputPath || markdownPath.replace(/\.md$/i, ".pdf");

  if (!existsSync(resolvedMd)) {
    return `File not found: ${resolvedMd}. Write the markdown content first using file_write.`;
  }

  try {
    const mdContent = readFileSync(resolvedMd, "utf-8");
    const title = basename(resolvedMd, ".md").replace(/[_-]/g, " ");

    const lines: string[] = [];
    let y = 780;
    const left = 50;

    function addLine(text: string, size: number, bold: boolean = false) {
      if (y < 40) { lines.push("x"); y = 780; }
      const clean = text.replace(/[*_#\[\]]/g, "").trim();
      if (!clean) return;
      const font = bold ? "/F1" : "/F2";
      lines.push(`BT ${font} ${size} Tf ${left} ${y} Td (${escapePdf(clean)}) Tj ET`);
      y -= size + 4;
    }

    addLine(title, 24, true);
    y -= 8;
    addLine("─".repeat(60), 8);
    y -= 12;

    for (const line of mdContent.split("\n")) {
      if (line.startsWith("# ")) { addLine(line.slice(2), 24, true); y -= 4; }
      else if (line.startsWith("## ")) { addLine(line.slice(3), 18, true); y -= 2; }
      else if (line.startsWith("**") && line.endsWith("**")) { addLine(line.slice(2, -2), 12, true); }
      else if (line.startsWith("- ") || line.startsWith("* ")) { addLine("• " + line.slice(2), 10); }
      else if (line.trim()) { addLine(line, 10); }
    }

    const pageCount = (lines.join("\n").match(/x/g) || []).length + 1;

    const pdf = [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> /F2 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >> endobj",
      `4 0 obj << /Length ${lines.join("\n").length + 50} >> stream`,
      ...lines,
      "endstream endobj",
      "xref",
      "0 5",
      "0000000000 65535 f ",
      "0000000009 00000 n ",
      "0000000058 00000 n ",
      "0000000115 00000 n ",
      "0000000266 00000 n ",
      "trailer << /Size 5 /Root 1 0 R >>",
      "startxref",
      "%%EOF",
    ].join("\n");

    writeFileSync(resolvedPdf, pdf);

    const size = readFileSync(resolvedPdf).length;
    return `PDF generated: ${resolvedPdf} (${(size / 1024).toFixed(1)} KB, ${pageCount} page${pageCount > 1 ? "s" : ""})`;
  } catch (err) {
    return `PDF generation failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}
