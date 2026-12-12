import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 여러 모듈이 import 시점에 os.homedir() 로 ~/.mimi-seed 경로를 고정한다 — 테스트마다 새 홈 + resetModules.
const h = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (original) => {
  const actual = await original<typeof import('node:os') & { default: typeof import('node:os') }>();
  return { ...actual, default: { ...actual.default, homedir: () => h.home } };
});

let dir: string;
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('MIMI_SEED_LANG', 'ko');
  h.home = mkdtempSync(path.join(os.tmpdir(), 'mimi-cred-files-'));
  dir = path.join(h.home, '.mimi-seed');
  mkdirSync(dir, { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(h.home, { recursive: true, force: true });
});

const write = (name: string, text: string) => {
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};

describe('readJsonFile — 없음 / 정상 / 깨짐을 구분한다', () => {
  it('파일이나 상위 폴더가 없으면 missing', async () => {
    const { readJsonFile } = await import('../lib/json-file.js');
    expect(readJsonFile(path.join(dir, 'nope.json'))).toEqual({ state: 'missing' });
    expect(readJsonFile(path.join(dir, 'no-dir', 'nope.json'))).toEqual({ state: 'missing' });
  });

  it('정상 JSON 은 값과 함께 ok', async () => {
    const { readJsonFile } = await import('../lib/json-file.js');
    expect(readJsonFile(write('ok.json', '{"a":1}'))).toEqual({ state: 'ok', value: { a: 1 } });
  });

  it('빈 파일 · 잘린 JSON · 폴더는 invalid 이고 이유를 단다', async () => {
    const { readJsonFile } = await import('../lib/json-file.js');
    const empty = readJsonFile(write('empty.json', '  \n'));
    expect(empty).toMatchObject({ state: 'invalid', reason: expect.stringContaining('빈 파일') });
    const torn = readJsonFile(write('torn.json', '{"token": "abc'));
    expect(torn).toMatchObject({ state: 'invalid', reason: expect.stringContaining('JSON') });
    mkdirSync(path.join(dir, 'is-dir.json'));
    // 읽을 수 없는 파일(EISDIR)은 "없음"이 아니다 — 권한 문제(EACCES)와 같은 분기.
    expect(readJsonFile(path.join(dir, 'is-dir.json'))).toMatchObject({ state: 'invalid', reason: expect.stringMatching(/EISDIR/) });
  });

  // V8 의 JSON.parse 메시지는 입력 일부를 인용한다 — 그대로 내보내면 자격증명 조각이 MCP 출력으로 샌다.
  // 픽스처는 비밀처럼 생기지 않은 표시 문자열만 쓴다 (plugin-scanner 의 HARDCODED_SECRET 규칙은 테스트도 본다).
  // 세 형태 모두 V8 이 원문을 인용하거나 위치만 주는 경우다: 따옴표 없는 값 / 값 뒤 쓰레기 / 문자열 속 제어 문자.
  it.each([
    '{"field": LEAKMARKER_abc}',
    '{"field": "LEAKMARKER_abc" x}',
    '{"field": "LEAKMARKER\nabc',
    'LEAKMARKER_abc',
  ])('원인에 파일 내용을 싣지 않는다: %s', async (text) => {
    const { readJsonFile } = await import('../lib/json-file.js');
    for (const lang of ['ko', 'en']) {
      vi.stubEnv('MIMI_SEED_LANG', lang);
      const r = readJsonFile(write('leak.json', text));
      expect(r.state).toBe('invalid');
      expect(JSON.stringify(r)).not.toMatch(/LEAKMARKER|field/);
    }
  });

  it('위치는 알려준다', async () => {
    const { readJsonFile } = await import('../lib/json-file.js');
    expect(readJsonFile(write('torn.json', '{"a": 1 x}'))).toMatchObject({ reason: expect.stringMatching(/1행 \d+열/) });
  });

  it('이유 문구는 언어 설정을 따른다', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    const { readJsonFile } = await import('../lib/json-file.js');
    const r = readJsonFile(write('torn.json', '{'));
    expect(r.state).toBe('invalid');
    expect(r.state === 'invalid' && r.reason).not.toMatch(/[가-힣]/);
  });
});

