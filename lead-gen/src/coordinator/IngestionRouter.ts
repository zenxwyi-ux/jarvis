import path from "path";
import crypto from "crypto";
import { writeFile, rename, access, readdir, unlink } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import DiskStorageManager from "../disk/DiskStorageManager";
import { Lead } from "../types";

import { AGGREGATOR_HOSTS, isAggregator as canonicalIsAggregator, normalizeUrl as canonicalNormalizeUrl, leadFilename as canonicalLeadFilename } from './canonical';

function shortHash(): string {
  return crypto.randomBytes(6).toString("hex");
}

/** Remove orphaned .tmp files older than maxAgeMs (default: 5 minutes). */
async function cleanupTmpFiles(dir: string, maxAgeMs = 5 * 60 * 1000): Promise<void> {
  try {
    const files = await readdir(dir);
    const now = Date.now();
    for (const f of files) {
      if (!f.endsWith('.tmp')) continue;
      try {
        const fp = path.join(dir, f);
        const stat = await import('node:fs/promises').then(fs => fs.stat(fp));
        if (now - stat.mtimeMs > maxAgeMs) {
          await unlink(fp).catch(() => {});
        }
      } catch (e) {
        // ignore per-file errors
      }
    }
  } catch (e) {
    // ignore readdir errors — cleanup is best-effort
  }
}

export class IngestionRouter {
  private DATASETS_DIR = path.resolve(process.cwd(), "storage", "datasets", "default");
  private writtenDomains = new Set<string>();
  // per-domain in-flight write promise to serialize writes for a single domain
  private pendingWrites = new Map<string, Promise<boolean>>();
  private successCount = 0;
  private errorCounts: Record<string, number> = {};

  constructor() {
    // Best-effort cleanup of orphaned .tmp files from previous runs
    void cleanupTmpFiles(this.DATASETS_DIR);
  }

  // ingest a fully-formed lead object. Returns true if a new lead file was created.
  async ingest(lead: Lead): Promise<boolean> {
    // defensive aggregator block
    if (canonicalIsAggregator(lead.url)) {
      await DiskStorageManager.appendLog({ ts: Date.now(), event: 'AGGREGATOR_BLOCKED', url: lead.url, sourceCoordinate: lead.sourceCoordinate });
      return false;
    }

    const normalized = canonicalNormalizeUrl(lead.url);

    // fast-path: already written in this process
    if (this.writtenDomains.has(normalized)) return false;

    // If a write is already in progress for this domain, wait for it and return the resulting state
    if (this.pendingWrites.has(normalized)) {
      try {
        const p = this.pendingWrites.get(normalized)!;
        const res = await p;
        return res;
      } catch (e) {
        // fallthrough to attempt write
      }
    }

    const p = (async (): Promise<boolean> => {
      const filename = canonicalLeadFilename(normalized);
      const filePath = path.join(this.DATASETS_DIR, filename);

      try {
        await access(filePath, fsConstants.F_OK);
        // file already on disk
        this.writtenDomains.add(normalized);
        return false;
      } catch {
        // file does not exist, proceed to write
      }

      const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${shortHash()}.tmp`;
      try {
        await writeFile(tmpPath, JSON.stringify(lead), { encoding: 'utf-8' });
        // rename into place (atomic on most platforms)
        await rename(tmpPath, filePath);

        // Defensive verification: ensure file is present before logging.
        // On some filesystems or transient errors rename may appear to succeed
        // but the file isn't visible; double-check with access/stat.
        let verified = false;
        const maxChecks = 3;
        for (let i = 0; i < maxChecks; i++) {
          try {
            await access(filePath, fsConstants.F_OK);
            verified = true;
            break;
          } catch (e) {
            // small backoff between checks
            await new Promise((r) => setTimeout(r, 100 * (i + 1)));
          }
        }

        if (!verified) {
          // If verification failed, attempt to remove tmp (best-effort) and report error
          const msg = `File verification failed after rename for ${filePath}`;
          try { await DiskStorageManager.appendLog({ ts: Date.now(), event: 'INGESTION_ERROR', error: msg, url: lead.url }); } catch (e) {}
          this.errorCounts['INGESTION_ERROR'] = (this.errorCounts['INGESTION_ERROR'] || 0) + 1;
          return false;
        }

        // Publish a canonical LEAD_WRITTEN event and make the log the source
        // of truth. Only mark the domain as written after the log entry has
        // been successfully appended. This prevents parity mismatches where
        // files exist on disk but logs.jsonl (the telemetry source) does not.
        const logEntry = {
          ts: Date.now(),
          event: 'LEAD_WRITTEN',
          file: filename,
          url: lead.url,
          scrapedAt: lead.scrapedAt,
          sourceCoordinate: lead.sourceCoordinate,
          nicheMatch: true
        };
        const maxLogAttempts = 3;
        let logged = false;
        for (let attempt = 0; attempt < maxLogAttempts; attempt++) {
          try {
            await DiskStorageManager.appendLog(logEntry);
            logged = true;
            break;
          } catch (e) {
            // small exponential backoff
            await new Promise((r) => setTimeout(r, 100 * Math.pow(2, attempt)));
          }
        }

        if (!logged) {
          // If we couldn't persist the LEAD_WRITTEN event, consider this an
          // ingestion/logging failure. Do not mutate writtenDomains so the
          // system can retry/reconcile later; record an error count.
          this.errorCounts['LOG_APPEND_FAILED'] = (this.errorCounts['LOG_APPEND_FAILED'] || 0) + 1;
          return false;
        }

        // Only after the log is durable do we update in-memory telemetry and
        // return success to callers.
        this.writtenDomains.add(normalized);
        this.successCount++;
        return true;
      } catch (err) {
        // If rename failed because another writer beat us to it, consider it written
        try {
          await access(filePath, fsConstants.F_OK);
          this.writtenDomains.add(normalized);
          return false;
        } catch (e) {
          // genuine failure
          const msg = String(err);
          try {
            await DiskStorageManager.appendLog({ ts: Date.now(), event: 'INGESTION_ERROR', error: msg, url: lead.url });
          } catch (ee) {}
          this.errorCounts['INGESTION_ERROR'] = (this.errorCounts['INGESTION_ERROR'] || 0) + 1;
          return false;
        }
      } finally {
        // cleanup tmp if it still exists is intentionally skipped to avoid races
      }
    })();

    this.pendingWrites.set(normalized, p);
    try {
      const res = await p;
      return res;
    } finally {
      this.pendingWrites.delete(normalized);
    }
  }

  async waitForIdle(): Promise<void> {
    const promises = Array.from(this.pendingWrites.values());
    if (promises.length === 0) return;
    await Promise.allSettled(promises);
  }

  getStats() {
    return {
      successCount: this.successCount,
      pendingWrites: this.pendingWrites.size,
      writtenDomains: this.writtenDomains.size,
      errorCounts: this.errorCounts
    };
  }
}

export default IngestionRouter;
