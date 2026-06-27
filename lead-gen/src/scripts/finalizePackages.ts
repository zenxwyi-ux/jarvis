import fs from 'fs';
import path from 'path';
import { promises as fsp } from 'fs';
import { csvParseLine, csvQuote } from '../utils/csv';
import { loadAndEnsureConfig } from '../utils/pipelineConfig';

const config = loadAndEnsureConfig();
const VERIFIED_CSV = config.paths.verifiedCsv;
const EXPORT_DIR = path.dirname(VERIFIED_CSV);

console.log(`[Obsidian Finalize] Input:  ${path.relative(process.cwd(), VERIFIED_CSV)}`);

async function finalize() {
  const text = await fsp.readFile(VERIFIED_CSV, 'utf8');
  const lines = text.split(/\r?\n/).filter(l => l.trim());

  const header = csvParseLine(lines[0]).map(h => h.replace(/^"|"$/g, '').trim());
  // Column indices — use sv_ prefixed columns from silentVerify (avoids collision
  // with enrichment's phone_valid at index 15)
  const idxPhoneValid = header.indexOf('sv_phone_valid');
  const idxSslValid = header.indexOf('ssl_valid_passive');
  const idxMxValid = header.indexOf('mx_valid');

  const sniperRows: string[] = [];
  const vulnRows: string[] = [];

  let dataStart = 1;
  // Skip section header rows in data for counting
  for (let i = 1; i < lines.length; i++) {
    const cols = csvParseLine(lines[i]).map(c => c.replace(/^"|"$/g, '').trim());
    if (cols[0] && cols[0].startsWith('---') && cols[0].endsWith('---')) {
      continue;
    }

    const phoneValid = cols[idxPhoneValid] === 'true';
    const sslOk = cols[idxSslValid] === 'true';
    const mxOk = cols[idxMxValid] === 'true';

    if (phoneValid) {
      sniperRows.push(lines[i]);
    }

    if (!sslOk || !mxOk) {
      vulnRows.push(lines[i]);
    }
  }

  console.log('=== SPLIT RESULTS ===');
  console.log(`  Phone-valid leads:      ${sniperRows.length}`);
  console.log(`  Tech-vulnerable leads:  ${vulnRows.length}`);

  // Write sniper pack
  const sniperFile = config.paths.sniperPack;
  const sStream = fs.createWriteStream(sniperFile, { encoding: 'utf8', flags: 'w' });
  sStream.write(lines[0] + '\n');
  for (const row of sniperRows) {
    sStream.write(row + '\n');
  }
  sStream.end();
  await new Promise(r => sStream.once('finish', r));

  // Write tech vulnerabilities
  const vulnFile = config.paths.techVulnerabilities;
  const vStream = fs.createWriteStream(vulnFile, { encoding: 'utf8', flags: 'w' });
  vStream.write(lines[0] + '\n');
  for (const row of vulnRows) {
    vStream.write(row + '\n');
  }
  vStream.end();
  await new Promise(r => vStream.once('finish', r));

  console.log(`\n  Wrote: ${path.relative(EXPORT_DIR, sniperFile)}`);
  console.log(`  Wrote: ${path.relative(EXPORT_DIR, vulnFile)}`);

  // Print 5-row sample of each
  console.log('\n===== SNIPER PACK SAMPLE (5 rows) =====');
  for (let i = 0; i < Math.min(5, sniperRows.length); i++) {
    const cols = csvParseLine(sniperRows[i]).map(c => c.replace(/^"|"$/g, '').trim());
    console.log(`  ${i+1}. ${cols[0]} | ${cols[1]} | phone=${cols[6]} | ${cols[18]}`);
  }

  console.log('\n===== TECH VULNERABILITIES SAMPLE (5 rows) =====');
  for (let i = 0; i < Math.min(5, vulnRows.length); i++) {
    const cols = csvParseLine(vulnRows[i]).map(c => c.replace(/^"|"$/g, '').trim());
    const issues = [];
    if (cols[idxSslValid] !== 'true') issues.push('SSL');
    if (cols[idxMxValid] !== 'true') issues.push('NO_MX');
    if (cols[idxPhoneValid] !== 'true') issues.push('PHONE');
    console.log(`  ${i+1}. ${cols[0]} | ${cols[1]} | FAIL: ${issues.join(', ')} | ${cols[18]}`);
  }

  console.log('\nDone.');
}

finalize().catch(err => { console.error(err); process.exit(1); });
