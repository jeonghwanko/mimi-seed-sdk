// Facebook 페이지 연결 — 토큰 종류 판별 → Page 토큰 확보 → Meta 기준 만료 확인 → 검증 성공 시에만 저장.
//
// 이 로직은 MCP 도구(facebook_save_config), setup CLI(mimi-seed-social-auth)의 수동 경로,
// 그리고 내 Meta 앱 OAuth 로그인(social/meta-direct-login.ts)이 **공유**한다.
// 둘 중 하나에만 검증이 있으면 "CLI 로 저장했는데 도구가 못 읽는" 류의 드리프트가 생긴다.
//
// User 토큰을 받으면 /me/accounts 에서 그 페이지의 **Page 토큰**으로 바꿔 저장한다. User 토큰을 그대로
// 저장하면 페이지 게시가 실패하거나, User 토큰 수명(짧으면 몇 시간)에 묶인다.

import { saveFacebookConfig } from './config.js';
import * as api from './api.js';
import { inspectFacebookToken, type FacebookTokenInfo } from './token-inspect.js';
import type { SocialConfigOptions } from '../social/profile-store.js';
import type { MetaAppConfig } from '../social/meta-app-config.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    manyPages: '여러 페이지에 접근 가능합니다. pageId를 명시해주세요:',
    noPages:
      '❌ 이 토큰으로 관리할 수 있는 페이지가 없습니다.\n' +
      '   그 페이지에 역할(관리자·편집자)이 있는지, 로그인 때 페이지를 선택했는지 확인하세요.\n' +
      '   비즈니스 포트폴리오 소유 페이지는 business_management 권한이 필요할 수 있습니다.',
    pageNotListed: (id: string, list: string) => `❌ 페이지 ${id}는 이 토큰이 관리하는 페이지가 아닙니다. 가능한 페이지:\n${list}`,
    noPageToken: (name: string) => `❌ ${name} 페이지의 Page 토큰을 받지 못했습니다. pages_show_list · pages_manage_posts 권한을 확인하세요.`,
    pageIdFailed: (msg: string) => `❌ pageId 자동 조회 실패: ${msg}`,
    invalidToken: '❌ Meta가 이 토큰을 무효로 판정했습니다 (debug_token). 다시 로그인하세요: mimi-seed auth facebook',
    connected: '✅ Facebook 페이지 연결 완료',
    page: (name: string) => `   페이지: ${name}`,
    category: (c: string) => `   카테고리: ${c}`,
    followers: (n: string) => `   팔로워: ${n}`,
    expiry: (when: string) => `   토큰 만료: ${when}`,
    noExpiry: '   토큰 만료: 없음 (Meta 기준)',
    expiryUnknown: '   토큰 만료: 확인 못 함 (내 Meta 앱이 없거나, 다른 앱의 토큰이거나, debug_token 호출 실패)',
    verifyFailed: '❌ 토큰 검증 실패',
    verifyHint: '다시 연결하세요: mimi-seed auth facebook',
  },
  {
    manyPages: 'The token can access several pages. Specify pageId:',
    noPages:
      '❌ This token cannot manage any Page.\n' +
      '   Check that you have a role (admin or editor) on the Page and selected it during login.\n' +
      '   Pages owned by a business portfolio may need the business_management permission.',
    pageNotListed: (id: string, list: string) => `❌ Page ${id} is not one this token manages. Available pages:\n${list}`,
    noPageToken: (name: string) => `❌ No Page token came back for ${name}. Check the pages_show_list and pages_manage_posts permissions.`,
    pageIdFailed: (msg: string) => `❌ Could not look up pageId automatically: ${msg}`,
    invalidToken: '❌ Meta reports this token as invalid (debug_token). Sign in again: mimi-seed auth facebook',
    connected: '✅ Facebook Page connected',
    page: (name: string) => `   Page: ${name}`,
    category: (c: string) => `   Category: ${c}`,
    followers: (n: string) => `   Followers: ${n}`,
    expiry: (when: string) => `   Token expires: ${when}`,
    noExpiry: '   Token expires: never (per Meta)',
    expiryUnknown: '   Token expires: not checked (no Meta app saved, a token from another app, or debug_token failed)',
    verifyFailed: '❌ Token verification failed',
    verifyHint: 'Connect again: mimi-seed auth facebook',
  },
);

