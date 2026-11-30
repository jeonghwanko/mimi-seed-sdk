import { requireOnestoreCredentials, type OnestoreCredentials } from '../auth/onestore-auth.js';
import { APP_VERSION_URL, getAccessToken, iapHost, iapRequest } from './client.js';
import { formatOnestoreError, formatVersionError } from './errors.js';
import { fetchWithTimeout } from '../lib/http.js';
import { encodePathSegment } from '../lib/url-path.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    needPackage: 'packageName 이 필요합니다. 인자로 넘기거나 mimi-seed auth onestore 에서 패키지 네임을 저장하세요.',
    needOsVer: 'deviceModelCd 를 쓰면 osVer 도 함께 넣어야 합니다 (원스토어 API 규격).',
  },
  {
    needPackage: 'packageName is required. Pass it as an argument or save it with mimi-seed auth onestore.',
    needOsVer: 'When deviceModelCd is set, osVer is also required (ONE store API rule).',
  },
);

export interface ClientOpts {
  clientId?: string;
  marketCode?: OnestoreCredentials['marketCode'];
}

function creds(opts: ClientOpts = {}): OnestoreCredentials {
  const c = requireOnestoreCredentials(opts.clientId);
  return opts.marketCode ? { ...c, marketCode: opts.marketCode } : c;
}

export async function verifyCredentials(opts: ClientOpts = {}) {
  const c = creds(opts);
  const token = await getAccessToken(c, { force: true });
  return {
    ok: true,
    clientId: token.clientId,
    packageName: c.packageName,
    environment: c.environment,
    marketCode: c.marketCode,
    host: iapHost(c),
    expiresIn: token.expiresIn,
    scope: token.scope,
    tokenType: token.tokenType,
  };
}

export async function getAppVersion(input: {
  packageName?: string;
  deviceModelCd?: string;
  osVer?: string;
  sdkVersion?: string;
  clientId?: string;
}) {
  const pkg = input.packageName?.trim() || requireOnestoreCredentials(input.clientId).packageName;
  if (!pkg) {
    throw new Error(M().needPackage);
  }
  if (input.deviceModelCd && !input.osVer) {
    throw new Error(M().needOsVer);
  }
  const url = new URL(APP_VERSION_URL);
  url.searchParams.set('pkgNm', pkg);
  if (input.deviceModelCd) url.searchParams.set('deviceModelCd', input.deviceModelCd);
  if (input.osVer) url.searchParams.set('osVer', input.osVer);
  if (input.sdkVersion) url.searchParams.set('sdkVersion', input.sdkVersion);
  const res = await fetchWithTimeout(url);
  const text = await res.text();
  if (!res.ok) throw new Error(formatOnestoreError(res.status, text));
  let response: { result?: { code?: string; desc?: string } } | null;
  try {
    response = JSON.parse(text) as typeof response;
  } catch {
    throw new Error(formatVersionError(res.status));
  }
  const result = response?.result;
  if (result?.code !== '000') {
    throw new Error(formatVersionError(
      res.status, result?.code, typeof result?.desc === 'string' ? result.desc : undefined,
    ));
  }
  return response;
}

function purchasePath(
  kind: 'inapp' | 'auto' | 'subscription' | 'all', clientId: string, productId: string, token: string, suffix = '',
): `/v7/${string}` {
  return `/v7/apps/${encodePathSegment(clientId)}/purchases/${kind}/products/${encodePathSegment(productId)}/${encodePathSegment(token)}${suffix}`;
}

export async function getPurchase(opts: ClientOpts & { productId: string; purchaseToken: string }) {
  const c = creds(opts);
  return iapRequest({ creds: c, path: purchasePath('inapp', c.clientId, opts.productId, opts.purchaseToken) });
}

export async function getRecurringPurchase(opts: ClientOpts & { productId: string; purchaseToken: string }) {
  const c = creds(opts);
  return iapRequest({ creds: c, path: purchasePath('auto', c.clientId, opts.productId, opts.purchaseToken) });
}

export async function getSubscription(opts: ClientOpts & { productId: string; purchaseToken: string }) {
  const c = creds(opts);
  return iapRequest({ creds: c, path: purchasePath('subscription', c.clientId, opts.productId, opts.purchaseToken) });
}

export interface ListQuery {
  continuationKey?: string;
  startTime?: string | number;
  endTime?: string | number;
  maxResults?: number;
}

function listQuery(q: ListQuery): Record<string, string | number | undefined> {
  return {
    continuationKey: q.continuationKey,
    startTime: q.startTime,
    endTime: q.endTime,
    maxResults: q.maxResults,
  };
}

export async function listVoidedPurchases(opts: ClientOpts & ListQuery = {}) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    path: `/v7/apps/${encodePathSegment(c.clientId)}/voided-purchases`,
    query: listQuery(opts),
  });
}

export async function listUnconfirmedPurchases(opts: ClientOpts & ListQuery = {}) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    path: `/v7/apps/${encodePathSegment(c.clientId)}/unconfirmed-purchases`,
    query: listQuery(opts),
  });
}

export async function acknowledgePurchase(opts: ClientOpts & {
  productId: string;
  purchaseToken: string;
  developerPayload?: string;
}) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    method: 'POST',
    path: purchasePath('all', c.clientId, opts.productId, opts.purchaseToken, '/acknowledge'),
    jsonBody: opts.developerPayload !== undefined ? { developerPayload: opts.developerPayload } : undefined,
  });
}

export async function consumePurchase(opts: ClientOpts & {
  productId: string;
  purchaseToken: string;
  developerPayload?: string;
}) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    method: 'POST',
    path: purchasePath('inapp', c.clientId, opts.productId, opts.purchaseToken, '/consume'),
    jsonBody: opts.developerPayload !== undefined ? { developerPayload: opts.developerPayload } : undefined,
  });
}

export async function cancelRecurring(opts: ClientOpts & { productId: string; purchaseToken: string }) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    method: 'POST',
    path: purchasePath('auto', c.clientId, opts.productId, opts.purchaseToken, '/cancel'),
  });
}

export async function reactivateRecurring(opts: ClientOpts & { productId: string; purchaseToken: string }) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    method: 'POST',
    path: purchasePath('auto', c.clientId, opts.productId, opts.purchaseToken, '/reactivate'),
  });
}

export async function cancelSubscription(opts: ClientOpts & { productId: string; purchaseToken: string }) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    method: 'POST',
    path: purchasePath('subscription', c.clientId, opts.productId, opts.purchaseToken, '/cancel'),
  });
}

export async function reactivateSubscription(opts: ClientOpts & { productId: string; purchaseToken: string }) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    method: 'POST',
    path: purchasePath('subscription', c.clientId, opts.productId, opts.purchaseToken, '/reactivate'),
  });
}

export async function deferSubscription(opts: ClientOpts & {
  productId: string;
  purchaseToken: string;
  deferPeriod: number;
}) {
  const c = creds(opts);
  return iapRequest({
    creds: c,
    method: 'POST',
    path: purchasePath('subscription', c.clientId, opts.productId, opts.purchaseToken, '/defer'),
    jsonBody: { deferPeriod: opts.deferPeriod },
  });
}
