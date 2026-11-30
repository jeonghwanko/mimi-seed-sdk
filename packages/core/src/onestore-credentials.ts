export const ONESTORE_CLIENT_ID_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;

export type OnestoreEnvironment = 'commercial' | 'sandbox';
export type OnestoreMarketCode = 'MKT_ONE' | 'MKT_GLB';

export interface OnestoreCredentials {
  clientId: string;
  clientSecret: string;
  environment: OnestoreEnvironment;
  marketCode: OnestoreMarketCode;
  packageName?: string;
  legacyHost?: boolean;
}

export function parseOnestoreCredentials(value: unknown, expectedId?: string): OnestoreCredentials | null {
  if (!value || typeof value !== 'object') return null;
  const { clientId, clientSecret, environment, marketCode, packageName, legacyHost } = value as Record<string, unknown>;
  if (
    typeof clientId !== 'string' || !ONESTORE_CLIENT_ID_PATTERN.test(clientId) ||
    typeof clientSecret !== 'string' || !clientSecret.trim() ||
    (expectedId !== undefined && clientId !== expectedId) ||
    (environment !== 'sandbox' && environment !== 'commercial') ||
    (marketCode !== 'MKT_ONE' && marketCode !== 'MKT_GLB') ||
    (legacyHost !== undefined && typeof legacyHost !== 'boolean')
  ) return null;
  return {
    clientId, clientSecret, environment, marketCode,
    packageName: typeof packageName === 'string' ? packageName.trim() || undefined : undefined,
    legacyHost: environment === 'commercial' && legacyHost === true,
  };
}
