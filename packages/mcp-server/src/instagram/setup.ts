// Instagram 연결 — userId 자동 조회 → 토큰 검증 → 검증 성공 시에만 저장.
// MCP 도구(instagram_save_config)와 setup CLI(mimi-seed-social-auth)가 **공유**하는 구현.

import { saveInstagramConfig, type InstagramConfig } from './config.js';
import { metaTokenFreshness } from '../lib/meta-auth.js';
import * as api from './api.js';
import type { ConnectResult } from '../facebook/setup.js';
import type { SocialConfigOptions } from '../social/profile-store.js';
import { resolveSocialConfigTarget, socialTargetLabel } from '../social/profile-store.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    userIdFailed: (api: string) => `❌ userId 자동 조회 실패 (${api})`,
    userIdHint: 'userId를 명시적으로 전달하거나 토큰을 다시 확인하세요.',
    connected: (api: string) => `✅ Instagram 연결 확인 완료 (${api})`,
    target: (t: string) => `   저장 대상: ${t}`,
    account: (a: string) => `   계정: ${a}`,
    type: (t: string) => `   타입: ${t}`,
    followers: (n: string) => `   팔로워: ${n}`,
    posts: (n: number) => `   게시물: ${n}`,
    expires: (d: string) => `   토큰 만료(추정): ${d}`,
    verifyFailed: (api: string) => `❌ 토큰 검증 실패 (${api})`,
    verifyHint: '토큰을 다시 발급받거나 userId를 직접 지정해보세요.',
    refreshed: '✅ Instagram 토큰 갱신 완료',
    newExpiry: (d: string) => `   새 만료일: ${d}`,
    notRefreshable: '❌ Facebook 로그인 경로 토큰(EAA…)은 Meta가 갱신 API를 제공하지 않습니다. 다시 연결하세요: mimi-seed auth instagram',
    expired: '❌ 토큰이 이미 만료되어 갱신할 수 없습니다. 다시 연결하세요: mimi-seed auth instagram',
    tooSoon: (hours: number) => `⏳ 아직 갱신할 수 없습니다 — Meta는 발급 후 24시간이 지난 토큰만 갱신합니다 (약 ${hours}시간 남음). 지금 토큰은 그대로 유효합니다.`,
    refreshFailed: '❌ Instagram 토큰 갱신 실패',
    refreshRecovery: '   갱신이 계속 실패하면 다시 연결하세요: mimi-seed auth instagram',
  },
  {
    userIdFailed: (api: string) => `❌ Could not look up userId automatically (${api})`,
    userIdHint: 'Pass userId explicitly or check the token again.',
    connected: (api: string) => `✅ Instagram connection verified (${api})`,
    target: (t: string) => `   Saved to: ${t}`,
    account: (a: string) => `   Account: ${a}`,
    type: (t: string) => `   Type: ${t}`,
    followers: (n: string) => `   Followers: ${n}`,
    posts: (n: number) => `   Posts: ${n}`,
    expires: (d: string) => `   Token expires (estimated): ${d}`,
    verifyFailed: (api: string) => `❌ Token verification failed (${api})`,
    verifyHint: 'Issue a new token or specify userId directly.',
    refreshed: '✅ Instagram token refreshed',
    newExpiry: (d: string) => `   New expiry: ${d}`,
    notRefreshable: '❌ Meta has no refresh endpoint for Facebook-Login tokens (EAA…). Connect again: mimi-seed auth instagram',
    expired: '❌ The token has already expired and cannot be refreshed. Connect again: mimi-seed auth instagram',
    tooSoon: (hours: number) => `⏳ Not refreshable yet — Meta refreshes only tokens at least 24 hours old (about ${hours} hour(s) to go). The current token is still valid.`,
    refreshFailed: '❌ Instagram token refresh failed',
    refreshRecovery: '   If refreshing keeps failing, connect again: mimi-seed auth instagram',
  },
);

const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;

/** IGAA… = Instagram Login(신규) · EAA… = Facebook Login(FB Page + IG Business 연결 필요) */
export function detectApiType(accessToken: string): string {
  return accessToken.startsWith('IGAA') ? 'Instagram Login' : 'Facebook Login';
}

