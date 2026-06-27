import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

// ES module __dirname shim
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATASETS_DIR = path.join(__dirname, '..', '..', 'storage', 'datasets', 'default');
const ARCHIVE_ROOT = path.join(__dirname, '..', '..', 'storage', 'archive', 'la_dentists');

async function archive() {
  if (!await fs.pathExists(DATASETS_DIR)) {
    console.error('Datasets dir not found:', DATASETS_DIR);
    process.exit(1);
  }

  const files = await fs.readdir(DATASETS_DIR);
  if (files.length === 0) {
    console.log('No files to archive.');
    return;
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(ARCHIVE_ROOT, ts);
  await fs.mkdirp(dest);

  // Move files atomically using fs-extra move which falls back to copy+remove
  for (const f of files) {
    const src = path.join(DATASETS_DIR, f);
    const dst = path.join(dest, f);
    try {
      await fs.move(src, dst, { overwrite: false });
    } catch (e) {
      console.error('Failed to move', src, e);
    }
  }

  console.log(`Archived ${files.length} files to ${dest}`);
}

archive().catch((err) => {
  console.error('archiveDataset failed:', err);
  process.exit(1);
});
