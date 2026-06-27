import fs from 'fs';
import path from 'path';
import { promises as fsp } from 'fs';
import { fileURLToPath } from 'url';
import { PhoneNumberUtil, PhoneNumberFormat } from 'google-libphonenumber';
import { csvQuote } from '../utils/csv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATASETS_DIR = path.join(__dirname, '..', '..', 'storage', 'datasets', 'default');
const EXPORT_DIR = path.join(__dirname, '..', '..', 'storage', 'exports');
const OUT_FILE = path.join(EXPORT_DIR, 'validated_phones.csv');

const phoneUtil = PhoneNumberUtil.getInstance();

function extractPhoneFromText(text: string): string | null {
  if (!text) return null;
  const m = text.match(/(?:\+?\d{1,4}[\s-.]?)?\(?\d{2,4}\)?[\s-.]?\d{3,4}[\s-.]?\d{3,4}/);
  if (!m) return null;
  return m[0];
}

function validateAndNormalize(rawPhone: string, countryCode = 'US') {
  if (!rawPhone) return { e164: null as string | null, valid: false, error: 'empty' };
  try {
    const number = phoneUtil.parseAndKeepRawInput(rawPhone, countryCode);
    if (phoneUtil.isValidNumber(number)) {
      const e164 = phoneUtil.format(number, PhoneNumberFormat.E164);
      return { e164, valid: true };
    }
    return { e164: null, valid: false, error: 'invalid-number' };
  } catch (e: any) {
    return { e164: null, valid: false, error: 'parse-error' };
  }
}

async function run(): Promise<void> {
  await fsp.mkdir(EXPORT_DIR, { recursive: true });

  const outStream = fs.createWriteStream(OUT_FILE, { encoding: 'utf8', flags: 'w' });
  const header = [
    'Company Name',
    'Website URL',
    'Raw Phone',
    'Normalized E.164',
    'Valid',
    'Error',
    'Lead File'
  ].map(csvQuote).join(',') + '\n';
  outStream.write(header);

  if (!fs.existsSync(DATASETS_DIR)) {
    console.error(`Datasets directory not found: ${DATASETS_DIR}`);
    process.exit(1);
  }

  let processed = 0;
  let skipped = 0;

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

    const companyName = obj.name || obj.company || obj.title || '';
    const websiteURL = obj.url || obj.website || '';

    // Prefer explicit phone fields, fallback to raw text search
    let rawPhone = obj.phone || obj.telephone || obj.phoneNumber || (obj.metadata && obj.metadata.phone) || '';
    if (!rawPhone) {
      const found = extractPhoneFromText(raw);
      if (found) rawPhone = found;
    }

    const res = validateAndNormalize(rawPhone || '', process.env.DEFAULT_COUNTRY || 'US');

    const row = [companyName, websiteURL, rawPhone || '', res.e164 || '', res.valid ? 'true' : 'false', res.error || '', dirent.name]
      .map(csvQuote).join(',') + '\n';

    const ok = outStream.write(row);
    if (!ok) await new Promise((res) => outStream.once('drain', res));

    processed++;
  }

  try { await dir.close(); } catch (e) { /* ignore */ }

  outStream.end();
  await new Promise((res) => outStream.once('finish', res));

  console.log(`Completed phone validation export: ${OUT_FILE}`);
  console.log(`Processed: ${processed}, Skipped: ${skipped}`);
}

run().catch((err) => {
  console.error('verifyPhones failed:', err);
  process.exit(1);
});
