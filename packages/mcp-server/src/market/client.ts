import { fetchWithTimeout } from '../lib/http.js';
import { marketMessages as M } from './messages.js';

export const ITUNES_BASE = 'https://itunes.apple.com';
export const COUNTRY_RE = /^[a-z]{2}$/;
/** 도구 입력용 — 대소문자를 받고 register 가 소문자로 바꾼다. */
export const COUNTRY_INPUT_RE = /^[A-Za-z]{2}$/;
export const APP_ID_RE = /^[1-9][0-9]{0,14}$/;

export function assertCountry(country: string): void {
  if (!COUNTRY_RE.test(country)) throw new Error(M().badCountry(country));
}

export function assertAppId(appId: string): void {
  if (!APP_ID_RE.test(appId)) throw new Error(M().badAppId(appId));
}

export async function getJson(url: string, what: string): Promise<unknown> {
  const res = await fetchWithTimeout(url, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(M().httpFailed(what, res.status));
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(M().badJson(what), { cause: error });
  }
}

export type Raw = Record<string, unknown>;

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
