import { fetchWithTimeout } from '../lib/http.js';
import { encodePathSegment } from '../lib/url-path.js';
import { parseHttpUrl, readCapped } from './http-utils.js';
import { M } from './messages.js';

/** indexnow.org/searchengines.json 에 등록된 네이버 엔드포인트. */
export const NAVER_INDEXNOW_ENDPOINT = 'https://searchadvisor.naver.com/indexnow';

/** IndexNow 프로토콜: POST 1회 최대 URL 수. */
export const INDEXNOW_MAX_URLS = 10_000;

/** IndexNow 프로토콜: 8–128자, 영문·숫자·대시. */
export const INDEXNOW_KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/;

export interface IndexNowInput {
  urls: string[];
  key: string;
  /** 키 파일이 사이트 루트(`/<key>.txt`)가 아닐 때만. */
  keyLocation?: string;
}

export interface IndexNowResult {
  endpoint: string;
  status: number;
  host: string;
  keyLocation: string;
  submitted: number;
}

function prepareSubmission({ urls, key, keyLocation }: IndexNowInput) {
  if (!INDEXNOW_KEY_PATTERN.test(key)) {
    throw new Error(M().badKey);
  }
  // 정규화(호스트 소문자·# 제거) 뒤에 중복을 없앤다 — 입력 문자열 기준이면 같은 URL 이 여러 번 나간다.
  const byHref = new Map<string, URL>();
  for (const raw of urls) {
    if (!raw.trim()) continue;
    const url = parseHttpUrl(raw, 'urls');
    byHref.set(url.href, url);
  }
  const parsed = [...byHref.values()];
  if (parsed.length === 0) throw new Error(M().noUrls);
  if (parsed.length > INDEXNOW_MAX_URLS) throw new Error(M().tooMany(INDEXNOW_MAX_URLS));

  // IndexNow 의 범위는 URL 접두어다 — 호스트만이 아니라 스킴까지 같아야 한다.
  const origin = parsed[0].origin;
  const foreign = parsed.find((u) => u.origin !== origin);
  if (foreign) {
    throw new Error(M().mixedOrigins(origin, foreign.origin));
  }

  const keyUrl = keyLocation
    ? parseHttpUrl(keyLocation, 'keyLocation')
    : new URL(`/${encodePathSegment(key)}.txt`, origin);
  if (keyUrl.origin !== origin) {
    throw new Error(M().keyOrigin(origin));
  }
  const keyDir = keyUrl.pathname.slice(0, keyUrl.pathname.lastIndexOf('/') + 1);
  const outside = parsed.find((u) => !u.pathname.startsWith(keyDir));
  if (outside) {
    throw new Error(M().outsideKeyDir(keyDir, outside.href));
  }
  return { key, keyLocation, keyUrl, urlList: parsed.map((url) => url.href) };
}

async function verifyKeyFile(keyUrl: URL, key: string): Promise<void> {
  // 사전 확인: 키 파일이 리다이렉트 없이 200 으로, 내용이 key 그대로 열려야 한다.
  const keyRes = await fetchWithTimeout(keyUrl, { redirect: 'manual' });
  let keyBody = '';
  if (keyRes.status === 200) {
    const { text, truncated } = await readCapped(keyRes, 4096);
    if (!truncated) keyBody = text.trim();
  } else {
    await keyRes.body?.cancel();
  }
  if (keyRes.status !== 200 || keyBody !== key) {
    const why = keyRes.status !== 200 ? M().keyStatus(keyRes.status) : M().keyMismatch;
    throw new Error(M().keyCheckFailed(keyUrl.href, why, keyUrl.pathname).join('\n'));
  }
}

/**
 * 네이버 IndexNow 로 URL 변경을 알린다.
 *
 * 보내기 전에 키 파일을 직접 받아 key 와 같은지 확인한다 — 틀린 키는 엔드포인트가 403 만 돌려주고,
 * 같은 호스트에 틀린 키로 반복 제출하면 스팸 판정 위험만 커진다. 같은 URL 재제출은 안전하다.
 */
export async function submitIndexNow(input: IndexNowInput): Promise<IndexNowResult> {
  const { key, keyLocation, keyUrl, urlList } = prepareSubmission(input);
  await verifyKeyFile(keyUrl, key);

  // 429 도 재시도하지 않는다 — IndexNow 의 429 는 "스팸 의심"이라 연타가 상황을 악화시킨다.
  const res = await fetchWithTimeout(
    NAVER_INDEXNOW_ENDPOINT,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host: keyUrl.host,
        key,
        ...(keyLocation ? { keyLocation: keyUrl.href } : {}),
        urlList,
      }),
    },
    { maxAttempts: 1 },
  );
  const detail = (await readCapped(res, 2048)).text.trim().slice(0, 300);
  if (res.status === 200 || res.status === 202) {
    return { endpoint: NAVER_INDEXNOW_ENDPOINT, status: res.status, host: keyUrl.host, keyLocation: keyUrl.href, submitted: urlList.length };
  }
  throw new Error(
    M().submitFailed(M().indexNowStatus(res.status) ?? `HTTP ${res.status}`, detail),
  );
}
