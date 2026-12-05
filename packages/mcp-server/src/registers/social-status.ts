import { resolveAccount, assertIdentity } from '#core/project-accounts.js';
import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { ensureFreshAccessToken, getStoredTokens, youtubeUploadProfiles } from '../auth/google-auth.js';
import { summarizeGrantedDomains } from '../auth/scopes.js';
import { loadFacebookConfig } from '../facebook/config.js';
import { inspectFacebookToken } from '../facebook/token-inspect.js';
import { loadInstagramConfig } from '../instagram/config.js';
import { loadThreadsConfig } from '../threads/config.js';
import { loadTikTokBusinessConfig } from '../tiktok-business/config.js';
import { tokenFreshness as tiktokTokenFreshness } from '../tiktok-business/auth.js';
import { metaTokenFreshness } from '../lib/meta-auth.js';
import { resolveSocialConfigTarget } from '../social/profile-store.js';
import { readPackageRootText } from '../lib/package-root.js';
import { textResult } from '../lib/mcp-response.js';
import { describeToolsets } from '../lib/toolsets.js';
import { describeApproval } from '../lib/human-approval.js';
import path from 'node:path';
import os from 'node:os';
import { findInvalidJsonFiles } from '../lib/json-file.js';
import { catalog } from '#core/lang.js';

/** 소셜 서버의 연결 진단 — 앱 운영 서버의 mimi_seed_status 에서 소셜 줄을 떼어 왔다. */
const S = catalog(
  {
    header: (version: string) => `📣 Mimi Seed Social 연결 상태 — local-stdio (@yoonion/mimi-seed-mcp v${version}, 소셜 서버)`,
    metaMissing: (padded: string, fix: string) => `❌ ${padded} — 미설정 → ${fix}  (선택)`,
    metaExpired: (padded: string, fix: string) => `❌ ${padded} — 토큰 만료 → ${fix}`,
    metaExpiring: (padded: string, days: number | undefined, detail: string, fix: string) =>
      `⚠️  ${padded} — ${days}일 후 만료 (${detail}) → ${fix}`,
    metaUnknown: (padded: string, detail: string) => `⚠️  ${padded} — 설정됨, 만료일 미상 (${detail}) → 계정 조회 도구로 검증`,
    metaOk: (padded: string, detail: string, days: number | undefined) => `✅ ${padded} — 연결됨 (${detail}, ${days}일 남음)`,
    metaNoExpiry: (padded: string, detail: string) => `✅ ${padded} — 연결됨 (${detail}, 만료일 없음)`,
    metaInvalid: (padded: string, fix: string) => `❌ ${padded} — Meta가 토큰을 무효로 판정 (debug_token) → ${fix}`,
    tiktokMissing: '❌ TikTok Business    — 미설정 → mimi-seed auth tiktok  (선택)',
    tiktokRefreshExpired: (openId: string) => `❌ TikTok Business    — refresh token 만료 (${openId}) → mimi-seed auth tiktok`,
    tiktokAccessExpired: (openId: string) => `⚠️  TikTok Business    — 연결됨, 다음 호출에서 access token 자동 갱신 (${openId})`,
    tiktokOk: (openId: string) => `✅ TikTok Business    — Organic API 연결됨 (${openId})`,
    youtubeUpload: '✅ YouTube           — 업로드 권한 연결됨 (social_publish 의 youtube 대상)',
    youtubeProfiles: (list: string) => `✅ YouTube           — 업로드 권한 연결됨 (프로필 ${list})`,
    youtubeMissing:
      '❌ YouTube           — 업로드 권한 없음 → 메인 Mimi Seed 서버의 mimi_seed_auth_start(profile="youtube", domains=["youtube"])  (선택)',
    invalidHeader: '── ⚠️ 읽을 수 없는 설정 파일 ─────────────────────',
    invalidReason: (reason: string) => `   원인: ${reason}`,
    invalidFix: '   → 해당 연결을 다시 설정하면 파일을 새로 씁니다. 고치기 전 내용을 보존하려면 먼저 백업하세요.',
    footer: '앱 스토어 · 클라우드 · CI · 영상 제작 연결은 메인 Mimi Seed 서버의 mimi_seed_status 로 확인한다.',
  },
  {
    header: (version: string) => `📣 Mimi Seed Social connection status — local-stdio (@yoonion/mimi-seed-mcp v${version}, social server)`,
    metaMissing: (padded: string, fix: string) => `❌ ${padded} — not set up → ${fix}  (optional)`,
    metaExpired: (padded: string, fix: string) => `❌ ${padded} — token expired → ${fix}`,
    metaExpiring: (padded: string, days: number | undefined, detail: string, fix: string) =>
      `⚠️  ${padded} — expires in ${days} day(s) (${detail}) → ${fix}`,
    metaUnknown: (padded: string, detail: string) => `⚠️  ${padded} — set up, expiry unknown (${detail}) → verify with the account lookup tool`,
    metaOk: (padded: string, detail: string, days: number | undefined) => `✅ ${padded} — connected (${detail}, ${days} day(s) left)`,
    metaNoExpiry: (padded: string, detail: string) => `✅ ${padded} — connected (${detail}, no expiry date)`,
    metaInvalid: (padded: string, fix: string) => `❌ ${padded} — Meta reports the token as invalid (debug_token) → ${fix}`,
    tiktokMissing: '❌ TikTok Business    — not set up → mimi-seed auth tiktok  (optional)',
    tiktokRefreshExpired: (openId: string) => `❌ TikTok Business    — refresh token expired (${openId}) → mimi-seed auth tiktok`,
    tiktokAccessExpired: (openId: string) => `⚠️  TikTok Business    — connected; the access token refreshes automatically on the next call (${openId})`,
    tiktokOk: (openId: string) => `✅ TikTok Business    — Organic API connected (${openId})`,
    youtubeUpload: '✅ YouTube           — upload permission connected (social_publish youtube target)',
    youtubeProfiles: (list: string) => `✅ YouTube           — upload permission connected (profile ${list})`,
    youtubeMissing:
      '❌ YouTube           — no upload permission → mimi_seed_auth_start(profile="youtube", domains=["youtube"]) on the main Mimi Seed server  (optional)',
    invalidHeader: '── ⚠️ Unreadable config files ─────────────────────',
    invalidReason: (reason: string) => `   Cause: ${reason}`,
    invalidFix: '   → Setting up that connection again rewrites the file. To keep its current contents, back it up first.',
    footer: 'App store, cloud, CI, and video-production connections are checked with mimi_seed_status on the main Mimi Seed server.',
  },
);

