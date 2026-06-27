import fs from 'fs';
import path from 'path';
import { promises as fsp } from 'fs';
import { csvQuote } from '../utils/csv';
import { loadAndEnsureConfig } from '../utils/pipelineConfig';

const config = loadAndEnsureConfig();
const DATASETS_DIR = config.paths.datasetsDir;
const OUT_FILE = config.paths.compiledCsv;

console.log(`[Obsidian Compile] Region: ${config.region} | Niche: ${config.targetNiche}`);
console.log(`[Obsidian Compile] Output: ${path.relative(process.cwd(), OUT_FILE)}`);

function extractPhoneFromText(text: string): string | null {
  if (!text) return null;
  const m = text.match(/(?:\+?\d{1,4}[\s-.]?)?\(?\d{2,4}\)?[\s-.]?\d{3,4}[\s-.]?\d{3,4}/);
  if (!m) return null;
  return m[0];
}

function extractEmailFromText(text: string): string | null {
  if (!text) return null;
  const m = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return m ? m[0] : null;
}

async function compile(): Promise<void> {
  await fsp.mkdir(path.dirname(OUT_FILE), { recursive: true });

  const outStream = fs.createWriteStream(OUT_FILE, { encoding: 'utf8', flags: 'w' });
  // Header (quoted)
  const header = [
    'Company Name',
    'Website URL',
    'Opportunity',
    'Missing Meta Pixel',
    'Missing Viewport Meta',
    'Email Address',
    'Phone Number',
    'Location',
    'Scraped At'
  ].map(csvQuote).join(',') + '\n';
  outStream.write(header);

  let processed = 0;
  let skipped = 0;

  // Ensure the datasets directory exists
  if (!fs.existsSync(DATASETS_DIR)) {
    console.error(`Datasets directory not found: ${DATASETS_DIR}`);
    process.exit(1);
  }

  // Use opendir to avoid loading large file lists into memory
  const dir = await fsp.opendir(DATASETS_DIR);
  for await (const dirent of dir) {
      if (!dirent.isFile()) continue;
      if (!/^lead_.*\.json$/i.test(dirent.name)) continue;

      const filePath = path.join(DATASETS_DIR, dirent.name);
      let raw = '';
      try {
        raw = await fsp.readFile(filePath, 'utf8');
      } catch (e) {
        console.error(`Failed to read ${filePath}:`, (e as Error).message);
        skipped++;
        continue;
      }

      let obj: any = null;
      try {
        obj = JSON.parse(raw);
      } catch (e) {
        console.error(`Failed to parse ${filePath}:`, (e as Error).message);
        skipped++;
        continue;
      }

      // Schema normalization with safe fallbacks
      const companyName = obj.name || obj.company || obj.title || (obj.metadata && (obj.metadata.name || obj.metadata.title)) || '';
      const websiteURL = obj.url || obj.website || (obj.metadata && obj.metadata.website) || '';

      let email = obj.email || (obj.emails && obj.emails[0]) || (obj.metadata && obj.metadata.email) || '';
      if (!email) {
        const found = extractEmailFromText(raw);
        if (found) email = found;
      }

      let phone = obj.phone || obj.telephone || obj.phoneNumber || (obj.metadata && obj.metadata.phone) || '';
      if (!phone) {
        const found = extractPhoneFromText(raw);
        if (found) phone = found;
      }
      // Also extract from WhatsApp URLs: wa.me/971585607005
      if (!phone && websiteURL) {
        const waMatch = websiteURL.match(/wa\.me\/(\d{10,15})/);
        if (waMatch) phone = waMatch[1];
      }

      let location = obj.address || obj.location || (obj.metadata && (obj.metadata.address || obj.metadata.location)) || '';
      if (!location && obj.sourceCoordinate && typeof obj.sourceCoordinate.lat === 'number') {
        location = `${obj.sourceCoordinate.lat},${obj.sourceCoordinate.lng}`;
      }

      const scrapedAt = obj.scrapedAt || (obj.metadata && obj.metadata.scrapedAt) || '';

      // Opportunity flags from metadata (set by PipelineCoordinator)
      const opportunity = obj.metadata && typeof obj.metadata.opportunity !== 'undefined' ? Boolean(obj.metadata.opportunity) : false;
      const missingMetaPixel = obj.metadata && typeof obj.metadata.missingMetaPixel !== 'undefined' ? Boolean(obj.metadata.missingMetaPixel) : false;
      const missingViewportMeta = obj.metadata && typeof obj.metadata.missingViewportMeta !== 'undefined' ? Boolean(obj.metadata.missingViewportMeta) : false;

      const row = [companyName, websiteURL, opportunity ? 'true' : 'false', missingMetaPixel ? 'true' : 'false', missingViewportMeta ? 'true' : 'false', email || '', phone || '', location || '', scrapedAt || '']
        .map(csvQuote)
        .join(',') + '\n';

      // Respect backpressure
      const ok = outStream.write(row);
      if (!ok) await new Promise((res) => outStream.once('drain', res));

      processed++;
    }
  // Attempt to close the directory handle, but ignore if it's already closed
  try {
    await dir.close();
  } catch (e) {
    /* ignore already-closed Dir */
  }

  outStream.end();
  await new Promise((res) => outStream.once('finish', res));

  console.log(`Completed CSV export: ${OUT_FILE}`);
  console.log(`Processed: ${processed}, Skipped: ${skipped}`);
}

compile().catch((err) => {
  console.error('compileLeads failed:', err);
  process.exit(1);
});
