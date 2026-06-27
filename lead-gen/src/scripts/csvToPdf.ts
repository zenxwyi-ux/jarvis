import fs from 'fs';
import path from 'path';
import { promises as fsp } from 'fs';
import { chromium } from 'playwright';
import { pathToFileURL } from 'url';
import { csvParseLine, escapeHtml } from '../utils/csv';

const EXPORT_DIR = path.resolve(process.cwd(), 'storage', 'exports');
const CSV_FILE = path.join(EXPORT_DIR, 'dental_leads_la.csv');
const HTML_FILE = path.join(EXPORT_DIR, 'dental_leads_la.html');
const PDF_FILE = path.join(EXPORT_DIR, 'dental_leads_la.pdf');

async function toPdf(): Promise<void> {
  if (!fs.existsSync(CSV_FILE)) {
    console.error('CSV not found:', CSV_FILE);
    process.exit(1);
  }

  await fsp.mkdir(EXPORT_DIR, { recursive: true });

  const inStream = fs.createReadStream(CSV_FILE, { encoding: 'utf8' });
  const outStream = fs.createWriteStream(HTML_FILE, { encoding: 'utf8', flags: 'w' });

  outStream.write(`<!doctype html><html><head><meta charset="utf-8"><title>Leads</title><style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial; color:#111; }
    table { width:100%; border-collapse: collapse; font-size:12px; }
    th, td { border: 1px solid #ddd; padding: 6px 8px; vertical-align: top; }
    th { background:#f2f4f7; text-align:left; }
    td { word-break: break-word; }
    thead { display: table-header-group; }
    @media print { tr { page-break-inside: avoid; } }
  </style></head><body><h2>Dental Leads</h2><table><thead>\n`);

  const readline = (await import('readline')) as typeof import('readline');
  const rl = readline.createInterface({ input: inStream, crlfDelay: Infinity });
  let isHeader = true;
  for await (const line of rl) {
    if (isHeader) {
      const cols = csvParseLine(line);
      outStream.write('<tr>');
      for (const c of cols) {
        outStream.write(`<th>${escapeHtml(c)}</th>`);
      }
      outStream.write('</tr></thead><tbody>\n');
      isHeader = false;
      continue;
    }
    if (!line.trim()) continue;
    const cols = csvParseLine(line);
    outStream.write('<tr>');
    for (const c of cols) {
      outStream.write(`<td>${escapeHtml(c)}</td>`);
    }
    outStream.write('</tr>\n');
  }

  outStream.write('</tbody></table></body></html>');
  outStream.end();
  await new Promise((res) => outStream.once('finish', res));

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const url = pathToFileURL(HTML_FILE).toString();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.pdf({ path: PDF_FILE, format: 'A4', printBackground: true, margin: { top: '20mm', bottom: '20mm', left: '12mm', right: '12mm' } });
    const stats = await fsp.stat(PDF_FILE);
    if (stats.size === 0) {
      throw new Error('PDF file is empty after writing');
    }
    console.log('PDF written to', PDF_FILE, `(${stats.size} bytes)`);
  } finally {
    await browser.close();
  }
}

toPdf().catch((err) => {
  console.error('csvToPdf failed:', err);
  process.exit(1);
});