const { version: PKG_VERSION } = JSON.parse(readPackageRootText('package.json')) as { version: string };

/** `refresh` is the tool that renews the token in place, when the platform has one; it beats a full reconnect. */
function renderMetaConnection(
  label: string,
  config: { expiresAt?: string | null } | null,
  detail: string,
  fix: string,
  refresh?: string,
): string {
  const padded = label.padEnd(18);
  const m = S();
  if (!config) return m.metaMissing(padded, fix);
  const freshness = metaTokenFreshness(config.expiresAt);
  if (freshness.state === 'expired') return m.metaExpired(padded, fix);
  if (freshness.state === 'expiring') return m.metaExpiring(padded, freshness.daysRemaining, detail, refresh ?? fix);
  if (freshness.state === 'unknown') return m.metaUnknown(padded, detail);
  if (freshness.state === 'no-expiry') return m.metaNoExpiry(padded, detail);
  return m.metaOk(padded, detail, freshness.daysRemaining);
}

export function registerSocialStatusTools(server: ToolRegistrar) {
  server.tool(
    'social_status',
    [
      '소셜 게시 초기 설정, 연결 확인 또는 인증 문제 진단에 사용합니다.',
      'Facebook / Instagram / Threads / TikTok Business / YouTube(통합 게시 대상) 연결 상태를 한 번에 스캔해',
      '✅ / ❌ 리포트와 미설정 서비스마다 실행할 명령을 반환합니다.',
    ].join(' '),
    {},
    async () => {
      const m = S();
      const lines: string[] = [
        m.header(PKG_VERSION),
        `🧰 Toolsets: ${describeToolsets(server.toolsets, server.manifest)}`,
        `🛡️ Approval: ${describeApproval(server.approvalStatus())}`,
        '',
      ];

      // Meta 소셜 — 프로필 결정이 throw 하면(깨진 .mimi-seed.json · 잘못된 socialProfiles) 리포트 전체를
      // 죽이지 않고 그 줄에 원인을 보인다. 게시 도구는 같은 경우에 실패한다(기본 계정으로 폴백하지 않는다).
      const socialLine = (label: string, render: () => string) => {
        try {
          lines.push(render());
        } catch (error) {
          lines.push(`❌ ${label.padEnd(17)} — ${error instanceof Error ? error.message : String(error)}`);
        }
      };
      // Facebook: ask Meta when the user's app is saved — a Page token with no expiry date can still be revoked.
      let fbVerdict: Awaited<ReturnType<typeof inspectFacebookToken>> = null;
      try {
        const fb = loadFacebookConfig();
        // Short and single-shot: a slow Graph must not hold up the whole status report.
        if (fb) fbVerdict = await inspectFacebookToken(fb.pageAccessToken, undefined, { timeoutMs: 10_000, maxAttempts: 1 });
      } catch {
        // A failed live check leaves the saved expiry as the answer; a broken profile is reported by socialLine below.
      }
      socialLine('Facebook', () => {
        const config = loadFacebookConfig();
        if (config && fbVerdict && !fbVerdict.isValid) return m.metaInvalid('Facebook'.padEnd(18), 'mimi-seed auth facebook');
        const live = config && fbVerdict ? { ...config, expiresAt: fbVerdict.expiresAt } : config;
        return renderMetaConnection('Facebook', live, `pageId: ${config?.pageId ?? ''}`, 'mimi-seed auth facebook');
      });
      socialLine('Instagram', () => {
        const igTarget = resolveSocialConfigTarget('instagram');
        const ig = loadInstagramConfig();
        return renderMetaConnection(
          'Instagram',
          ig,
          `${igTarget.profile ? `profile: ${igTarget.profile}, ` : ''}userId: ${ig?.userId ?? ''}`,
          `mimi-seed auth instagram${igTarget.profile ? ` --profile ${igTarget.profile}` : ''}`,
          ig?.accessToken.startsWith('IGAA')
            ? `instagram_refresh_token${igTarget.profile ? `(profile="${igTarget.profile}")` : ''}`
            : undefined,
        );
      });
      socialLine('Threads', () => {
        const threadsTarget = resolveSocialConfigTarget('threads');
        const threads = loadThreadsConfig();
        return renderMetaConnection(
          'Threads',
          threads,
          `${threadsTarget.profile ? `profile: ${threadsTarget.profile}, ` : ''}userId: ${threads?.userId ?? ''}`,
          `mimi-seed auth threads${threadsTarget.profile ? ` --profile ${threadsTarget.profile}` : ''}`,
          `threads_refresh_token${threadsTarget.profile ? `(profile="${threadsTarget.profile}")` : ''}`,
        );
      });

      // TikTok Business — 네트워크 없이 refresh token 만료 상태까지 판정.
      const tiktok = loadTikTokBusinessConfig();
      const tiktokFreshness = tiktokTokenFreshness(tiktok);
      if (!tiktok) lines.push(m.tiktokMissing);
      else if (tiktokFreshness.state === 'refresh_expired') lines.push(m.tiktokRefreshExpired(tiktok.openId));
      else if (tiktokFreshness.state === 'access_expired') lines.push(m.tiktokAccessExpired(tiktok.openId));
      else lines.push(m.tiktokOk(tiktok.openId));

      // YouTube — social_publish 의 youtube 대상은 Google 로그인을 쓴다. 로그인 자체는 메인 서버가 한다.
      try {
        const selected = resolveAccount('youtube');
        const oauth = selected ? await ensureFreshAccessToken(undefined, selected.profile) : await ensureFreshAccessToken();
        const oauthOk = oauth.status === 'fresh' || oauth.status === 'refreshed';
        const profiles = selected ? [] : youtubeUploadProfiles();
        if (selected && oauthOk) assertIdentity('youtube', selected, oauth.tokens);
        if (selected) {
          lines.push(oauthOk && summarizeGrantedDomains(oauth.tokens.scope).granted.includes('youtube')
            ? m.youtubeProfiles(selected.profile + ' / ' + selected.channelId) : m.youtubeMissing);
        } else if (oauthOk && summarizeGrantedDomains(getStoredTokens()?.scope).granted.includes('youtube')) {
          lines.push(m.youtubeUpload);
        } else if (profiles.length > 0) {
          lines.push(m.youtubeProfiles(profiles.map((p) => (p.channelTitle ? `${p.profile}: ${p.channelTitle}` : p.profile)).join(', ')));
        } else {
          lines.push(m.youtubeMissing);
        }
      } catch (error) {
        lines.push('❌ YouTube           — ' + (error instanceof Error ? error.message : String(error)));
      }

      // 로더는 "없음"과 "깨짐"을 둘 다 null 로 돌려주므로 위 줄들은 ❌ 미설정으로만 보인다 — 깨진 파일은 따로 밝힌다.
      const invalidFiles = findInvalidJsonFiles(path.join(os.homedir(), '.mimi-seed'));
      if (invalidFiles.length > 0) {
        lines.push('', m.invalidHeader);
        for (const { file, reason } of invalidFiles) lines.push(`❌ ${file}`, m.invalidReason(reason));
        lines.push(m.invalidFix);
      }

      lines.push('', m.footer);
      return textResult(lines.join('\n'));
    },
  );
}