describe('findInvalidJsonFiles — 진단용 스캔', () => {
  it('최상위와 한 단계 하위 폴더의 깨진 *.json 만, 정렬해서 돌려준다', async () => {
    const { findInvalidJsonFiles } = await import('../lib/json-file.js');
    write('ok.json', '{}');
    const bad = write('z-bad.json', '{');
    const nested = write('google-profiles/work.json', '');
    write('.jobs/receipt.json', '{'); // 점 폴더는 내부 작업 폴더 — 건너뛴다
    write('a/b/deep.json', '{'); // 두 단계 아래는 보지 않는다
    write('notes.txt', '{');
    expect(findInvalidJsonFiles(dir).map((f) => f.file)).toEqual([nested, bad]);
  });

  // *.json 이름의 FIFO 를 readFileSync 하면 영원히 막힌다 — stdio 서버 전체가 멈춘다.
  it.skipIf(process.platform === 'win32')('일반 파일이 아닌 것(FIFO)과 끊긴 링크는 읽지 않는다', async () => {
    const { findInvalidJsonFiles } = await import('../lib/json-file.js');
    execFileSync('mkfifo', [path.join(dir, 'pipe.json')]);
    symlinkSync(path.join(dir, 'gone.json'), path.join(dir, 'dangling.json'));
    const bad = write('bad.json', '{');
    expect(findInvalidJsonFiles(dir).map((f) => f.file)).toEqual([bad]);
  });

  it('폴더가 없으면 빈 목록', async () => {
    const { findInvalidJsonFiles } = await import('../lib/json-file.js');
    expect(findInvalidJsonFiles(path.join(h.home, 'nowhere'))).toEqual([]);
  });
});

describe('Google 토큰 — 깨진 tokens.json 은 "토큰 없음"과 다르게 안내한다', () => {
  it('파일이 없으면 기존 안내 그대로', async () => {
    const { ensureFreshAccessToken } = await import('../auth/google-auth.js');
    const r = await ensureFreshAccessToken();
    expect(r).toMatchObject({ status: 'unauthenticated', error: { code: 'UNAUTHENTICATED', message: '저장된 인증 토큰이 없습니다.' } });
  });

  it('파일이 깨졌으면 같은 코드(복구는 재로그인)로, 경로와 원인을 밝힌다', async () => {
    const file = write('tokens.json', '{"access_token":');
    const { ensureFreshAccessToken } = await import('../auth/google-auth.js');
    const r = await ensureFreshAccessToken();
    expect(r.status).toBe('unauthenticated');
    if (r.status !== 'unauthenticated') return;
    expect(r.error.code).toBe('UNAUTHENTICATED');
    expect(r.error.needsReauth).toBe(true);
    expect(r.error.message).toContain(file);
    expect(r.error.message).toContain('JSON');
  });

  it('프로필 토큰도 같은 규칙', async () => {
    const file = write('google-profiles/work.json', '');
    const { ensureFreshAccessToken } = await import('../auth/google-auth.js');
    const r = await ensureFreshAccessToken(undefined, 'work');
    expect(r.status === 'unauthenticated' && r.error.message).toContain(file);
  });
});

