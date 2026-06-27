/**
 * Shared CSV utilities used across compileLeads, enrichLeads, silentVerify,
 * bundleNationalLeads, finalizePackages, and enrichedCsvToPdf.
 */

/** Quote a value for safe CSV embedding. Escapes double-quotes and newlines. */
export function csvQuote(v: any): string {
  if (v === undefined || v === null) return '""';
  return '"' + String(v).replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
}

/**
 * Parse a single CSV line into an array of columns.
 * Handles escaped double-quotes ("") inside quoted fields.
 */
export function csvParseLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++; // skip escaped quote
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Alias for csvParseLine — some files use this name.
 * Also strips trailing \r\n from each column.
 */
export function csvSplit(line: string): string[] {
  return csvParseLine(line).map(c => c.replace(/\r?\n/g, ''));
}

/** Extract domain from a URL, stripping protocol and www prefix. */
export function extractDomain(url: string): string {
  let d = url.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  if (!d && url) d = url;
  return d;
}

/** Escape HTML special characters for safe embedding in HTML. */
export function escapeHtml(s: any): string {
  if (s === undefined || s === null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
