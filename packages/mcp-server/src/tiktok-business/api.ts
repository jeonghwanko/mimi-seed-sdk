import { fetchWithTimeout } from '../lib/http.js';
import { catalog } from '#core/lang.js';
import type { TikTokBusinessConfig } from './config.js';
import type {
  TikTokEnvelope,
  TikTokPublishData,
  TikTokPublishRequest,
  TikTokTokenData,
  TikTokVideoSettings,
} from './types.js';

export const TIKTOK_API_BASE = 'https://business-api.tiktok.com/open_api/v1.3';

const M = catalog(
  {
    unparseable: (endpoint: string, status: number) => `TikTok ${endpoint} 응답을 해석하지 못했습니다 (HTTP ${status}).`,
    failed: (endpoint: string, detail: string, code: unknown) => `TikTok ${endpoint} 실패: ${detail} (code ${String(code)})`,
    noTokenFields: (endpoint: string) => `TikTok ${endpoint} 응답에 필수 토큰 필드가 없습니다.`,
  },
  {
    unparseable: (endpoint: string, status: number) => `Could not parse the TikTok ${endpoint} response (HTTP ${status}).`,
    failed: (endpoint: string, detail: string, code: unknown) => `TikTok ${endpoint} failed: ${detail} (code ${String(code)})`,
    noTokenFields: (endpoint: string) => `The TikTok ${endpoint} response is missing required token fields.`,
  },
);

export class TikTokApiError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
    public readonly requestId?: string,
    public readonly outcomeUnknown = false,
  ) {
    super(message);
    this.name = 'TikTokApiError';
  }
}

function parseEnvelope<T>(text: string, status: number, endpoint: string, publishing = false): TikTokEnvelope<T> {
  let body: TikTokEnvelope<T>;
  try {
    body = JSON.parse(text) as TikTokEnvelope<T>;
    if (!Number.isInteger(body?.code)) throw new Error('Missing or invalid TikTok response code');
  } catch {
    throw new TikTokApiError(M().unparseable(endpoint, status), undefined, undefined, publishing);
  }
  if (status < 200 || status >= 300 || body.code !== 0) {
    throw new TikTokApiError(
      M().failed(endpoint, body.message || `HTTP ${status}`, body.code),
      body.code,
      body.request_id,
      // A server or gateway error can arrive after the post was accepted.
      publishing && (status >= 500 || status === 408 || (status >= 300 && status < 400) || body.code === 0),
    );
  }
  return body;
}

async function tokenPost(endpoint: string, payload: Record<string, string>): Promise<TikTokTokenData> {
  const response = await fetchWithTimeout(`${TIKTOK_API_BASE}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const envelope = parseEnvelope<TikTokTokenData>(await response.text(), response.status, endpoint);
  if (!envelope.data?.access_token || !envelope.data.refresh_token || !envelope.data.open_id) {
    throw new TikTokApiError(M().noTokenFields(endpoint));
  }
  return envelope.data;
}

export function exchangeAuthorizationCode(input: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authCode: string;
}): Promise<TikTokTokenData> {
  return tokenPost('/tt_user/oauth2/token/', {
    client_id: input.clientId,
    client_secret: input.clientSecret,
    grant_type: 'authorization_code',
    auth_code: input.authCode,
    redirect_uri: input.redirectUri,
  });
}

export function refreshAccessToken(config: TikTokBusinessConfig): Promise<TikTokTokenData> {
  return tokenPost('/tt_user/oauth2/refresh_token/', {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: config.refreshToken,
  });
}

async function authorizedRequest<T>(
  config: TikTokBusinessConfig,
  endpoint: string,
  method: 'GET' | 'POST',
  payload: Record<string, unknown>,
): Promise<T> {
  const url = new URL(`${TIKTOK_API_BASE}${endpoint}`);
  let body: string | undefined;
  if (method === 'GET') {
    for (const [key, value] of Object.entries(payload)) {
      if (value !== undefined) url.searchParams.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  } else {
    body = JSON.stringify(payload);
  }

  try {
    const response = await fetchWithTimeout(url, {
      method,
      headers: {
        'Access-Token': config.accessToken,
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
      body,
    }, method === 'POST' ? { maxAttempts: 1 } : {});
    return parseEnvelope<T>(await response.text(), response.status, endpoint, method === 'POST').data as T;
  } catch (error) {
    if (error instanceof TikTokApiError) throw error;
    throw new TikTokApiError(
      error instanceof Error ? error.message : String(error),
      undefined,
      undefined,
      method === 'POST',
    );
  }
}

export function inspectAccessToken(config: TikTokBusinessConfig): Promise<Record<string, unknown>> {
  return authorizedRequest(config, '/tt_user/token_info/get/', 'GET', {});
}

export function getBusinessAccount(config: TikTokBusinessConfig): Promise<Record<string, unknown>> {
  return authorizedRequest(config, '/business/get/', 'GET', { business_id: config.openId });
}

export function getVideoSettings(config: TikTokBusinessConfig): Promise<TikTokVideoSettings> {
  return authorizedRequest(config, '/business/video/settings/', 'GET', { business_id: config.openId });
}

export function publishVideo(config: TikTokBusinessConfig, request: TikTokPublishRequest): Promise<TikTokPublishData> {
  return authorizedRequest(config, '/business/video/publish/', 'POST', { ...request });
}

export function getPublishStatus(config: TikTokBusinessConfig, publishId: string): Promise<Record<string, unknown>> {
  return authorizedRequest(config, '/business/publish/status/', 'GET', {
    business_id: config.openId,
    publish_id: publishId,
  });
}
