import fs from 'fs';
import path from 'path';
import { promises as fsp } from 'fs';
import dns from 'dns';
import tls from 'tls';
import pkg from 'google-libphonenumber';
import { csvParseLine, csvQuote, extractDomain } from '../utils/csv';
import { loadAndEnsureConfig } from '../utils/pipelineConfig';
const { PhoneNumberUtil, PhoneNumberFormat, PhoneNumberType } = pkg as any;

// Use public resolvers — sandbox DNS may not resolve via system config
dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);

const config = loadAndEnsureConfig();
const CSV_FILE = config.paths.enrichedCsv;
const VERIFIED_FILE = config.paths.verifiedCsv;
const REPORT_FILE = config.paths.verificationReport;
const DEFAULT_COUNTRY = config.defaultCountry;

console.log(`[Obsidian Verify] Input:    ${path.relative(process.cwd(), CSV_FILE)}`);
console.log(`[Obsidian Verify] Output:   ${path.relative(process.cwd(), VERIFIED_FILE)}`);
console.log(`[Obsidian Verify] Report:   ${path.relative(process.cwd(), REPORT_FILE)}`);
console.log(`[Obsidian Verify] Country:  ${DEFAULT_COUNTRY}`);

const phoneUtil = PhoneNumberUtil.getInstance();

function verifyMX(domain: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (!domain) return resolve(false);
    dns.resolveMx(domain, (err, addresses) => {
      resolve(!err && addresses && addresses.length > 0);
    });
  });
}

function verifySSL(domain: string, retries = 1): Promise<{ valid: boolean; expiresAt: string | null }> {
  return new Promise((resolve) => {
    if (!domain) return resolve({ valid: false, expiresAt: null });
    let attempts = 0;
    const tryConnect = () => {
      attempts++;
      const socket = tls.connect({
        host: domain,
        port: 443,
        servername: domain,
        timeout: 10000
      }, () => {
        const cert = socket.getPeerCertificate();
        const expiresAt = cert.valid_to || null;
        socket.end();
        resolve({ valid: true, expiresAt });
      });
      socket.on('error', () => {
        if (attempts <= retries) setTimeout(tryConnect, 500);
        else resolve({ valid: false, expiresAt: null });
      });
      socket.on('timeout', () => {
        socket.destroy();
        if (attempts <= retries) setTimeout(tryConnect, 500);
        else resolve({ valid: false, expiresAt: null });
      });
    };
    tryConnect();
  });
}

function validatePhone(raw: string): {
  normalized: string;
  valid: boolean;
  possible: boolean;
  type: string;
  error: string | null;
} {
  const result = { normalized: '', valid: false, possible: false, type: 'unknown', error: null as string | null };
  if (!raw) return result;
  try {
    let normalized = raw;
    // UAE local numbers: 04XXXXXXX, 05XXXXXXX → prepend +971
    if (DEFAULT_COUNTRY === 'AE') {
      const digits = raw.replace(/\D/g, '');
      if (/^0[45]\d{7,8}$/.test(digits)) {
        normalized = '+971' + digits.slice(1);
      } else if (/^[45]\d{7,8}$/.test(digits)) {
        normalized = '+971' + digits;
      } else if (/^971[45]\d{7,8}$/.test(digits)) {
        normalized = '+' + digits;
      }
    }
    const num = phoneUtil.parse(normalized, DEFAULT_COUNTRY);
    result.normalized = phoneUtil.format(num, PhoneNumberFormat.E164);
    result.valid = phoneUtil.isValidNumber(num);
    result.possible = phoneUtil.isPossibleNumber(num);
    const pType = phoneUtil.getNumberType(num);
    const typeNames: Record<number, string> = {
      0: 'FIXED_LINE', 1: 'MOBILE', 2: 'FIXED_LINE_OR_MOBILE',
      3: 'TOLL_FREE', 4: 'PREMIUM_RATE', 5: 'SHARED_COST',
      6: 'VOIP', 7: 'PERSONAL_NUMBER', 8: 'PAGER',
      9: 'UAN', 10: 'VOICEMAIL', 11: 'UNKNOWN'
    };
    result.type = typeNames[pType] || 'UNKNOWN';
  } catch (e: any) {
    result.error = e.message || String(e);
  }
  return result;
}

