import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { z } from 'zod';
import { requireInstagramConfig } from '../instagram/config.js';
import { connectInstagram, refreshInstagramToken } from '../instagram/setup.js';
import * as api from '../instagram/api.js';
import { metaExpiryMessage } from '../lib/meta-auth.js';
import { SOCIAL_PROFILE_ID_PATTERN } from '#core/project-manifest.js';
import { textResult } from '../lib/mcp-response.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    type: (t: string) => `   타입: ${t}`,
    followers: (n: string) => `   팔로워: ${n}`,
    posts: (n: number) => `   게시물: ${n}`,
    posted: `✅ 게시 완료`,
    carousel: (n: number) => `✅ 캐러셀 ${n}장 게시 완료`,
  },
  {
    type: (t: string) => `   Type: ${t}`,
    followers: (n: string) => `   Followers: ${n}`,
    posts: (n: number) => `   Posts: ${n}`,
    posted: `✅ Posted`,
    carousel: (n: number) => `✅ Posted a ${n}-image carousel`,
  },
);

export function registerInstagramTools(server: ToolRegistrar) {
  const profileSchema = z.string().regex(SOCIAL_PROFILE_ID_PATTERN).optional().describe(
    '저장/사용할 소셜 프로필 ID. 생략 시 .mimi-seed.json의 socialProfiles.instagram, 없으면 기존 기본 설정',
  );

  server.tool(
    'instagram_save_config',
    [
      'Instagram 토큰을 ~/.mimi-seed/instagram.json (mode 0600)에 저장합니다.',
      'accessToken은 두 형식 모두 자동 감지:',
      '  IGAA... = Instagram API with Instagram Login (Meta 신규, FB Page 불필요)',
      '  EAA...  = Instagram Graph API via Facebook Login (FB Page+IG Business 연결 필요)',
      'userId 미입력 시 토큰으로 자동 조회 (/me 또는 /me/accounts).',
      'profile 지정 시 ~/.mimi-seed/social-profiles/<profile>.json에 저장합니다.',
      '저장 직후 토큰 유효성도 자동 검증.',
    ].join(' '),
    {
      accessToken: z.string().describe('Long-lived access token (60일)'),
      userId: z.string().optional().describe('Instagram Business Account ID (생략 시 자동 조회)'),
      assumeIssuedNow: z.boolean().default(true).describe('expiresAt = 지금 + 60일 자동 계산'),
      profile: profileSchema,
    },
    async ({ accessToken, userId, assumeIssuedNow, profile }) => {
      // 구현은 instagram/setup.ts 에 있다 — mimi-seed-social-auth CLI 와 공유한다.
      const result = await connectInstagram(accessToken, userId, assumeIssuedNow, { profile });
      return textResult(result.text);
    },
  );

  server.tool(
    'instagram_refresh_token',
    [
      '저장된 Instagram 로그인 토큰(IGAA…)을 만료 전에 공식 refresh_access_token endpoint로 갱신합니다.',
      '성공하면 새 토큰과 실제 expires_in을 저장하고 계정을 다시 검증합니다.',
      'Meta는 발급 후 24시간이 지난, 아직 만료되지 않은 토큰만 갱신합니다.',
      'Facebook 로그인 경로 토큰(EAA…)이나 이미 만료된 토큰은 mimi-seed auth instagram으로 재연결하세요.',
    ].join(' '),
    { profile: profileSchema },
    async ({ profile }) => {
      const cfg = requireInstagramConfig({ profile });
      const result = await refreshInstagramToken(cfg, { profile });
      return { ...textResult(result.text), isError: !result.ok };
    },
  );

  server.tool(
    'instagram_get_account',
    'Instagram 계정 정보 조회 + 저장된 토큰 유효성 검증.',
    { profile: profileSchema },
    async ({ profile }) => {
      const cfg = requireInstagramConfig({ profile });
      const account = await api.getAccount(cfg);

      return textResult([
        `@${account.username}${account.name ? ` (${account.name})` : ''}`,
        `   ID: ${account.id}`,
        account.account_type ? M().type(account.account_type) : '',
        account.followers_count !== undefined ? M().followers(account.followers_count.toLocaleString()) : '',
        account.media_count !== undefined ? M().posts(account.media_count) : '',
        `   ${metaExpiryMessage(cfg.expiresAt, 'mimi-seed auth instagram')}`,
      ].filter(Boolean));
    },
  );

  server.tool(
    'instagram_post_image',
    [
      '단일 이미지를 Instagram에 게시합니다.',
      'imageUrl은 public URL이어야 합니다 (Graph API 제약). 로컬 파일은 미리 S3/R2/Cloudinary 등에 업로드 필요.',
      '캡션에는 해시태그(#)와 멘션(@) 포함 가능. 줄바꿈 \\n 사용.',
      '2-step API: container 생성 → media_publish.',
    ].join(' '),
    {
      imageUrl: z.string().url().describe('이미지의 public URL (HTTPS 권장)'),
      caption: z.string().describe('캡션 — 해시태그/멘션/줄바꿈 포함 가능'),
      profile: profileSchema,
    },
    async ({ imageUrl, caption, profile }) => {
      const cfg = requireInstagramConfig({ profile });
      const result = await api.postImage(cfg, imageUrl, caption);
      return textResult([
        M().posted,
        `   media_id: ${result.id}`,
        result.permalink ? `   URL: ${result.permalink}` : '',
      ].filter(Boolean));
    },
  );

  server.tool(
    'instagram_post_carousel',
    [
      '여러 이미지를 캐러셀(swipe)로 게시합니다. 2~10장.',
      '모든 이미지는 public URL이어야 함.',
      '3-step API: 각 이미지 children container → carousel container → publish.',
      '일부 이미지에서 실패하면 전체 실패 (이미 만든 children container는 자동 삭제 안 됨 — Instagram이 알아서 처리).',
    ].join(' '),
    {
      imageUrls: z.array(z.string().url()).min(2).max(10).describe('이미지 URL 배열 (2~10장)'),
      caption: z.string().describe('캡션'),
      profile: profileSchema,
    },
    async ({ imageUrls, caption, profile }) => {
      const cfg = requireInstagramConfig({ profile });
      const result = await api.postCarousel(cfg, imageUrls, caption);
      return textResult([
        M().carousel(imageUrls.length),
        `   media_id: ${result.id}`,
        result.permalink ? `   URL: ${result.permalink}` : '',
      ].filter(Boolean));
    },
  );
}