export async function connectInstagram(
  accessToken: string,
  userId?: string,
  assumeIssuedNow = true,
  options: SocialConfigOptions = {},
  expiresInSeconds?: number,
): Promise<ConnectResult> {
  if (expiresInSeconds !== undefined && (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0 || expiresInSeconds > 5_184_000)) {
    return { ok: false, text: 'Invalid Instagram token lifetime; nothing was saved.' };
  }
  // 프로필 ID를 네트워크 호출 전에 검증하고, 성공 응답에 실제 저장 대상을 남긴다.
  const target = resolveSocialConfigTarget('instagram', options);
  const apiType = detectApiType(accessToken);

  let resolvedUserId = userId;
  if (!resolvedUserId) {
    try {
      resolvedUserId = await api.fetchUserId(accessToken);
    } catch (err) {
      return {
        ok: false,
        text: [
          M().userIdFailed(apiType),
          `   ${(err as Error).message}`,
          '',
          M().userIdHint,
        ].join('\n'),
      };
    }
  }

  const now = Date.now();
  const expiresAt = assumeIssuedNow
    ? new Date(now + (expiresInSeconds === undefined ? SIXTY_DAYS_MS : expiresInSeconds * 1000)).toISOString()
    : undefined;

  try {
    const account = await api.getAccount({ accessToken, userId: resolvedUserId });
    saveInstagramConfig({
      accessToken,
      userId: resolvedUserId,
      expiresAt,
      ...(assumeIssuedNow ? { issuedAt: new Date(now).toISOString() } : {}),
      username: account.username,
    }, options);
    return {
      ok: true,
      text: [
        M().connected(apiType),
        M().target(socialTargetLabel(target)),
        M().account(`@${account.username}${account.name ? ` (${account.name})` : ''}`),
        `   ID: ${account.id}`,
        account.account_type ? M().type(account.account_type) : '',
        account.followers_count !== undefined
          ? M().followers(account.followers_count.toLocaleString())
          : '',
        account.media_count !== undefined ? M().posts(account.media_count) : '',
        expiresAt ? M().expires(expiresAt.slice(0, 10)) : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  } catch (err) {
    // 검증 실패 → 저장하지 않는다.
    return {
      ok: false,
      text: [
        M().verifyFailed(apiType),
        `   userId: ${resolvedUserId}`,
        `   ${(err as Error).message}`,
        '',
        M().verifyHint,
      ].join('\n'),
    };
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Refresh a saved Instagram-Login token before it expires, and overwrite it only after the account verifies.
 * Checks Meta's preconditions first so the answer says what to do instead of quoting a provider error.
 */
export async function refreshInstagramToken(
  cfg: InstagramConfig,
  options: SocialConfigOptions = {},
  now = Date.now(),
): Promise<ConnectResult> {
  const target = resolveSocialConfigTarget('instagram', options);
  if (!cfg.accessToken.startsWith('IGAA')) return { ok: false, text: M().notRefreshable };
  if (metaTokenFreshness(cfg.expiresAt, now).state === 'expired') return { ok: false, text: M().expired };
  const issuedMs = cfg.issuedAt ? Date.parse(cfg.issuedAt) : NaN;
  if (Number.isFinite(issuedMs) && now - issuedMs < DAY_MS) {
    return { ok: false, text: M().tooSoon(Math.max(1, Math.ceil((issuedMs + DAY_MS - now) / 3_600_000))) };
  }
  try {
    const refreshed = await api.refreshAccessToken(cfg.accessToken);
    const account = await api.getAccount({ accessToken: refreshed.accessToken, userId: cfg.userId });
    const expiresAt = new Date(now + refreshed.expiresInSeconds * 1000).toISOString();
    saveInstagramConfig({
      accessToken: refreshed.accessToken,
      userId: cfg.userId,
      username: account.username,
      expiresAt,
      issuedAt: new Date(now).toISOString(),
    }, options);
    return {
      ok: true,
      text: [
        M().refreshed,
        M().target(socialTargetLabel(target)),
        M().account(`@${account.username}`),
        M().newExpiry(expiresAt.slice(0, 10)),
      ].join('\n'),
    };
  } catch (err) {
    return { ok: false, text: [M().refreshFailed, `   ${(err as Error).message}`, M().refreshRecovery].join('\n') };
  }
}
