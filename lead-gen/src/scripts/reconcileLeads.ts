import path from 'path';
import { promises as fsp } from 'fs';
import DiskStorageManager from '../disk/DiskStorageManager';

// Reconcile lead_*.json files on disk with logs.jsonl LEAD_WRITTEN entries.
// For any lead file that has no corresponding LEAD_WRITTEN (or RECONCILED)
// entry we append a LEAD_WRITTEN_RECONCILED event to logs.jsonl so telemetry
// and on-disk state are aligned.

async function main() {
  const DATASETS_DIR = path.resolve(process.cwd(), 'storage', 'datasets', 'default');
  const LOGS_FILE = path.join(DATASETS_DIR, 'logs.jsonl');

  // Ensure logs file exists and storage dirs are ready
  await DiskStorageManager.ensureStorageDirs();

  let logContent = '';
  try {
    logContent = await fsp.readFile(LOGS_FILE, 'utf8');
  } catch (e) {
    console.error('Failed to read logs.jsonl:', (e as Error).message);
    process.exit(1);
  }

  const loggedFiles = new Set<string>();
  for (const line of logContent.split(/\r?\n/)) {
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && (obj.event === 'LEAD_WRITTEN' || obj.event === 'LEAD_WRITTEN_RECONCILED') && obj.file) {
        loggedFiles.add(String(obj.file));
      }
    } catch (e) {
      // ignore malformed log lines
    }
  }

  // Scan dataset directory for lead files
  let dirents: string[] = [];
  try {
    dirents = await fsp.readdir(DATASETS_DIR);
  } catch (e) {
    console.error('Failed to list datasets directory:', (e as Error).message);
    process.exit(1);
  }

  const leadFiles = dirents.filter((n) => /^lead_.*\.json$/i.test(n));
  console.log(`Found ${leadFiles.length} lead files; ${loggedFiles.size} logged LEAD_WRITTEN entries.`);

  let reconciled = 0;
  for (const lf of leadFiles) {
    if (loggedFiles.has(lf)) continue;
    const filePath = path.join(DATASETS_DIR, lf);
    let raw = '';
    try {
      raw = await fsp.readFile(filePath, 'utf8');
    } catch (e) {
      console.warn(`Failed to read ${lf}:`, (e as Error).message);
      continue;
    }
    let obj: any = null;
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      console.warn(`Failed to parse ${lf}:`, (e as Error).message);
      continue;
    }

    const entry = {
      ts: Date.now(),
      event: 'LEAD_WRITTEN_RECONCILED',
      file: lf,
      url: obj.url || null,
      scrapedAt: obj.scrapedAt || null,
      sourceCoordinate: obj.sourceCoordinate || null,
      reconciled: true
    };

    try {
      await DiskStorageManager.appendLog(entry);
      reconciled++;
      console.log(`Reconciled ${lf}`);
    } catch (e) {
      console.error(`Failed to append reconciliation for ${lf}:`, (e as Error).message);
    }
  }

  console.log(`Reconciliation complete. Appended ${reconciled} LEAD_WRITTEN_RECONCILED entries.`);
}

main().catch((err) => {
  console.error('reconcileLeads failed:', err);
  process.exit(1);
});