describe('"설정이 없습니다" 경로 — 깨진 파일이면 그 사실을 대신 알린다', () => {
  it('CI: 없으면 기존 안내, 깨졌으면 경로·원인', async () => {
    const { requireCiConfig } = await import('../ci/config.js');
    expect(() => requireCiConfig()).toThrow(/CI 설정이 없습니다/);
    const file = write('ci.json', '{"provider":"github",');
    expect(() => requireCiConfig()).toThrow(file);
    expect(() => requireCiConfig()).toThrow(/ci_save_config/);
  });

  it('Jenkins · Google Ads · TikTok · App Store 도 같은 규칙', async () => {
    const jenkins = write('jenkins.json', '{');
    const gads = write('google-ads.json', '');
    const tiktok = write('tiktok-business.json', '[');
    const asc = write('appstore.json', '{"keyId":');
    const { requireJenkinsConfig } = await import('../jenkins/config.js');
    const { requireConfig } = await import('../googleads/config.js');
    const { requireTikTokBusinessConfig } = await import('../tiktok-business/config.js');
    const { requireAppStoreCreds } = await import('../helpers.js');
    expect(() => requireJenkinsConfig()).toThrow(jenkins);
    expect(() => requireConfig()).toThrow(gads);
    expect(() => requireTikTokBusinessConfig()).toThrow(tiktok);
    expect(() => requireAppStoreCreds()).toThrow(asc);
  });

  // ASC 도구 대부분은 requireAppStoreCreds 가 아니라 헤더 함수를 거친다 — 그 경로도 같은 안내여야 한다.
  it('App Store 헤더 함수 · 자격증명 검증도 깨진 파일을 밝힌다', async () => {
    const auth = await import('../appstore/auth.js');
    const { verifyAppStoreCredentials } = await import('../appstore/client.js');
    expect(await auth.getAuthHeaders()).toBeNull(); // 없으면 기존 계약 그대로 null
    expect((await verifyAppStoreCredentials()).message).toMatch(/없습니다/);
    const asc = write('appstore.json', '{"keyId":');
    await expect(auth.getAuthHeaders()).rejects.toThrow(asc);
    await expect(auth.getReportsAuthHeaders()).rejects.toThrow(asc);
    const verify = await verifyAppStoreCredentials();
    expect(verify).toMatchObject({ ok: false, stage: 'creds' });
    expect(verify.message).toContain(asc);
  });

  it('바깥 문구도 언어 설정을 따른다', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    write('ci.json', '{');
    const { requireCiConfig } = await import('../ci/config.js');
    expect(() => requireCiConfig()).toThrow(/damaged/);
    try { requireCiConfig(); } catch (e) { expect((e as Error).message).not.toMatch(/[가-힣]/); }
  });

  it('JSON 은 정상인데 필드가 모자라면 기존 "설정 없음" 안내 (파싱 문제가 아니다)', async () => {
    write('google-ads.json', '{"developerToken":""}');
    const { requireConfig } = await import('../googleads/config.js');
    expect(() => requireConfig()).toThrow(/Google Ads 설정이 없어/);
  });
});

