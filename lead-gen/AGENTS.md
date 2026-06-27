# Agent Guidance: Lead-Gen Pipeline

## Core Execution
- **Main Pipeline**: `npx tsx src/index.ts`
- **Dashboard**: `npm run serve:dashboard`
- **Env Vars**:
  - `PLAYWRIGHT_HEADLESS=true|false`
  - `LEGACY_ENGINE=1` (enables aggressive scraping behavior)
  - `SWEEP_LIMIT=N` (limit coordinates processed per run)

## Unified Configuration
All scripts read from a single source of truth: `storage/key_value_stores/default/INPUT.json`.
Output paths are auto-generated from `region` + `targetNiche` — no manual file renaming needed.

```json
{
  "region": "london",
  "targetNiche": "hair salon",
  "boundingBox": { "north": 51.52, "south": 51.49, "east": -0.11, "west": -0.15 },
  "zoom": 15,
  "defaultCountry": "GB"
}
```

**Auto-generated paths** (from `slug = {niche}_{region}`):
- Compiled: `storage/exports/{slug}.csv`
- Enriched: `storage/exports/enriched_{slug}.csv`
- Verified: `storage/exports/verified_{slug}.csv`
- Report: `storage/exports/report_{slug}.json`
- Sniper Pack: `storage/exports/sniper_pack_{slug}.csv`
- Vulns: `storage/exports/vulns_{slug}.csv`

## Pipeline Workflow (One Command Per Step)
```powershell
# Step 1: Scrape Google Maps
$env:LEGACY_ENGINE = "1"; npx tsx src/index.ts

# Step 2: Compile raw JSONs -> CSV
npx tsx src/scripts/compileLeads.ts

# Step 3: Enrich (SSL, Email, Social, Phone)
npx tsx src/scripts/enrichLeads.ts

# Step 4: Passive verification (DNS MX, TLS)
npx tsx src/scripts/silentVerify.ts

# Step 5: Split into sniper pack + tech vulns
npx tsx src/scripts/finalizePackages.ts
```

**To switch regions**: Edit `INPUT.json` with new coordinates, niche, and region. Re-run the chain.

## Switching Regions (Example: Dubai Boutiques)
```json
{
  "region": "dubai",
  "targetNiche": "clothing boutique",
  "boundingBox": { "north": 25.28, "south": 25.20, "east": 55.32, "west": 55.26 },
  "zoom": 15,
  "defaultCountry": "AE"
}
```
Then run the 5-step chain. Output auto-names to `clothing_boutique_dubai.csv` etc.

## Verification & Delivery
- **Passive Verification**: `npx tsx src/scripts/silentVerify.ts`
  - Performs DNS MX lookups and passive TLS handshake (no HTTP requests).
  - Outputs `verified_{slug}.csv` and `report_{slug}.json`.
  - **Note**: Verified CSV uses `sv_` prefixed columns to avoid collision with enrichment's `phone_valid`.
- **Bundling**: `npx tsx src/scripts/bundleNationalLeads.ts`
  - Merges regional CSVs into a unified national bundle with 19 columns (Enriched + Region).
  - Deduplicates by website domain.
- **PDF Generation**: `npx tsx src/scripts/enrichedCsvToPdf.ts` (CSV -> PDF).
- **Final Split**: `npx tsx src/scripts/finalizePackages.ts`
  - Splits verified CSV into `sniper_pack_{slug}.csv` (phone-valid) and `vulns_{slug}.csv` (SSL/MX failures).

## Shared Utilities
- `src/utils/pipelineConfig.ts`: **Single source of truth** — loads INPUT.json, resolves all file paths
- `src/utils/csv.ts`: CSV parsing (`csvQuote`, `csvParseLine`, `csvSplit`, `extractDomain`, `escapeHtml`)
- `src/utils/browser.ts`: Browser scraping helpers (`dismissOverlays`)
- `src/utils/stealth.ts`: Anti-detection browser config, EU/UK consent overlay handler

## Technical Gotchas
- **DNS Resolution**: Sandbox environments may fail system DNS. Use `dns.setServers(['8.8.8.8', '1.1.1.1'])` in verification scripts.
- **CSV Integrity**: Always use `csvQuote` from `src/utils/csv.ts` to escape double-quotes and newlines.
- **Phone Validation**: Use `google-libphonenumber` for E.164 normalization. `defaultCountry` in INPUT.json controls the parsing region.
- **Config Format**: `INPUT.json` expects `boundingBox` with `north > south` and `east > west`. Validated at startup.
- **Module System**: Project uses `"type": "commonjs"` in package.json but tsx handles ESM-style imports via tsconfig.
- **Archive Structure**: Raw lead JSONs are archived to `storage/archive/<city>_raw/<timestamp>/`. CSV exports go to `storage/exports/`.
- **Temp File Cleanup**: `IngestionRouter` automatically cleans up orphaned `.tmp` files on startup.
- **Google Maps Scraping**: Requires `LEGACY_ENGINE=1` for UK/EU regions. Consent overlays are dismissed automatically via `dismissConsentOverlays()`.
