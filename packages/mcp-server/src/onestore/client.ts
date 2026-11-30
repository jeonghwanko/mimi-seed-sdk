import { createHash } from 'node:crypto';
import { fetchWithTimeout } from '../lib/http.js';
import type { OnestoreCredentials, OnestoreEnvironment, OnestoreMarketCode } from '../auth/onestore-auth.js';
import { errorCodeOf, formatOnestoreError, formatTokenError, formatTransportError } from './errors.js';

export const HOSTS = {
  commercial: 'https://iap-apis.onestore.net',
  sandbox: 'https://sbpp.onestore.net',
  legacy: 'https://apis.onestore.co.kr',
} as const;

export const APP_VERSION_URL = 'https://oneapi.onestore.net/api/devcenter/getAppVersion/v1';

export function iapHost(creds: OnestoreCredentials): string {
  if (creds.environment === 'sandbox') return HOSTS.sandbox;
  return creds.legacyHost ? HOSTS.legacy : HOSTS.commercial;
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();

function cacheKey(creds: OnestoreCredentials): string {
  return createHash('sha256').update(JSON.stringify([
    creds.clientId, iapHost(creds), creds.marketCode, creds.clientSecret,
  ])).digest('hex');
}

/** 테스트에서 캐시를 비운다. */
export function clearOnestoreTokenCache(): void {
  tokenCache.clear();
}

export async function getAccessToken(creds: OnestoreCredentials, opts?: { force?: boolean }): Promise<{
  accessToken: string;
  expiresIn: number;
  tokenType: string;
  scope?: string;
  clientId: string;
}> {
  const key = cacheKey(creds);
  const now = Date.now();
  const cached = tokenCache.get(key);
  // 공식 문서: 만료되거나 잔여 600초 미만이면 재발급
  if (!opts?.force && cached && cached.expiresAt - now > 600_000) {
    return {
      accessToken: cached.accessToken,
      expiresIn: Math.floor((cached.expiresAt - now) / 1000),
      tokenType: 'bearer',
      clientId: creds.clientId,
    };
  }

  const url = `${iapHost(creds)}/v7/oauth/token`;
  const body = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    grant_type: 'client_credentials',
  });
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-market-code': creds.marketCode,
    },
    body,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(formatTokenError(formatOnestoreError(res.status, text)));
  let json: { access_token?: string; expires_in?: number; token_type?: string; scope?: string; client_id?: string } | null;
  try {
    json = JSON.parse(text) as typeof json;
  } catch {
    throw new Error(formatTokenError());
  }
  if (typeof json?.access_token !== 'string' || !json.access_token.trim()) throw new Error(formatTokenError());
  const expiresIn = typeof json.expires_in === 'number' && Number.isFinite(json.expires_in) && json.expires_in > 0
    ? json.expires_in : 3600;
  tokenCache.set(key, { accessToken: json.access_token, expiresAt: Date.now() + expiresIn * 1000 });
  return {
    accessToken: json.access_token,
    expiresIn,
    tokenType: json.token_type ?? 'bearer',
    scope: json.scope,
    clientId: json.client_id ?? creds.clientId,
  };
}

export interface IapRequestOptions {
  method?: 'GET' | 'POST';
  path: `/v7/${string}`;
  query?: Record<string, string | number | undefined>;
  jsonBody?: unknown;
  creds: OnestoreCredentials;
}

export async function iapRequest<T = unknown>(opts: IapRequestOptions): Promise<T> {
  const token = await getAccessToken(opts.creds);
  const url = new URL(`${iapHost(opts.creds)}${opts.path}`);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v === undefined || v === '') continue;
      url.searchParams.set(k, String(v));
    }
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token.accessToken}`,
    'Content-Type': 'application/json',
    'x-market-code': opts.creds.marketCode,
  };
  const init: RequestInit = {
    method: opts.method ?? 'GET',
    redirect: 'error',
    headers,
  };
  if (opts.jsonBody !== undefined) init.body = JSON.stringify(opts.jsonBody);

  const send = async (accessToken: string) => {
    const h = { ...headers, Authorization: `Bearer ${accessToken}` };
    try {
      const res = await fetchWithTimeout(url, { ...init, headers: h });
      return { res, text: await res.text() };
    } catch {
      // Transport failures can include the full URL, whose path contains a purchase token.
      throw new Error(formatTransportError(init.method === 'POST'));
    }
  };

  let { res, text } = await send(token.accessToken);
  if (res.status === 401 && errorCodeOf(text) === 'AccessTokenExpired') {
    const fresh = await getAccessToken(opts.creds, { force: true });
    ({ res, text } = await send(fresh.accessToken));
  }
  if (!res.ok) throw new Error(formatOnestoreError(res.status, text));
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(formatOnestoreError(res.status, text));
  }
}

export type { OnestoreEnvironment, OnestoreMarketCode };
