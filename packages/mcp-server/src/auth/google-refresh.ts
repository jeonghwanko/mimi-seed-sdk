import { jsonFileProblem } from '../lib/json-file.js';
import { getMcpOAuthClient } from './constants.js';
import { authText, classifyError, type AuthErrorPayload } from './errors.js';
import { createOAuth2Client } from './google-oauth-client.js';
import {
  getStoredCredentials, getStoredTokens, googleTokenFilePath, readProfile,
  saveCredentials, saveTokens, type StoredTokens,
} from './google-token-store.js';

export type RefreshStatus =
  | { status: 'fresh'; tokens: StoredTokens; msUntilExpiry: number }
  | { status: 'refreshed'; tokens: StoredTokens; msUntilExpiry: number }
  | { status: 'expired_refresh_failed'; tokens: StoredTokens; error: AuthErrorPayload }
  | { status: 'unauthenticated'; error: AuthErrorPayload };

/**
 * 저장된 access_token이 만료/곧만료면 refresh_token으로 silent 갱신 시도.
 * - 갱신 성공 시 tokens.json 업데이트
 * - refresh_token 자체가 invalid한 경우 'expired_refresh_failed' 반환
 * - 토큰 자체가 없으면 'unauthenticated'
 *
 * MCP 도구와 CLI 양쪽에서 공유.
 */
/**
 * 사전 갱신 마진. 기존 60_000(1분)에서 300_000(5분)으로 상향 — Google OAuth access_token 의
 * 통상 lifetime 이 1h 이므로, 5분 마진으로 매 도구 호출 시 만료 임박 시 사전 갱신해
 * "토큰 만료 → 도구 fail → 재호출" 의 단절 마찰 제거. 5분 마진은 평균 도구 작업 시간을 흡수.
 */
// 같은 프로세스에서 병렬 툴 호출이 동시에 만료 임박을 보면 각자 refresh 하고 tokens.json 을
// 경쟁적으로 덮어썼다. 진행 중인 갱신을 프로필별로 공유해 refresh 를 1회로 합친다.
const inflightRefresh = new Map<string, Promise<RefreshStatus>>();

export function ensureFreshAccessToken(marginMs = 300_000, profile?: string): Promise<RefreshStatus> {
  const key = `${profile === undefined ? 'default' : 'profile:' + profile}\u0000${marginMs}`;
  const running = inflightRefresh.get(key);
  if (running) return running;
  const promise = ensureFreshAccessTokenOnce(marginMs, profile).finally(() => inflightRefresh.delete(key));
  inflightRefresh.set(key, promise);
  return promise;
}

async function ensureFreshAccessTokenOnce(marginMs: number, profile?: string): Promise<RefreshStatus> {
  const grant = profile === undefined ? undefined : readProfile(profile);
  const tokens = profile === undefined ? getStoredTokens() : grant?.tokens;
  if (!tokens) {
    // "토큰 없음"과 "토큰 파일이 깨짐"은 복구 명령은 같아도(재로그인) 원인은 다르다 — 깨졌으면 그렇다고 말한다.
    const file = googleTokenFilePath(profile);
    const problem = jsonFileProblem(file);
    return {
      status: 'unauthenticated',
      error: {
        code: 'UNAUTHENTICATED',
        ...(problem ? authText().tokenFileInvalid(file, problem) : authText().unauthenticated),
        retriable: false,
        needsReauth: true,
      },
    };
  }

  const now = Date.now();
  const msUntilExpiry = (tokens.expiry_date ?? 0) - now;
  if (tokens.expiry_date && msUntilExpiry > marginMs) {
    return { status: 'fresh', tokens, msUntilExpiry };
  }

  if (!tokens.refresh_token) {
    return {
      status: 'expired_refresh_failed',
      tokens,
      error: {
        code: 'NO_REFRESH_TOKEN',
        ...authText().noRefreshToken,
        retriable: false,
        needsReauth: true,
      },
    };
  }

  // refresh 시도 — credentials.json(디스크) 우선. 디스크에 있으면 원격 조회 자체를 안 한다 —
  // 매시간 refresh 가 웹 콘솔 생존에 의존하면 콘솔 장애가 모든 로컬 도구 호출을 죽인다.
  // 없을 때만 env → 원격(getMcpOAuthClient) 순으로 받고, 성공 시 디스크에 저장해
  // 원격 의존을 최초 1회로 끝낸다. 조회 실패는 raw throw 가 아니라 분류된 에러로 반환.
  let clientId: string;
  let clientSecret: string;
  const stored = profile === undefined ? getStoredCredentials() : grant?.credentials;
  if (stored?.clientId && stored?.clientSecret) {
    ({ clientId, clientSecret } = stored);
  } else {
    try {
      if (profile !== undefined) throw new Error(`Missing credentials for profile ${profile}. Sign in again.`);
      ({ clientId, clientSecret } = await getMcpOAuthClient());
      saveCredentials(clientId, clientSecret);
    } catch (e: unknown) {
      return {
        status: 'expired_refresh_failed',
        tokens,
        error: classifyError(e, { phase: 'refresh' }),
      };
    }
  }

  const client = createOAuth2Client(clientId, clientSecret);
  client.setCredentials({ refresh_token: tokens.refresh_token });

  try {
    const { credentials } = await client.refreshAccessToken();
    const refreshed: StoredTokens = {
      ...tokens,
      access_token: credentials.access_token ?? tokens.access_token,
      refresh_token: credentials.refresh_token ?? tokens.refresh_token,
      token_type: credentials.token_type ?? tokens.token_type ?? 'Bearer',
      expiry_date: credentials.expiry_date ?? Date.now() + 3600_000,
      // refresh 응답은 scope 를 생략할 수 있으므로 기존 값을 보존(blank 방지).
      scope: credentials.scope ?? tokens.scope,
    };
    if (getStoredTokens(profile)?.refresh_token !== tokens.refresh_token) {
      throw new Error('Google login changed during refresh. Retry with the selected profile.');
    }
    saveTokens(refreshed, profile);
    return {
      status: 'refreshed',
      tokens: refreshed,
      msUntilExpiry: refreshed.expiry_date - Date.now(),
    };
  } catch (e: unknown) {
    return {
      status: 'expired_refresh_failed',
      tokens,
      error: classifyError(e, { phase: 'refresh' }),
    };
  }
}
