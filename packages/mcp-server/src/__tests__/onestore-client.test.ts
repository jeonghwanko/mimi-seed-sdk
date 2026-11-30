import { rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout } from '../lib/http.js';

const home = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const p = await import('node:path');
  return { dir: fs.mkdtempSync(p.join(os.tmpdir(), 'onestore-client-')) };
});

vi.mock('node:os', async (orig) => {
  const actual = await orig<typeof import('node:os')>();
  return { ...actual, default: { ...actual, homedir: () => home.dir }, homedir: () => home.dir };
});

vi.mock('../lib/http.js', () => ({ fetchWithTimeout: vi.fn() }));

import {
  APP_VERSION_URL,
  clearOnestoreTokenCache,
  getAccessToken,
  HOSTS,
  iapHost,
  iapRequest,
} from '../onestore/client.js';
import * as tools from '../onestore/tools.js';
import { saveOnestoreCredentials, type OnestoreCredentials } from '../auth/onestore-auth.js';

afterAll(() => rmSync(home.dir, { recursive: true, force: true }));

const fetchMock = vi.mocked(fetchWithTimeout);

function jsonRes(body: unknown, status = 200) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as Response;
}

const creds: OnestoreCredentials = {
  clientId: 'PID-ONE',
  clientSecret: randomUUID(),
  environment: 'commercial',
  marketCode: 'MKT_ONE',
};

beforeEach(() => {
  clearOnestoreTokenCache();
  fetchMock.mockReset();
  rmSync(path.join(home.dir, '.mimi-seed'), { recursive: true, force: true });
});

afterEach(() => {
  // 실네트워크로 나가지 않았는지: mock 이 아니면 실패했을 것. 호출 URL 만 공식 호스트인지 검사한다.
  for (const [url] of fetchMock.mock.calls) {
    const href = String(url);
    expect(
      href.startsWith('https://iap-apis.onestore.net') ||
        href.startsWith('https://sbpp.onestore.net') ||
        href.startsWith('https://apis.onestore.co.kr') ||
        href.startsWith('https://oneapi.onestore.net'),
    ).toBe(true);
  }
});