async function verify() {
  const text = await fsp.readFile(CSV_FILE, 'utf8');
  const lines = text.split(/\r?\n/).filter(l => l.trim());

  if (lines.length === 0) {
    console.error('Empty CSV');
    process.exit(1);
  }

  const header = csvParseLine(lines[0]);
  const dataLines = lines.slice(1);

  // Build output header: original 19 cols + 6 verification cols
  // Use sv_ prefix to avoid collision with enrichment's phone_valid (col 15)
  const outHeader = [
    ...header.map(h => h.replace(/^"|"$/g, '').trim()),
    'mx_valid', 'ssl_valid_passive', 'ssl_expires',
    'sv_phone_valid', 'sv_phone_possible', 'sv_phone_type'
  ];

  const outStream = fs.createWriteStream(VERIFIED_FILE, { encoding: 'utf8', flags: 'w' });
  outStream.write(outHeader.map(csvQuote).join(',') + '\n');

  const report: {
    total: number;
    sectionHeaders: number;
    leads: number;
    passed: number;
    failed: number;
    byIssue: Record<string, number>;
    issues: Array<{ row: number; url: string; reason: string }>;
  } = {
    total: dataLines.length,
    sectionHeaders: 0,
    leads: 0,
    passed: 0,
    failed: 0,
    byIssue: {},
    issues: []
  };

  let rowNum = 0;
  const concurrency = 10;
  const queue: Array<{ line: string; idx: number }> = dataLines.map((line, idx) => ({ line, idx }));

  for (let i = 0; i < queue.length; i += concurrency) {
    const batch = queue.slice(i, i + concurrency);
    const results = await Promise.all(batch.map(async ({ line, idx }) => {
      const cols = csvParseLine(line);
      const cleanCols = cols.map(c => c.replace(/^"|"$/g, '').trim());

      // Detect section header row
      const firstCol = cleanCols[0] || '';
      if (firstCol.startsWith('---') && firstCol.endsWith('---')) {
        return { type: 'section', cols: cleanCols, line };
      }

      // Normal lead row — pad to 19
      while (cleanCols.length < 19) cleanCols.push('');

      const url = cleanCols[1] || '';
      // Prefer normalized_phone (col 14) from enrichment; fallback to raw_phone (col 13), then Phone Number (col 6)
      const rawPhone = (cleanCols[14] || cleanCols[13] || cleanCols[6] || '');
      const domain = extractDomain(url);

      const mxValid = await verifyMX(domain);
      const sslResult = await verifySSL(domain);
      const phoneResult = validatePhone(rawPhone);

      const issues: string[] = [];
      if (!mxValid) issues.push('no_mx');
      if (!sslResult.valid) issues.push('ssl_failed');
      if (!phoneResult.valid) issues.push('phone_invalid');
      if (!phoneResult.possible) issues.push('phone_impossible');

      return {
        type: 'lead',
        cols: cleanCols,
        mxValid,
        sslValid: sslResult.valid,
        sslExpires: sslResult.expiresAt,
        phoneResult,
        issues,
        domain
      };
    }));

    for (const result of results) {
      rowNum++;
      if (result.type === 'section') {
        report.sectionHeaders++;
        outStream.write(lineToCsv(result.cols) + '\n');
        continue;
      }

      const r = result as any;
      report.leads++;

      // Append verification columns
      const outCols = [
        ...r.cols,
        String(r.mxValid),
        String(r.sslValid),
        r.sslExpires || '',
        String(r.phoneResult.valid),
        String(r.phoneResult.possible),
        r.phoneResult.type
      ];
      outStream.write(outCols.map(csvQuote).join(',') + '\n');

      if (r.issues.length === 0) {
        report.passed++;
      } else {
        report.failed++;
        for (const issue of r.issues) {
          report.byIssue[issue] = (report.byIssue[issue] || 0) + 1;
        }
        report.issues.push({
          row: rowNum,
          url: r.cols[1] || '',
          reason: r.issues.join('; ')
        });
      }

      // Progress
      if (report.leads % 50 === 0) {
        process.stdout.write(`  ${report.leads}/${queue.length} leads checked...\r`);
      }
    }
  }

  outStream.end();
  await new Promise((r) => outStream.once('finish', r));

  // Write report JSON
  const summary = {
    timestamp: new Date().toISOString(),
    csvFile: CSV_FILE,
    verifiedFile: VERIFIED_FILE,
    totalLines: report.total,
    sectionHeaders: report.sectionHeaders,
    leadsChecked: report.leads,
    passed: report.passed,
    failed: report.failed,
    passRate: report.leads > 0 ? Math.round((report.passed / report.leads) * 100) + '%' : 'N/A',
    issuesByType: report.byIssue,
    failureList: report.issues.slice(0, 50) // cap at 50 rows for readability
  };
  await fsp.writeFile(REPORT_FILE, JSON.stringify(summary, null, 2), 'utf8');

  console.log('\n');
  console.log('=== SILENT VERIFICATION COMPLETE ===');
  console.log(`  Leads checked:   ${report.leads}`);
  console.log(`  Passed:          ${report.passed}`);
  console.log(`  Failed:          ${report.failed}`);
  console.log(`  Pass rate:       ${summary.passRate}`);
  if (report.failed > 0) {
    console.log(`\n  Issues found:`);
    for (const [issue, count] of Object.entries(report.byIssue).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${issue}: ${count}`);
    }
  }
  console.log(`\n  Verified CSV:    ${path.relative(process.cwd(), VERIFIED_FILE)}`);
  console.log(`  Report JSON:     ${path.relative(process.cwd(), REPORT_FILE)}`);
}

function lineToCsv(cols: string[]): string {
  const targetLen = 19;
  while (cols.length < targetLen) cols.push('');
  return cols.slice(0, targetLen).map(csvQuote).join(',');
}

verify().catch((err) => {
  console.error('silentVerify failed:', err);
  process.exit(1);
});
