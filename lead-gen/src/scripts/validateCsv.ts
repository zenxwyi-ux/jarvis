import fs from 'fs';
import { csvSplit } from '../utils/csv';

const text = fs.readFileSync('storage/exports/enriched_dental_leads_nyc.csv', 'utf8');
const lines = text.split(/\r?\n/).filter(Boolean);

const headerCols = csvSplit(lines[0]).length;
console.log('Header columns:', headerCols);
let bad = 0;
for (let i = 1; i < lines.length; i++) {
  const c = csvSplit(lines[i]).length;
  if (c !== headerCols) {
    bad++;
    if (bad <= 3) console.log('BAD line', i+1, 'has', c, 'cols:', lines[i].substring(0, 200));
  }
}
console.log('Total data rows:', lines.length - 1);
console.log('Malformed rows:', bad);
if (bad === 0) console.log('CSV is clean - every row has', headerCols, 'columns');
