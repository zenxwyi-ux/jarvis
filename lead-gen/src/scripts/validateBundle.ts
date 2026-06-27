import fs from 'fs';

const text = fs.readFileSync('storage/exports/premium_affluent_dental_leads_500_plus.csv', 'utf8');
const lines = text.split(/\r?\n/).filter(Boolean);

function csvSplit(line: string): string[] {
  const cols: string[] = []; let cur = ''; let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (inQuotes && line[i+1] === '"') { cur += '"'; i++; } else { inQuotes = !inQuotes; } continue; }
    if (ch === ',' && !inQuotes) { cols.push(cur); cur = ''; continue; }
    cur += ch;
  }
  cols.push(cur);
  return cols;
}

const header = csvSplit(lines[0]);
const regions: Record<string, number> = {};
let bad = 0;
for (let i = 1; i < lines.length; i++) {
  const cols = csvSplit(lines[i]);
  if (cols.length !== header.length) { bad++; continue; }
  const region = cols[cols.length-1].replace(/"/g, '');
  regions[region] = (regions[region] || 0) + 1;
}
const total = Object.values(regions).reduce((a, b) => a + b, 0);
console.log('Total rows: ' + total);
console.log('Malformed: ' + bad);
console.log('Columns: ' + header.length);
console.log('');
for (const [r, c] of Object.entries(regions).sort()) {
  console.log('  ' + r.padEnd(20) + c);
}
console.log('\nColumns:');
header.forEach((h, i) => console.log('  ' + i + ': ' + h.replace(/"/g, '')));
