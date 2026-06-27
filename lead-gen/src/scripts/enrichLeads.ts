import fs from 'fs';
import path from 'path';
import { promises as fsp } from 'fs';
import fetch from 'node-fetch';
import pkg from 'google-libphonenumber';
import { csvQuote, csvSplit } from '../utils/csv';
import { loadAndEnsureConfig } from '../utils/pipelineConfig';
const { PhoneNumberUtil, PhoneNumberFormat } = pkg as any;

const config = loadAndEnsureConfig();
const IN_FILE = config.paths.compiledCsv;
const OUT_FILE = config.paths.enrichedCsv;
const phoneUtil = PhoneNumberUtil.getInstance();

console.log(`[Obsidian Enrich] Input:  ${path.relative(process.cwd(), IN_FILE)}`);
console.log(`[Obsidian Enrich] Output: ${path.relative(process.cwd(), OUT_FILE)}`);

function extractEmails(html: string): string[] {
  const re = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const m = html.match(re);
  return m ? Array.from(new Set(m)) : [];
}

function extractPhones(html: string): string[] {
  // International phone pattern: captures +971, +44, +1, etc.
  const re = /(?:\+?\d{1,4}[\s-.]?)?\(?\d{2,4}\)?[\s-.]?\d{3,4}[\s-.]?\d{3,4}/g;
  const m = html.match(re);
  return m ? Array.from(new Set(m)) : [];
}

function extractInstagram(html: string): string[] {
  const re = /(?:https?:)?\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9_\.\-]+)/gi;
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) out.push(match[1]);
  return Array.from(new Set(out));
}

function extractFacebook(html: string): string[] {
  const re = /(?:https?:)?\/\/(?:www\.)?facebook\.com\/(?:pages\/)?([A-Za-z0-9_\.\-\/]+)/gi;
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    out.push(match[1].replace(/\/.+$/, '')); // strip path after the page name
  }
  return Array.from(new Set(out));
}

// Helper that performs a fetch with an AbortController timeout
async function doFetchWithTimeout(url: string, init: any, timeoutMs = 10000) {
  const ac = new AbortController();
  const id = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: ac.signal });
    clearTimeout(id);
    return resp;
  } catch (e) {
    clearTimeout(id);
    throw e;
  }
}

// Try HEAD first; if it fails or is non-OK, fall back to GET. Return the
// boolean validity and optionally the HTML body when GET succeeds to avoid
// double-fetching the same resource.
async function checkSslValid(url: string): Promise<{ valid: boolean; html?: string }> {
  try {
    const headResp = await doFetchWithTimeout(url, { method: 'HEAD', redirect: 'follow' }, 10000);
    if (headResp && headResp.ok) return { valid: true };
  } catch (e) {
    // HEAD failed (could be method not allowed or SSL/network error) — fall through
  }

  try {
    const getResp = await doFetchWithTimeout(url, { method: 'GET', redirect: 'follow' }, 15000);
    if (getResp && getResp.ok) {
      let html = '';
      try { html = await getResp.text(); } catch (e) { html = ''; }
      return { valid: true, html };
    }
  } catch (e) {
    // GET failed as well
  }

  return { valid: false };
}

