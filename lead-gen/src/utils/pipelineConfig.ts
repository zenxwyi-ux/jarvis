/**
 * Shared pipeline configuration loader.
 * Single source of truth for all scripts — reads from INPUT.json
 * and resolves output paths based on region and niche.
 */
import fs from 'fs';
import path from 'path';
import { BoundingBox } from '../types';

const CONFIG_PATH = path.resolve(process.cwd(), 'storage', 'key_value_stores', 'default', 'INPUT.json');
const EXPORT_DIR = path.resolve(process.cwd(), 'storage', 'exports');
const DATASETS_DIR = path.resolve(process.cwd(), 'storage', 'datasets', 'default');

export interface PipelinePaths {
  /** Raw lead JSONs directory */
  datasetsDir: string;
  /** Compiled CSV output (after compileLeads) */
  compiledCsv: string;
  /** Enriched CSV output (after enrichLeads) */
  enrichedCsv: string;
  /** Verified CSV output (after silentVerify) */
  verifiedCsv: string;
  /** Verification report JSON */
  verificationReport: string;
  /** Sniper pack output (phone-valid leads) */
  sniperPack: string;
  /** Tech vulnerabilities output (SSL/MX failures) */
  techVulnerabilities: string;
}

export interface PipelineConfig {
  region: string;
  targetNiche: string;
  boundingBox: BoundingBox;
  zoom: number;
  stepMeters?: number;
  perCoordinateTimeoutMs?: number;
  /** Default country code for phone validation (ISO 3166-1 alpha-2) */
  defaultCountry: string;
  /** Resolved file paths for the pipeline */
  paths: PipelinePaths;
}

/**
 * Load pipeline config from INPUT.json.
 * Auto-generates output paths from region + niche if not explicitly set.
 */
export function loadPipelineConfig(): PipelineConfig {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`INPUT.json not found at ${CONFIG_PATH}`);
  }

  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  const parsed = JSON.parse(raw);

  // Validate bounding box
  if (!parsed.boundingBox || typeof parsed.boundingBox !== 'object') {
    throw new Error('INPUT.json must contain a boundingBox object');
  }
  const bb = parsed.boundingBox;
  if (typeof bb.north !== 'number' || typeof bb.south !== 'number' ||
      typeof bb.east !== 'number' || typeof bb.west !== 'number') {
    throw new Error('boundingBox.north/south/east/west must be numbers');
  }
  if (bb.north <= bb.south) {
    throw new Error(`boundingBox.north (${bb.north}) must be greater than south (${bb.south})`);
  }
  if (bb.east <= bb.west) {
    throw new Error(`boundingBox.east (${bb.east}) must be greater than west (${bb.west})`);
  }

  // Resolve region
  const region = (parsed.region || 'unknown').toLowerCase().replace(/\s+/g, '_');
  const niche = (parsed.targetNiche || parsed.niche || 'leads').toLowerCase().replace(/\s+/g, '_');

  // Backward compat: map 'niche' -> 'targetNiche'
  if (parsed.niche && !parsed.targetNiche) {
    parsed.targetNiche = parsed.niche;
  }
  // Fitness normalization
  if (parsed.targetNiche && parsed.targetNiche.toLowerCase().includes('fitness')) {
    parsed.targetNiche = 'gym';
  }

  // Build file paths — use explicit paths if provided, otherwise auto-generate
  const slug = parsed.paths?.slug || `${niche}_${region}`;
  const paths: PipelinePaths = {
    datasetsDir: parsed.paths?.datasetsDir || DATASETS_DIR,
    compiledCsv: parsed.paths?.compiledCsv || path.join(EXPORT_DIR, `${slug}.csv`),
    enrichedCsv: parsed.paths?.enrichedCsv || path.join(EXPORT_DIR, `enriched_${slug}.csv`),
    verifiedCsv: parsed.paths?.verifiedCsv || path.join(EXPORT_DIR, `verified_${slug}.csv`),
    verificationReport: parsed.paths?.verificationReport || path.join(EXPORT_DIR, `report_${slug}.json`),
    sniperPack: parsed.paths?.sniperPack || path.join(EXPORT_DIR, `sniper_pack_${slug}.csv`),
    techVulnerabilities: parsed.paths?.techVulnerabilities || path.join(EXPORT_DIR, `vulns_${slug}.csv`),
  };

  return {
    region,
    targetNiche: parsed.targetNiche || '',
    boundingBox: bb,
    zoom: parsed.zoom ?? 15,
    stepMeters: parsed.stepMeters,
    perCoordinateTimeoutMs: parsed.perCoordinateTimeoutMs,
    defaultCountry: parsed.defaultCountry || 'US',
    paths,
  };
}

/**
 * Convenience: load config and ensure the export directory exists.
 */
export function loadAndEnsureConfig(): PipelineConfig {
  const config = loadPipelineConfig();
  fs.mkdirSync(path.dirname(config.paths.compiledCsv), { recursive: true });
  return config;
}
