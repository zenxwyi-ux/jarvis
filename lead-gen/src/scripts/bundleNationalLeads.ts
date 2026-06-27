import fs from 'fs';
import path from 'path';
import { promises as fsp } from 'fs';
import { fileURLToPath } from 'url';
import { csvParseLine, csvQuote } from '../utils/csv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXPORT_DIR = path.join(__dirname, '..', '..', 'storage', 'exports');
const ARCHIVE_DIR = path.join(EXPORT_DIR, 'archive');
const OUT_FILE = path.join(EXPORT_DIR, 'premium_affluent_dental_leads_500_plus.csv');

function readCsv(filePath: string, isEnriched: boolean): string[][] {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) return [];

  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = csvParseLine(lines[i]);
    const cleanCols = cols.map(c => c.replace(/^"|"$/g, '').trim());
    const targetLen = 18;
    while (cleanCols.length < targetLen) cleanCols.push('');
    const trimmed = cleanCols.slice(0, targetLen);
    rows.push(trimmed);
  }
  return rows;
}

function makeSectionHeader(region: string): string {
  const cols = new Array(19).fill('');
  cols[0] = `--- ${region} ---`;
  return cols.map(csvQuote).join(',') + '\n';
}

async function bundle(): Promise<void> {
  const sources: { file: string; enriched: boolean; region: string }[] = [
    { file: path.join(EXPORT_DIR, 'dental_leads_la.csv'), enriched: false, region: 'Los Angeles, CA' },
    { file: path.join(ARCHIVE_DIR, 'enriched_dental_leads_nyc.csv'), enriched: true, region: 'New York, NY' },
    { file: path.join(EXPORT_DIR, 'enriched_dental_leads_austin.csv'), enriched: true, region: 'Austin, TX' },
    { file: path.join(EXPORT_DIR, 'enriched_dental_leads_dallas.csv'), enriched: true, region: 'Dallas, TX' },
    { file: path.join(ARCHIVE_DIR, 'enriched_dental_leads_boston.csv'), enriched: true, region: 'Boston, MA' },
  ];

  for (const src of sources) {
    if (!fs.existsSync(src.file)) {
      console.error(`Source file not found: ${src.file}`);
      process.exit(1);
    }
  }

  await fsp.mkdir(EXPORT_DIR, { recursive: true });

  const unifiedHeader = [
    'Company Name', 'Website URL', 'Opportunity', 'Missing Meta Pixel',
    'Missing Viewport Meta', 'Email Address', 'Phone Number', 'Location',
    'Scraped At', 'ssl_valid', 'discovered_emails', 'discovered_instagram',
    'discovered_facebook', 'raw_phone', 'normalized_phone', 'phone_valid',
    'phone_error', 'discovered_phones', 'Region'
  ];

  const outStream = fs.createWriteStream(OUT_FILE, { encoding: 'utf8', flags: 'w' });
  outStream.write(unifiedHeader.map(csvQuote).join(',') + '\n');

  const seenDomains = new Set<string>();
  let totalRows = 0;
  let deduped = 0;

  for (const src of sources) {
    console.log(`Reading ${src.region} from ${path.basename(src.file)}...`);
    const rows = readCsv(src.file, src.enriched);

    if (rows.length === 0) continue;

    // Write section separator header
    outStream.write(makeSectionHeader(src.region));
    totalRows++;

    let regionCount = 0;
    for (const row of rows) {
      const website = row[1] || '';
      let domain = website.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
      if (!domain) domain = website.toLowerCase();

      if (domain && seenDomains.has(domain)) {
        deduped++;
        continue;
      }
      if (domain) seenDomains.add(domain);

      const rowWithRegion = [...row, src.region];
      outStream.write(rowWithRegion.map(csvQuote).join(',') + '\n');
      regionCount++;
      totalRows++;
    }
    console.log(`  ${regionCount} unique leads written for ${src.region}`);
  }

  outStream.end();
  await new Promise((r) => outStream.once('finish', r));

  console.log(`\nBundle complete: ${OUT_FILE}`);
  console.log(`Total lines (incl. headers): ${totalRows}`);
  console.log(`Deduplicated: ${deduped} cross-region duplicates removed`);
  console.log(`Columns: ${unifiedHeader.length} (18 enriched + Region)`);
}

bundle().catch((err) => {
  console.error('bundleNationalLeads failed:', err);
  process.exit(1);
});
