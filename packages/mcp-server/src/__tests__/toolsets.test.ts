import { describe, expect, it } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { manifestForServer, readToolManifest } from '../lib/package-root.js';
import { describeToolsets, resolveToolsets } from '../lib/toolsets.js';
import { buildServer } from '../server.js';
import { buildSocialServer } from '../social-server.js';

/**
 * MIMI_SEED_TOOLSETS 필터 — 기본값(미설정)이 "전부"인 것이 가장 중요한 계약이다.
 * 여기가 깨지면 설정을 안 건드린 기존 사용자의 도구가 사라진다.
 * 필터는 서버마다 자기 manifest 뷰 위에서 돈다 — 여기서는 앱 운영(main) 서버의 뷰를 쓴다.
 */
const manifest = manifestForServer(readToolManifest(), 'main');
const allDomains = Object.keys(manifest.domains);

describe('resolveToolsets', () => {
  it('미설정이면 전체 도메인 (기존 동작과 동일)', () => {
    const sel = resolveToolsets({}, manifest);
    expect(sel.all).toBe(true);
    expect([...sel.enabled].sort()).toEqual([...allDomains].sort());
    expect(sel.warnings).toEqual([]);
  });

  it('도메인 키 + 그룹 키를 펼치고, alwaysOn(auth·checks)은 항상 켠다', () => {
    const sel = resolveToolsets({ MIMI_SEED_TOOLSETS: 'store, ci' }, manifest);
    const expected = new Set([...manifest.toolsets!.store, 'ci', ...manifest.alwaysOn!]);
    expect(new Set(sel.enabled)).toEqual(expected);
    expect(sel.all).toBe(false);
  });

  it('EXCLUDE 는 include 결과에서 빼지만 alwaysOn 은 못 뺀다', () => {
    const sel = resolveToolsets({ MIMI_SEED_TOOLSETS_EXCLUDE: 'media,auth' }, manifest);
    for (const d of manifest.toolsets!.media) expect(sel.enabled.has(d)).toBe(false);
    expect(sel.enabled.has('auth')).toBe(true);
    expect(sel.enabled.has('playstore')).toBe(true);
  });

  it('모르는 키는 경고 후 무시한다', () => {
    const sel = resolveToolsets({ MIMI_SEED_TOOLSETS: 'playstore,nope' }, manifest);
    expect(sel.enabled.has('playstore')).toBe(true);
    expect(sel.warnings.join('\n')).toMatch(/"nope"/);
  });

  it('include 가 전부 오타면 거의 빈 서버 대신 전체를 켠다', () => {
    const sel = resolveToolsets({ MIMI_SEED_TOOLSETS: 'plystore' }, manifest);
    expect(sel.all).toBe(true);
    expect(sel.warnings.length).toBe(2);
  });

  it('all 키워드', () => {
    expect(resolveToolsets({ MIMI_SEED_TOOLSETS: 'all' }, manifest).all).toBe(true);
  });

  it.each(['', 'ga4_run_report,unknown_tool', 'youtube_upload_video'])(
    '정확한 도구 목록이 비었거나 선택한 도메인에 없으면 실패한다 (%s)',
    (toolNames) => {
      expect(() => resolveToolsets({ MIMI_SEED_TOOLSETS: 'ga4', MIMI_SEED_TOOLS: toolNames }, manifest))
        .toThrow(/MIMI_SEED_TOOLS/);
    },
  );

  it('describeToolsets — mimi_seed_status 한 줄', () => {
    expect(describeToolsets(resolveToolsets({}, manifest), manifest)).toMatch(/^all \(/);
    const line = describeToolsets(resolveToolsets({ MIMI_SEED_TOOLSETS: 'gsc' }, manifest), manifest);
    expect(line).toContain('gsc');
    expect(line).toContain('MIMI_SEED_TOOLSETS');
  });
});

describe('buildServer 가 toolset 을 존중한다', () => {
  async function listNames(env: NodeJS.ProcessEnv, build: typeof buildServer = buildServer) {
    const server = build('0.0.0-test', { env });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'toolsets-test', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      return (await client.listTools()).tools.map((t) => t.name);
    } finally {
      await client.close();
      await server.close();
    }
  }

  it('선택한 도메인 + alwaysOn 의 도구만 노출한다', async () => {
    const names = await listNames({ MIMI_SEED_TOOLSETS: 'gsc' });
    const expected = ['gsc', ...manifest.alwaysOn!].flatMap((d) => manifest.domains[d].tools);
    expect(names.sort()).toEqual(expected.sort());
  });

  // 도구가 등록 파일(도메인)과 다른 toolset 에도 속하는 경우 — video.ts 의 YouTube 업로드/상태/공개 전환,
  // android.ts 의 Jenkins SA 업로드. 도메인만 보면 이 조합에서 빠진다.
  it.each([
    ['youtube', ['youtube_upload_video', 'youtube_get_video_status', 'youtube_update_video_privacy', 'youtube_list_videos']],
    ['jenkins', ['jenkins_upload_playstore_sa', 'jenkins_create_job']],
  ])('MIMI_SEED_TOOLSETS=%s 는 다른 도메인 소속 도구도 포함한다', async (key, expected) => {
    const names = await listNames({ MIMI_SEED_TOOLSETS: key });
    for (const tool of expected) expect(names, tool).toContain(tool);
    expect(names).not.toContain('video_render');
  });

  it('EXCLUDE=youtube 는 video 도메인의 YouTube 업로드도 뺀다', async () => {
    const names = await listNames({ MIMI_SEED_TOOLSETS_EXCLUDE: 'youtube' });
    expect(names).not.toContain('youtube_upload_video');
    expect(names).toContain('video_render');
  });
  it('기본값은 manifest 전체', async () => {
    expect((await listNames({})).length).toBe(manifest.total);
  });

  it('소셜 서버도 기본값은 자기 뷰 전체이고, 소셜 도메인 키로 좁힌다', async () => {
    const social = manifestForServer(readToolManifest(), 'social');
    expect((await listNames({}, buildSocialServer)).length).toBe(social.total);
    const names = await listNames({ MIMI_SEED_TOOLSETS: 'threads' }, buildSocialServer);
    expect(names.sort()).toEqual([...social.domains.threads.tools, ...social.domains.social.tools].sort());
  });

  it('앱 운영 서버는 소셜 도구를 등록하지 않는다 — 소셜 도메인 키는 모르는 키다', async () => {
    const names = await listNames({});
    for (const tool of ['social_publish', 'threads_post', 'facebook_post_photo', 'tiktok_business_publish_video', 'social_status']) {
      expect(names).not.toContain(tool);
    }
    expect(resolveToolsets({ MIMI_SEED_TOOLSETS: 'threads' }, manifest).warnings.join('\n')).toContain('"threads"');
  });
});