async function enrich(): Promise<void> {
  await fsp.mkdir(path.dirname(OUT_FILE), { recursive: true });

  if (!fs.existsSync(IN_FILE)) {
    console.error('Compiled CSV not found:', IN_FILE);
    process.exit(1);
  }

  const inText = await fsp.readFile(IN_FILE, 'utf8');
  const lines = inText.split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) {
    console.error('Input CSV empty');
    process.exit(1);
  }

  const header = lines[0];
  const headerCols = csvSplit(header).map(h => String(h).replace(/^"|"$/g, '').trim().toLowerCase());
  const websiteIndex = Math.max(0, headerCols.findIndex(h => h.includes('website')));
  const phoneIndex = headerCols.findIndex(h => /phone/.test(h)) ;
  const newHeader = header + ',' + 'ssl_valid,discovered_emails,discovered_instagram,discovered_facebook,raw_phone,normalized_phone,phone_valid,phone_error,discovered_phones';
  const outStream = fs.createWriteStream(OUT_FILE, { encoding: 'utf8', flags: 'w' });
  outStream.write(newHeader + '\n');

  // Process rows sequentially to avoid bursting sockets; this script is
  // intended to be lightweight and run after compilation.
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i];
    const cols = csvSplit(row);
    // Determine website and phone columns from header mapping we computed
    const website = (cols[websiteIndex] || '').replace(/^"|"$/g, '').trim();
    let sslValid = '';
    let emails: string[] = [];
    let instas: string[] = [];
    let faces: string[] = [];
    let discoveredPhones: string[] = [];
    // Raw phone (from CSV) if present in header-based phoneIndex
    const rawPhoneCsv = (phoneIndex >= 0 ? (cols[phoneIndex] || '') : '').replace(/^"|"$/g, '').trim();
    let normalizedPhone = '';
    let phoneValid = '';
    let phoneError = '';

    if (website) {
      // Normalize URL: ensure protocol
      let url = website;
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/*/, '');

      const sslRes = await checkSslValid(url);
      sslValid = sslRes.valid ? 'true' : 'false';

      if (sslRes.valid) {
        let html = sslRes.html;
        if (!html) {
          try {
            const resp = await doFetchWithTimeout(url, { method: 'GET', redirect: 'follow' }, 15000);
            if (resp && resp.ok) html = await resp.text();
          } catch (e) {
            // ignore
          }
        }
        if (html) {
          emails = extractEmails(html);
          instas = extractInstagram(html);
          faces = extractFacebook(html);
          discoveredPhones = extractPhones(html);
        }
      }
    }

    // Phone normalization: prefer CSV phone column; fallback to discovered phones
    function normalizePhoneCandidate(candidate: string) {
      if (!candidate) return { e164: null, valid: false, error: 'empty' };
      try {
        let normalized = candidate;
        // UAE local numbers: 04XXXXXXX, 05XXXXXXX → prepend +971
        if (config.defaultCountry === 'AE') {
          const digits = candidate.replace(/\D/g, '');
          if (/^0[45]\d{7,8}$/.test(digits)) {
            normalized = '+971' + digits.slice(1);
          } else if (/^[45]\d{7,8}$/.test(digits)) {
            normalized = '+971' + digits;
          } else if (/^971[45]\d{7,8}$/.test(digits)) {
            normalized = '+' + digits;
          }
        }
        const num = phoneUtil.parseAndKeepRawInput(normalized, config.defaultCountry || 'US');
        if (phoneUtil.isValidNumber(num)) {
          const e164 = phoneUtil.format(num, PhoneNumberFormat.E164);
          return { e164, valid: true };
        }
        return { e164: null, valid: false, error: 'invalid-number' };
      } catch (e: any) {
        return { e164: null, valid: false, error: 'parse-error' };
      }
    }

    if (rawPhoneCsv) {
      const res = normalizePhoneCandidate(rawPhoneCsv);
      normalizedPhone = res.e164 || '';
      phoneValid = res.valid ? 'true' : 'false';
      phoneError = res.error || '';
    }
    if (!normalizedPhone && discoveredPhones.length > 0) {
      for (const p of discoveredPhones) {
        const res = normalizePhoneCandidate(p);
        if (res.valid && res.e164) {
          normalizedPhone = res.e164;
          phoneValid = 'true';
          phoneError = '';
          break;
        }
      }
      if (!normalizedPhone) {
        // report last attempted error if any
        const last = normalizePhoneCandidate(discoveredPhones[0]);
        phoneError = last.error || '';
        phoneValid = 'false';
      }
    }
    // If still not found, and there was a CSV phone but parsing failed, record that error
    if (!normalizedPhone && rawPhoneCsv && !phoneError) {
      const res = normalizePhoneCandidate(rawPhoneCsv);
      phoneError = res.error || '';
      phoneValid = res.valid ? 'true' : 'false';
    }

    // Reconstruct row from parsed cols using proper quoting so internal
    // double quotes and newlines don't break the CSV format.
    const reconstructedRow = cols.map(c => csvQuote(c.replace(/^"|"$/g, '').trim())).join(',');
    const appended = [sslValid, emails.join(';'), instas.join(';'), faces.join(';'), rawPhoneCsv, normalizedPhone, phoneValid, phoneError, discoveredPhones.join(';')]
      .map(csvQuote).join(',');
    outStream.write(reconstructedRow + ',' + appended + '\n');
  }

  outStream.end();
  await new Promise((r) => outStream.once('finish', r));
  console.log('Enrichment script saved and ready:', OUT_FILE);
}

enrich().catch((e) => {
  console.error('enrichLeads failed:', e);
  process.exit(1);
});
