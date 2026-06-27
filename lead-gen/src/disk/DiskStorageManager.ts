import path from 'path';
import { writeFile, appendFile, mkdir, access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { Lead } from '../types';

const STORAGE_ROOT = path.resolve(process.cwd(), 'storage');
const KVS_DIR = path.join(STORAGE_ROOT, 'key_value_stores', 'default');
const DATASETS_DIR = path.join(STORAGE_ROOT, 'datasets', 'default');
const LOGS_FILE = path.join(DATASETS_DIR, 'logs.jsonl');

async function ensureDir(p: string): Promise<void> {
  try { await access(p, fsConstants.F_OK); } catch (e) { await mkdir(p, { recursive: true }); }
}

export class DiskStorageManager {
  static async ensureStorageDirs(): Promise<void> {
    await ensureDir(KVS_DIR);
    await ensureDir(DATASETS_DIR);
    try { await access(LOGS_FILE, fsConstants.F_OK); } catch (e) { await writeFile(LOGS_FILE, '', { encoding: 'utf-8' }); }
  }

  // Internal queue to serialize log appends and avoid hitting OS file-handle
  // limits or racing concurrent appendFile calls under heavy load.
  private static _writeQueue: Array<{ payload: string; resolve: (v?: any) => void; reject: (e?: any) => void }> = [];
  private static _flushing = false;

  private static async _flushQueue(): Promise<void> {
    if (DiskStorageManager._flushing) return;
    DiskStorageManager._flushing = true;
    try {
      while (DiskStorageManager._writeQueue.length > 0) {
        const item = DiskStorageManager._writeQueue.shift()!;
        // Try a few times before giving up on a single entry
        let attempts = 0;
        let written = false;
        while (attempts < 4 && !written) {
          try {
            await appendFile(LOGS_FILE, item.payload, { encoding: 'utf-8' });
            written = true;
            item.resolve();
          } catch (e) {
            attempts++;
            // small backoff
            await new Promise((r) => setTimeout(r, 50 * attempts));
          }
        }
        if (!written) {
          item.reject(new Error('Failed to append log after retries'));
        }
      }
    } finally {
      DiskStorageManager._flushing = false;
    }
  }

  static async appendLog(line: Record<string, any>): Promise<void> {
    await DiskStorageManager.ensureStorageDirs();
    const payload = JSON.stringify(line) + '\n';
    return new Promise((resolve, reject) => {
      DiskStorageManager._writeQueue.push({ payload, resolve, reject });
      // fire-and-forget flush; callers await the promise returned here
      void DiskStorageManager._flushQueue();
    });
  }
}

export default DiskStorageManager;
