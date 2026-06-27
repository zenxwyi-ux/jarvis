# Lead-Gen Pipeline Usage Guide

## Quick Start

```bash
# 1. Set city bounding box in INPUT.json
# 2. Run the pipeline
$env:PLAYWRIGHT_HEADLESS='true'; $env:LEGACY_ENGINE='1'; npx tsx src/index.ts

# 3. Compile leads to CSV
npx tsx src/scripts/compileLeads.ts --city=miami

# 4. Enrich with SSL, email, social, phone validation
npx tsx src/scripts/enrichLeads.ts --city=miami

# 5. Archive raw data
Move-Item storage/datasets/default/lead_*.json storage/archive/miami_raw/
```

## Pipeline Commands

### Core Pipeline
| Command | Description |
|---------|-------------|
| `npx tsx src/index.ts` | Run the scraper (resumes via logs.jsonl) |
| `npm run serve:dashboard` | Start the dashboard server |

### Post-Processing Scripts
| Command | Description |
|---------|-------------|
| `npx tsx src/scripts/compileLeads.ts --city=<city>` | JSON → CSV (output: `dental_leads_<city>.csv`) |
| `npx tsx src/scripts/enrichLeads.ts --city=<city>` | SSL, Email, Social, Phone normalization |
| `npx tsx src/scripts/bundleNationalLeads.ts` | Merge all regional CSVs into national bundle |
| `npx tsx src/scripts/silentVerify.ts` | Passive DNS MX + TLS verification |
| `npx tsx src/scripts/finalizePackages.ts` | Split into sniper pack + tech vulnerabilities |
| `npx tsx src/scripts/enrichedCsvToPdf.ts` | CSV → PDF |
| `npx tsx src/scripts/verifyPhones.ts` | Standalone phone validation |
| `npx tsx src/scripts/reconcileLeads.ts` | Reconcile lead files with logs.jsonl |

### Utilities
| Command | Description |
|---------|-------------|
| `npx tsx src/scripts/validateCsv.ts` | Check CSV column integrity |
| `npx tsx src/scripts/archiveDataset.ts` | Archive dataset contents |

## Environment Variables

| Variable | Values | Description |
|----------|--------|-------------|
| `PLAYWRIGHT_HEADLESS` | `true` / `false` | Run browser in headless mode |
| `LEGACY_ENGINE` | `1` / `0` | Enable aggressive scraping behavior |
| `LEAD_TARGET` | number | Stop after N unique leads |
| `SWEEP_LIMIT` | number | Limit coordinates processed |
| `DEFAULT_COUNTRY` | ISO code | Phone validation country (default: US) |
| `CITY` | string | Alternative to `--city=` arg |

## Configuration

### INPUT.json Format
```json
{
  "boundingBox": {
    "north": 25.85,
    "south": 25.70,
    "east": -80.10,
    "west": -80.35
  },
  "targetNiche": "dentist",
  "stepMeters": 800,
  "maxResults": 0
}
```

**Rules:**
- `north` must be > `south`
- `east` must be > `west`
- `stepMeters` controls grid density (smaller = more coordinates)

## City-by-City Workflow

For each target city:

1. **Config**: Update `storage/key_value_stores/default/INPUT.json`
2. **Scrape**: `npx tsx src/index.ts` (auto-resumes)
3. **Compile**: `npx tsx src/scripts/compileLeads.ts --city=<city>`
4. **Enrich**: `npx tsx src/scripts/enrichLeads.ts --city=<city>`
5. **Archive**: Move raw JSONs to `storage/archive/<city>_raw/`
6. **Bundle**: `npx tsx src/scripts/bundleNationalLeads.ts` (merges all cities)

## Output Files

### Per-City Outputs
- `storage/exports/dental_leads_<city>.csv` — Compiled leads (9 columns)
- `storage/exports/enriched_dental_leads_<city>.csv` — Enriched leads (18 columns)

### National Bundle
- `storage/exports/premium_affluent_dental_leads_500_plus.csv` — All cities merged (19 columns)
- `storage/exports/premium_affluent_dental_leads_500_plus_verified.csv` — With verification flags (25 columns)

### Final Deliverables
- `storage/exports/dental_sniper_pack_<N>.csv` — Phone-valid leads
- `storage/exports/dental_tech_vulnerabilities_<N>.csv` — SSL/MX failures
- `storage/exports/premium_affluent_dental_leads_500_plus.pdf` — PDF export

## CSV Column Reference

### Compiled CSV (9 columns)
```
Company Name, Website URL, Opportunity, Missing Meta Pixel, Missing Viewport Meta,
Email Address, Phone Number, Location, Scraped At
```

### Enriched CSV (18 columns)
```
[Compiled columns], ssl_valid, discovered_emails, discovered_instagram,
discovered_facebook, raw_phone, normalized_phone, phone_valid, phone_error,
discovered_phones
```

### Verified CSV (25 columns)
```
[Enriched columns], mx_valid, ssl_valid_passive, ssl_expires,
sv_phone_valid, sv_phone_possible, sv_phone_type
```

**Note:** `sv_phone_valid` uses `sv_` prefix to avoid collision with enrichment's `phone_valid`.

## Shared Utilities

- `src/utils/csv.ts` — CSV parsing (`csvQuote`, `csvParseLine`, `csvSplit`, `extractDomain`, `escapeHtml`)
- `src/utils/browser.ts` — Browser scraping helpers (`dismissOverlays`)

## Troubleshooting

### DNS Resolution Fails
Sandbox environments may fail system DNS. Verification scripts use:
```typescript
dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
```

### Resume Not Working
Pipeline resumes via `logs.jsonl` (COORD_ANCHORS events). If resuming fails:
1. Check `storage/datasets/default/logs.jsonl` exists
2. Verify COORD_ANCHORS events are logged

### CSV Malformed
Always use `csvQuote` from `src/utils/csv.ts`:
```typescript
import { csvQuote } from '../utils/csv';
const row = values.map(csvQuote).join(',');
```

### Phone Validation Issues
- Use `google-libphonenumber` for E.164 normalization
- Fall back to `Phone Number` column if `raw_phone` is empty
- `sv_phone_valid` column in verified CSV shows validation results
