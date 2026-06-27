import crypto from 'crypto';

export const AGGREGATOR_HOSTS = ['zocdoc.com', 'zocdoc.info', 'nexhealth.com', 'nexhealth.info', 'patientsreach.io', 'aspendental.com', 'tebra.com', 'tebra.io'];

export function isAggregator(url: string): boolean {
  try {
    const parsed = new URL(url);
    return AGGREGATOR_HOSTS.some(host => parsed.hostname.includes(host));
  } catch {
    return false;
  }
}

export function normalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '');
    return `${parsed.protocol}//${host}`.toLowerCase();
  } catch {
    return rawUrl.toLowerCase();
  }
}

export function leadFilename(normalizedDomain: string): string {
  const hash = crypto.createHash('md5').update(normalizedDomain).digest('hex').slice(0, 12);
  return `lead_${hash}.json`;
}