export interface ConnectResult {
  ok: boolean;
  /** 사용자에게 그대로 보여줄 메시지 (MCP 는 content 로 감싸고, CLI 는 그대로 출력). */
  text: string;
  /** 토큰이 여러 페이지에 닿아 pageId 를 골라야 함 — 목록만 돌려주고 저장하지 않았다. */
  needsPageChoice?: boolean;
}

export interface FacebookConnectOptions extends SocialConfigOptions {
  /** App to ask debug_token with. Defaults to the saved Facebook app; a login passes the app it just used. */
  inspectWith?: MetaAppConfig | null;
}

const pageLine = (p: { id: string; name: string }) => `  • ${p.name} (${p.id})`;

/** Resolve the Page and its Page token from whatever token the user has. */
async function resolvePage(
  token: string,
  pageId: string | undefined,
): Promise<{ ok: true; pageId: string; pageToken: string } | { ok: false; result: ConnectResult }> {
  let pages: api.FacebookPageWithToken[] | null;
  try {
    pages = await api.listPagesWithTokens(token);
  } catch (err) {
    // A Page token cannot read /me/accounts: Graph answers code 100 ("nonexisting field"). Any other failure
    // (rate limit, outage, revoked token) is reported as it is, not mistaken for "this is a Page token".
    if (!/\(code 100\)/.test((err as Error).message)) {
      return { ok: false, result: { ok: false, text: M().pageIdFailed((err as Error).message) } };
    }
    pages = null;
  }

  if (pages === null || pages.length === 0) {
    try {
      const owner = await api.getTokenOwner(token);
      if (pageId && pageId !== owner.id) {
        return { ok: false, result: { ok: false, text: M().pageNotListed(pageId, pageLine({ id: owner.id, name: owner.name ?? owner.id })) } };
      }
      // An empty /me/accounts on a User token means "no Pages"; getPage below rejects a User id, so say why first.
      if (pages !== null) return { ok: false, result: { ok: false, text: M().noPages } };
      return { ok: true, pageId: owner.id, pageToken: token };
    } catch (err) {
      return { ok: false, result: { ok: false, text: M().pageIdFailed((err as Error).message) } };
    }
  }

  const list = pages.map(pageLine).join('\n');
  let chosen: api.FacebookPageWithToken | undefined;
  if (pageId) {
    chosen = pages.find((p) => p.id === pageId);
    if (!chosen) return { ok: false, result: { ok: false, text: M().pageNotListed(pageId, list) } };
  } else if (pages.length === 1) {
    chosen = pages[0];
  } else {
    return { ok: false, result: { ok: false, needsPageChoice: true, text: [M().manyPages, list].join('\n') } };
  }
  if (!chosen.access_token) return { ok: false, result: { ok: false, text: M().noPageToken(chosen.name) } };
  return { ok: true, pageId: chosen.id, pageToken: chosen.access_token };
}

function expiryLine(info: FacebookTokenInfo | null): string {
  if (!info) return M().expiryUnknown;
  return info.expiresAt === null ? M().noExpiry : M().expiry(info.expiresAt.slice(0, 10));
}

export async function connectFacebook(
  accessToken: string,
  pageId?: string,
  options: FacebookConnectOptions = {},
): Promise<ConnectResult> {
  const { inspectWith, ...saveOptions } = options;
  const resolved = await resolvePage(accessToken, pageId);
  if (!resolved.ok) return resolved.result;

  try {
    const info = inspectWith === undefined
      ? await inspectFacebookToken(resolved.pageToken)
      : await inspectFacebookToken(resolved.pageToken, inspectWith);
    if (info && !info.isValid) return { ok: false, text: M().invalidToken };

    const page = await api.getPage({ pageAccessToken: resolved.pageToken, pageId: resolved.pageId });
    saveFacebookConfig(
      {
        pageAccessToken: resolved.pageToken,
        pageId: resolved.pageId,
        pageName: page.name,
        // Only what Meta said: null = no expiry, absent = not checked. Never a guessed date.
        ...(info ? { expiresAt: info.expiresAt } : {}),
      },
      saveOptions,
    );
    return {
      ok: true,
      text: [
        M().connected,
        M().page(page.name),
        `   ID: ${page.id}`,
        page.category ? M().category(page.category) : '',
        page.followers_count !== undefined ? M().followers(page.followers_count.toLocaleString()) : '',
        expiryLine(info),
      ]
        .filter(Boolean)
        .join('\n'),
    };
  } catch (err) {
    // 검증 실패 → 저장하지 않는다.
    return {
      ok: false,
      text: [M().verifyFailed, `   ${(err as Error).message}`, '', M().verifyHint].join('\n'),
    };
  }
}
