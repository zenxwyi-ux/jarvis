export type Coordinate = { lat: number; lng: number };

export type Lead = {
  name?: string | null;
  url: string;
  phone?: string | null;
  address?: string | null;
  scrapedAt: string;
  sourceCoordinate: Coordinate;
  metadata?: Record<string, any>;
};

export type BoundingBox = {
  north: number;
  south: number;
  east: number;
  west: number;
};

export type ConfigInput = {
  boundingBox: BoundingBox;
  targetNiche?: string;
  /** Legacy alias for targetNiche */
  niche?: string;
  region?: string;
  stepMeters?: number;
  zoom?: number;
  perCoordinateTimeoutMs?: number;
  /** Default country code for phone validation */
  defaultCountry?: string;
  /** Optional path overrides — auto-generated from region+niche if omitted */
  paths?: {
    slug?: string;
    datasetsDir?: string;
    compiledCsv?: string;
    enrichedCsv?: string;
    verifiedCsv?: string;
    verificationReport?: string;
    sniperPack?: string;
    techVulnerabilities?: string;
  };
};