describe('원스토어 IAP 클라이언트', () => {
  it('호스트는 환경과 legacyHost 로 고른다', () => {
    expect(iapHost(creds)).toBe(HOSTS.commercial);
    expect(iapHost({ ...creds, environment: 'sandbox' })).toBe(HOSTS.sandbox);
    expect(iapHost({ ...creds, legacyHost: true })).toBe(HOSTS.legacy);
    expect(iapHost({ ...creds, environment: 'sandbox', legacyHost: true })).toBe(HOSTS.sandbox);
  });

  it('토큰을 client_credentials 로 발급하고 잔여 600초가 넘으면 캐시한다', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes({ access_token: 'tok-1', expires_in: 3600, token_type: 'bearer', client_id: 'PID-ONE' }),
    );
    const first = await getAccessToken(creds);
    expect(first.accessToken).toBe('tok-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${HOSTS.commercial}/v7/oauth/token`);
    expect((init as RequestInit).method).toBe('POST');
    expect((init as RequestInit).headers).toMatchObject({
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-market-code': 'MKT_ONE',
    });
    const body = String((init as RequestInit).body);
    expect(body).toContain('grant_type=client_credentials');
    expect(body).toContain('client_id=PID-ONE');
    expect(new URLSearchParams(body).get('client_secret')).toBe(creds.clientSecret);

    const second = await getAccessToken(creds);
    expect(second.accessToken).toBe('tok-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(jsonRes({ access_token: 'tok-2', expires_in: 3600, token_type: 'bearer' }));
    const forced = await getAccessToken(creds, { force: true });
    expect(forced.accessToken).toBe('tok-2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('AccessTokenExpired 401 이면 토큰을 다시 받아 한 번 재시도한다', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonRes({ access_token: 'old', expires_in: 3600, token_type: 'bearer' }))
      .mockResolvedValueOnce(jsonRes({ error: { code: 'AccessTokenExpired', message: 'expired' } }, 401))
      .mockResolvedValueOnce(jsonRes({ access_token: 'fresh', expires_in: 3600, token_type: 'bearer' }))
      .mockResolvedValueOnce(jsonRes({ purchaseState: 0 }));

    const result = await iapRequest({
      creds,
      path: '/v7/apps/PID-ONE/purchases/inapp/products/sku/token-1',
    });
    expect(result).toEqual({ purchaseState: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const retry = fetchMock.mock.calls[3];
    expect((retry[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer fresh' });
  });

  it('구매 조회 경로는 productId 와 토큰을 인코딩한다', async () => {
    saveOnestoreCredentials(creds);
    fetchMock
      .mockResolvedValueOnce(jsonRes({ access_token: 'tok', expires_in: 3600, token_type: 'bearer' }))
      .mockResolvedValueOnce(jsonRes({ ok: true }));
    await tools.getPurchase({ productId: 'sku/a', purchaseToken: 't k' });
    const call = fetchMock.mock.calls[1];
    expect(String(call[0])).toBe(
      `${HOSTS.commercial}/v7/apps/PID-ONE/purchases/inapp/products/${encodeURIComponent('sku/a')}/${encodeURIComponent('t k')}`,
    );
  });

  it('rejects dot segments before sending an IAP call', async () => {
    saveOnestoreCredentials(creds);
    await expect(tools.getPurchase({ productId: 'sku', purchaseToken: '..' })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('acknowledge 는 payload 가 없으면 본문을 보내지 않고, 있으면 developerPayload 를 보낸다', async () => {
    saveOnestoreCredentials(creds);
    fetchMock
      .mockResolvedValueOnce(jsonRes({ access_token: 'tok', expires_in: 3600, token_type: 'bearer' }))
      .mockResolvedValueOnce(jsonRes({}))
      .mockResolvedValueOnce(jsonRes({}));
    await tools.acknowledgePurchase({ productId: 'sku', purchaseToken: 'tok-p' });
    const first = fetchMock.mock.calls[1];
    expect(String(first[0])).toContain('/purchases/all/products/sku/tok-p/acknowledge');
    expect((first[1] as RequestInit).method).toBe('POST');
    expect((first[1] as RequestInit).body).toBeUndefined();

    await tools.acknowledgePurchase({ productId: 'sku', purchaseToken: 'tok-p', developerPayload: 'payload-1' });
    const second = fetchMock.mock.calls[2];
    expect((second[1] as RequestInit).body).toBe(JSON.stringify({ developerPayload: 'payload-1' }));
  });

  it('구독 연기는 deferPeriod 를 본문으로 보내고, 월정액 재개 경로는 /reactivate 다', async () => {
    saveOnestoreCredentials(creds);
    fetchMock
      .mockResolvedValueOnce(jsonRes({ access_token: 'tok', expires_in: 3600, token_type: 'bearer' }))
      .mockResolvedValueOnce(jsonRes({}))
      .mockResolvedValueOnce(jsonRes({}));
    await tools.deferSubscription({ productId: 'sub', purchaseToken: 'pt', deferPeriod: 7 });
    const defer = fetchMock.mock.calls[1];
    expect(String(defer[0])).toBe(
      `${HOSTS.commercial}/v7/apps/PID-ONE/purchases/subscription/products/sub/pt/defer`,
    );
    expect((defer[1] as RequestInit).body).toBe(JSON.stringify({ deferPeriod: 7 }));

    await tools.reactivateRecurring({ productId: 'auto', purchaseToken: 'pt' });
    const react = fetchMock.mock.calls[2];
    expect(String(react[0])).toBe(
      `${HOSTS.commercial}/v7/apps/PID-ONE/purchases/auto/products/auto/pt/reactivate`,
    );
  });

  it('getAppVersion 은 공개 API 라 자격증명 없이 pkgNm 만 붙인다', async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({ result: { code: '000' }, versionCode: 12 }));
    const result = await tools.getAppVersion({ packageName: 'com.example.app' });
    expect(result).toMatchObject({ result: { code: '000' }, versionCode: 12 });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(`${url.origin}${url.pathname}`).toBe(APP_VERSION_URL);
    expect(url.searchParams.get('pkgNm')).toBe('com.example.app');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deviceModelCd 만 있고 osVer 가 없으면 요청하지 않는다', async () => {
    await expect(tools.getAppVersion({ packageName: 'com.example.app', deviceModelCd: 'SM-S' })).rejects.toThrow(/osVer/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('토큰 오류는 시크릿을 메시지에 싣지 않는다', async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({ error: { code: 'AuthenticationFailed', message: creds.clientSecret } }, 401));
    const rejected = getAccessToken(creds);
    await expect(rejected).rejects.toThrow(/AuthenticationFailed/);
    await expect(rejected).rejects.not.toThrow(creds.clientSecret);
  });

  it('does not expose malformed token response bodies', async () => {
    const token = randomUUID();
    fetchMock.mockResolvedValueOnce(jsonRes(JSON.stringify({ access_token: token }).slice(0, -1)));
    const rejected = getAccessToken(creds);
    await expect(rejected).rejects.toThrow(/액세스 토큰|access token/i);
    await expect(rejected).rejects.not.toThrow(token);
  });

  it('does not reuse a token after the client secret changes', async () => {
    const first = randomUUID();
    const second = randomUUID();
    fetchMock.mockResolvedValueOnce(jsonRes({ access_token: first })).mockResolvedValueOnce(jsonRes({ access_token: second }));
    expect((await getAccessToken(creds)).accessToken).toBe(first);
    expect((await getAccessToken({ ...creds, clientSecret: randomUUID() })).accessToken).toBe(second);
  });

  it('does not expose purchase tokens in transport errors', async () => {
    saveOnestoreCredentials(creds);
    const purchaseToken = randomUUID();
    fetchMock.mockResolvedValueOnce(jsonRes({ access_token: randomUUID() }))
      .mockRejectedValueOnce(new Error(`timed out: /purchases/inapp/products/sku/${purchaseToken}`));
    const rejected = tools.consumePurchase({ productId: 'sku', purchaseToken });
    await expect(rejected).rejects.toThrow(/구매 상태|purchase state/i);
    await expect(rejected).rejects.not.toThrow(purchaseToken);
  });

  it('reports the public version API result code and description for HTTP 200 errors', async () => {
    fetchMock.mockResolvedValueOnce(jsonRes({ result: { code: '509', desc: 'Server Busy' } }));
    await expect(tools.getAppVersion({ packageName: 'com.example.app' })).rejects.toThrow(/509.*Server Busy/);
  });
});