describe('도구 호출 — 깨진 파일을 밝히는 진단·상태 도구', () => {
  async function call(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { buildServer } = await import('../server.js');
    const { buildSocialServer } = await import('../social-server.js');
    const build = name === 'social_status' ? buildSocialServer : buildServer;
    const server = build('0.0.0-test', { env: {} });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'credential-files-test', version: '0' });
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      const result = await client.callTool({ name, arguments: args });
      return (result.content as Array<{ text: string }>).map((c) => c.text).join('\n');
    } finally {
      await client.close();
      await server.close();
    }
  }

  it('jenkins_status 도 깨진 파일을 "설정 없음" 앞에 밝힌다', async () => {
    const file = write('jenkins.json', '');
    const text = await call('jenkins_status');
    expect(text).toContain(file);
    expect(text).toContain('Jenkins 설정이 없습니다'); // 복구 절차 안내는 그대로
  });

  it('Drive 도 깨진 tokens.json 을 밝힌다 (서비스 계정이 없을 때 OAuth 경로)', async () => {
    const file = write('tokens.json', '{');
    expect(await call('drive_list_files')).toContain(file);
  });

  // 깨진 .mimi-seed.json — 상태 리포트는 죽지 않고, 요구사항을 점검하지 못했다고 밝히며, 소셜 줄은 원인을 보인다.
  it('깨진 프로젝트 매니페스트를 "없음"으로 넘기지 않는다', async () => {
    const project = path.join(h.home, 'project');
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, '.mimi-seed.json'), '{"services": {"jenkins": {}');
    const cwd = process.cwd();
    process.chdir(project);
    try {
      const text = await call('mimi_seed_status');
      expect(text).toContain('프로젝트 매니페스트를 읽을 수 없어 요구사항을 점검하지 못했습니다');
      expect(text).toContain('JSON 형식 오류');
      // 소셜 연결은 소셜 서버의 social_status 가 본다 — 같은 깨진 매니페스트에서 그 줄에 원인을 보인다.
      const social = await call('social_status');
      expect(social).toMatch(/❌ Instagram\s+— .*기본 계정으로 대신 게시하지 않습니다/);
      expect(social).toContain('TikTok Business'); // 소셜 다음 줄들도 계속 출력됐다 (리포트가 중간에 죽지 않음)
    } finally {
      process.chdir(cwd);
    }
  });

  it('프로젝트별 Play 키가 깨지면 기본 키로 연결됨을 표시하지 않는다', async () => {
    const project = path.join(h.home, 'project');
    mkdirSync(project);
    const packageName = 'com.example.app';
    writeFileSync(path.join(project, '.mimi-seed.json'), JSON.stringify({
      services: { playstore: { packageName }, onestore: { required: false, note: 'optional-store' } },
    }));
    write('play-service-account.json', JSON.stringify({ client_email: 'default@example.com' }));
    const cwd = process.cwd();
    process.chdir(project);
    try {
      const fallback = await call('mimi_seed_status');
      expect(fallback).toMatch(/✅ playstore\s+— 연결됨 \(com\.example\.app\)/);
      expect(fallback).toMatch(/ℹ️ {2}onestore\s+— \(선택\) — optional-store/);

      write('play-service-accounts/com.example.app.json', '{');
      const broken = await call('mimi_seed_status');
      expect(broken).toMatch(/❌ playstore\s+— 미설정 \(com\.example\.app\)/);
      expect(broken).toContain('setup_playstore_connection(packageName="com.example.app")');
    } finally {
      process.chdir(cwd);
    }
  });

  // 파일이 있다는 이유로 ✅ 로 보이면 안 된다 — 그 키로 부르는 순간 실패한다.
  it('깨진 Play SA 키는 ⚠️ 로, 깨진 BigQuery SA 키는 원인과 함께 ❌ 로 보인다', async () => {
    write('play-service-accounts/com.example.app.json', '{"type":"service_account",');
    write('bigquery-service-account.json', '{"type":"service_account"}');
    const text = await call('mimi_seed_status');
    expect(text).toMatch(/⚠️ {2}Play Store SA {5}— 1개 중 1개를 읽을 수 없음 \(com\.example\.app\)/);
    expect(text).not.toMatch(/✅ Play Store SA/);
    expect(text).toMatch(/❌ BigQuery {10}— BigQuery 서비스 계정 키 파일을 쓸 수 없습니다/);
    expect(JSON.parse(await call('bigquery_auth_status'))).toMatchObject({
      authenticated: false,
      problem: expect.stringContaining('bigquery-service-account.json'),
    });
  });

  // 권장 설정(이름 있는 'youtube' 프로필)으로 연결했는데 기본 로그인만 보고 "미연결"이라 하면 안 된다.
  it('YouTube 는 기본 로그인에 없어도 업로드 권한이 있는 프로필을 연결됨으로 보인다', async () => {
    const disconnected = await call('mimi_seed_status');
    expect(disconnected).toContain('YouTube — 신규 OAuth 연결 미지원');
    expect(disconnected).not.toContain('mimi_seed_auth_start(profile="youtube"');
    write('google-profiles/youtube.json', JSON.stringify({
      credentials: { clientId: 'example-client', clientSecret: 'example-value' },
      tokens: { access_token: 'a', refresh_token: 'r', token_type: 'Bearer', expiry_date: 0,
        scope: 'https://www.googleapis.com/auth/youtube.force-ssl', youtubeChannel: { id: 'UC' + 'a'.repeat(22), title: 'Example A' } },
    }));
    const text = await call('mimi_seed_status');
    expect(text).toContain('✅ YouTube           — 업로드 권한 연결됨 (프로필 youtube: Example A)');
  });

  it('깨진 파일이 없으면 섹션도 없다', async () => {
    write('ci.json', JSON.stringify({ provider: 'github', token: 'x', owner: 'o', repo: 'r' }));
    expect(await call('mimi_seed_status')).not.toContain('읽을 수 없는 설정 파일');
  });

  it('깨진 파일은 경로와 원인을 나열한다', async () => {
    const file = write('jenkins.json', '{"url":');
    const text = await call('mimi_seed_status');
    expect(text).toContain('읽을 수 없는 설정 파일');
    expect(text).toContain(file);
    // 위쪽 상태 줄은 여전히 미설정 — 로더의 null 계약은 바뀌지 않았다.
    expect(text).toMatch(/❌ Jenkins\s+— 미설정/);
  });

  it('영어 모드: mimi_seed_status 출력에 한글이 없다 (깨진 파일 섹션 포함)', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    const file = write('jenkins.json', '{"url":');
    const text = await call('mimi_seed_status');
    expect(text).toContain('Mimi Seed connection status');
    expect(text).toContain('Unreadable config files');
    expect(text).toContain(file);
    expect(text).toMatch(/❌ Jenkins\s+— not set up/);
    expect(text).not.toMatch(/[가-힣]/);
  });

  it('social_status 도 깨진 소셜 설정 파일을 경로와 원인으로 밝힌다 (미설정으로만 보이지 않게)', async () => {
    const file = write('threads.json', '{"accessToken":');
    const text = await call('social_status');
    expect(text).toContain('읽을 수 없는 설정 파일');
    expect(text).toContain(file);
    expect(text).toMatch(/❌ Threads\s+— 미설정/);
  });

  it('영어 모드: social_status 출력에 한글이 없다 (깨진 파일 섹션 포함)', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    const file = write('threads.json', '{"accessToken":');
    const text = await call('social_status');
    expect(text).toContain('Mimi Seed Social connection status');
    expect(text).toContain('Unreadable config files');
    expect(text).toContain(file);
    expect(text).not.toMatch(/[가-힣]/);
  });

  it('영어 모드: mimi_seed_auth_status 미인증 안내에 한글이 없다', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    const text = await call('mimi_seed_auth_status');
    expect(text).toContain('Run in a terminal');
    expect(text).not.toMatch(/[가-힣]/);
  });

  it('로그인 도구가 선택한 도메인과 프로필을 전달하고 콜백을 기다리지 않고 링크를 반환한다', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    const constants = await import('../auth/constants.js');
    const google = await import('../auth/google-auth.js');
    const client = { clientId: 'example-client', clientSecret: 'example-value' };
    const url = 'https://example.com/oauth';
    const lookup = vi.spyOn(constants, 'getMcpOAuthClient').mockResolvedValue(client);
    const start = vi.spyOn(google, 'startAuth').mockReturnValue({ url, wait: new Promise<never>(() => {}) });
    try {
      const text = await call('mimi_seed_auth_start', { domains: ['ga4'], profile: 'work' });
      expect(start).toHaveBeenCalledWith(client.clientId, client.clientSecret, { domains: ['ga4'], profile: 'work' });
      expect(text).toContain(url);
      expect(text).toContain('Requested domains: ga4');
      expect(text).toContain('Login profile: work');
      expect(text).not.toContain(client.clientSecret);
    } finally {
      start.mockRestore();
      lookup.mockRestore();
    }
  });

  it('이름 있는 Google 프로필은 실패해도 JSON 상태를 반환하고 파일 내용은 노출하지 않는다', async () => {
    write('google-profiles/work.json', '{"field": LEAKMARKER}');
    const text = await call('mimi_seed_auth_status', { profile: 'work' });
    expect(JSON.parse(text)).toMatchObject({
      profile: 'work', status: 'unauthenticated', loginAttempt: null,
      error: { code: 'UNAUTHENTICATED' }, profiles: [{ profile: 'work', connected: false }],
    });
    expect(text).not.toContain('LEAKMARKER');
  });
});
