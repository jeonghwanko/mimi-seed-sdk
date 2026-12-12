import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  CREDENTIALS,
  credById,
  credentialFileProblemMessage,
  credentialProblemText,
  detectAll,
  isSatisfied,
  missingRequired,
  planSetup,
  tryCredById,
  type CredId,
} from '../credentials.js';
import { MCP_BINS } from '../mcp-bin.js';
import { randomBytes } from 'node:crypto';
import { sealCredential } from '#core/credential-envelope.js';
import { setDataKeySourceForTests } from '#core/credential-keystore.js';

// 픽스처 홈 — detect 는 순수 fs 검사라 임시 디렉토리로 완전히 통제된다.
let home: string;

function writeCred(name: string, content: unknown): void {
  const file = path.join(home, '.mimi-seed', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-cred-'));
  // stubEnv 는 afterEach 의 unstubAllEnvs 로 복원된다 — delete 하면 개발자의 실제 환경변수와
  // 같은 워커를 쓰는 다른 테스트 파일까지 오염시킨다.
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('MIMI_SEED_DRIVE_SA_JSON', '');
  vi.stubEnv('MIMI_SEED_TOKEN', '');
  vi.stubEnv('MIMI_SEED_WEB_BASE', '');
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe('detectAll', () => {
  it('YouTube 는 업로드 scope 가 부여된 기본 로그인 또는 이름 있는 프로필이 있을 때만 연결로 본다', () => {
    const upload = 'openid https://www.googleapis.com/auth/youtube.force-ssl';
    writeCred('tokens.json', { access_token: 'x' });
    expect(detectAll(home).get('youtube')!.present).toBe(false); // scope 기록 없는 예전 토큰
    writeCred('tokens.json', { access_token: 'x', scope: 'openid https://www.googleapis.com/auth/yt-analytics.readonly' });
    expect(detectAll(home).get('youtube')!.present).toBe(false); // 읽기 권한만으로는 업로드 불가
    writeCred('google-profiles/notes.txt', 'ignored');
    writeCred('google-profiles/other.json', { tokens: { scope: 'openid' } });
    expect(detectAll(home).get('youtube')!.present).toBe(false);
    writeCred('google-profiles/youtube.json', { tokens: { scope: upload, youtubeChannel: { id: 'UCexample', title: 'Example\u001b[2J Channel' } } });
    expect(detectAll(home).get('youtube')).toEqual({ present: true, detail: 'profile youtube (Example[2J Channel)' }); // ESC 제거
    writeCred('tokens.json', { access_token: 'x', scope: upload });
    expect(detectAll(home).get('youtube')!.detail).toBe('default, profile youtube (Example[2J Channel)');
  });

  it('YouTube 신규 OAuth 연결 대신 Studio를 안내한다', () => {
    expect(credById('youtube').setup).toEqual({ kind: 'command', run: 'https://studio.youtube.com/' });
  });

  it('빈 홈에서는 아무것도 감지하지 않는다', () => {
    const d = detectAll(home);
    expect([...d.values()].every((v) => !v.present)).toBe(true);
  });

  it('Drive 환경변수가 비어 있으면 파일을 검사하고 값이 있으면 손상된 파일보다 우선한다', () => {
    vi.stubEnv('MIMI_SEED_DRIVE_SA_JSON', '  ');
    writeCred('drive-service-account.json', '{');
    expect(detectAll(home).get('drive')).toMatchObject({ present: false, invalid: { file: expect.any(String) } });
    vi.stubEnv('MIMI_SEED_DRIVE_SA_JSON', 'example-drive-config');
    expect(detectAll(home).get('drive')).toEqual({ present: true, detail: 'MIMI_SEED_DRIVE_SA_JSON (env)' });
  });

  it('TikTok은 access token만 만료되면 자동 갱신하고 refresh token까지 만료되면 재연결한다', () => {
    vi.stubEnv('MIMI_SEED_LANG', 'ko');
    const expired = new Date(Date.now() - 60_000).toISOString();
    const cfg = { openId: 'example-account', accessTokenExpiresAt: expired };
    writeCred('tiktok-business.json', { ...cfg, refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    const renewable = detectAll(home);
    expect(renewable.get('tiktok')).toEqual({
      present: true, detail: 'example-account (access token 자동 갱신 예정)', freshness: 'fresh', daysRemaining: 1,
    });
    expect(planSetup(renewable, { only: ['tiktok'] })).toEqual([]);
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    expect(detectAll(home).get('tiktok')?.detail).toBe('example-account (access token will refresh automatically)');

    writeCred('tiktok-business.json', { ...cfg, refreshTokenExpiresAt: expired });
    const stale = detectAll(home);
    expect(stale.get('tiktok')).toEqual({ present: true, detail: cfg.openId, freshness: 'expired', daysRemaining: 0 });
    expect(planSetup(stale, { only: ['tiktok'] })).toEqual([credById('tiktok')]);
  });

  it('파일이 있으면 감지하고 detail 을 채운다', () => {
    writeCred('tokens.json', { access_token: 'x' });
    writeCred('appstore.json', { keyId: 'ABC123', issuerId: 'issuer-456' });
    writeCred('jenkins.json', { url: 'http://j', username: 'u', token: 't' });
    writeCred('google-ads.json', { developerToken: 'd', customerId: '1234567890' });

    const d = detectAll(home);
    expect(d.get('oauth')!.present).toBe(true);
    expect(d.get('appstore')).toEqual({
      present: true,
      detail: 'keyId ABC123',
      identity: { keyId: 'ABC123', issuerId: 'issuer-456' },
    });
    expect(d.get('jenkins')).toEqual({ present: true, detail: 'http://j' });
    expect(d.get('googleads')).toEqual({ present: true, detail: '1234567890' });
  });

  // MCP 의 googleads loadConfig 와 같은 기준 — 한쪽만 "설정됨" 이라 하면 doctor 와 도구가 엇갈린다.
  it('Google Ads: developerToken 과 customerId 가 둘 다 있어야 감지, 숫자 ID 도 받는다', () => {
    writeCred('google-ads.json', { customerId: '1234567890' });
    expect(detectAll(home).get('googleads')).toEqual({ present: false });
    writeCred('google-ads.json', { developerToken: 'd', customerId: 1234567890 });
    expect(detectAll(home).get('googleads')).toEqual({ present: true, detail: '1234567890' });
    writeCred('google-ads.json', { developerToken: 'd', customerId: '1234567890', loginCustomerId: { id: 1 } });
    expect(detectAll(home).get('googleads')).toEqual({ present: false });
  });

  // Play SA 는 기본 파일과 패키지별 디렉토리 양쪽을 봐야 한다 — 한쪽만 보면 오진한다.
  it('Play SA: 기본 파일로 감지', () => {
    writeCred('play-service-account.json', { client_email: 'sa@x' });
    expect(detectAll(home).get('playstore')!.present).toBe(true);
  });

  it('Play SA: 패키지별 디렉토리로도 감지', () => {
    const dir = path.join(home, '.mimi-seed', 'play-service-accounts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'com.example.app.json'), '{}');
    expect(detectAll(home).get('playstore')!.present).toBe(true);
  });

  it('원스토어: 기본 onestore.json 으로 감지', () => {
    writeCred('onestore.json', { clientId: 'PID-EXAMPLE', clientSecret: ['fixture', 'oauth'].join('-'), environment: 'commercial', marketCode: 'MKT_ONE', packageName: 'com.example.app' });
    expect(detectAll(home).get('onestore')).toMatchObject({
      present: true,
      detail: 'PID-EXAMPLE / com.example.app',
      identity: { clientId: 'PID-EXAMPLE', packageName: 'com.example.app' },
    });
  });

  it('원스토어: 앱별 디렉토리로도 감지', () => {
    writeCred('onestore-apps/PID-EXAMPLE.json', { clientId: 'PID-EXAMPLE', clientSecret: ['fixture', 'oauth'].join('-'), environment: 'sandbox', marketCode: 'MKT_ONE' });
    expect(detectAll(home).get('onestore')).toMatchObject({
      present: true,
      detail: 'PID-EXAMPLE',
      identity: { clientId: 'PID-EXAMPLE' },
    });
  });

  it('원스토어: 필수 항목이 없는 JSON을 연결된 자격증명으로 표시하지 않는다', () => {
    writeCred('onestore.json', { clientId: 'PID-EXAMPLE' });
    expect(detectAll(home).get('onestore')).toMatchObject({
      present: false,
      invalid: { reason: 'Invalid ONE store credential fields' },
    });
  });

  it('CI: ci.json 의 provider 로 github / gitlab 을 구분한다', () => {
    writeCred('ci.json', { provider: 'gitlab', owner: 'grp', repo: 'app', token: 't' });
    const d = detectAll(home);
    expect(d.get('gitlab')).toEqual({ present: true, detail: 'grp/app' });
    expect(d.get('github')!.present).toBe(false);
  });

  it('anthropic 은 환경변수에서 읽는다', () => {
    expect(detectAll(home).get('anthropic')!.present).toBe(false);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-x';
    expect(detectAll(home).get('anthropic')!.present).toBe(true);
  });

  it('MIMI_SEED_TOKEN 이 있으면 config.json 없이도 mimiseed 는 연결로 본다 (CI 모드)', () => {
    process.env.MIMI_SEED_TOKEN = 'tok';
    expect(detectAll(home).get('mimiseed')!.present).toBe(false);
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://console.example.test');
    expect(detectAll(home).get('mimiseed')!.present).toBe(true);
  });

  it('Meta 토큰의 만료/임박 상태를 expiresAt 으로 감지한다', () => {
    writeCred('facebook.json', {
      pageAccessToken: 'EAA_EXAMPLE',
      pageId: 'page-1',
      pageName: 'Page',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    writeCred('instagram.json', {
      accessToken: 'IGAA_EXAMPLE',
      userId: 'ig-1',
      username: 'ig-user',
      expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    writeCred('threads.json', {
      accessToken: 'TH_TEST',
      userId: 'th-1',
      username: 'th-user',
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });

    const d = detectAll(home);
    expect(d.get('facebook')).toMatchObject({ present: true, freshness: 'expired', daysRemaining: 0 });
    expect(d.get('instagram')).toMatchObject({ present: true, freshness: 'expiring', daysRemaining: 3 });
    expect(d.get('threads')).toMatchObject({ present: true, freshness: 'fresh', daysRemaining: 30 });
  });

  it('프로젝트 매니페스트가 지정한 Instagram/Threads 프로필을 감지한다', () => {
    const project = path.join(home, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, '.mimi-seed.json'), JSON.stringify({
      socialProfiles: { instagram: 'weather', threads: 'community' },
    }));
    const profilesDir = path.join(home, '.mimi-seed', 'social-profiles');
    fs.mkdirSync(profilesDir, { recursive: true });
    fs.writeFileSync(path.join(profilesDir, 'weather.json'), JSON.stringify({
      instagram: { accessToken: 'IGAA_EXAMPLE', userId: 'ig-1', username: 'weather' },
    }));
    fs.writeFileSync(path.join(profilesDir, 'community.json'), JSON.stringify({
      threads: { accessToken: 'TH_TEST', userId: 'th-1', username: 'community' },
    }));

    const d = detectAll(home, project);
    expect(d.get('instagram')).toMatchObject({ present: true, detail: 'weather: weather' });
    expect(d.get('threads')).toMatchObject({ present: true, detail: 'community: community' });
  });

  it('프로젝트에 프로필 매핑이 있으면 기존 기본 토큰으로 폴백하지 않는다', () => {
    writeCred('instagram.json', { accessToken: 'IGAA_LEGACY_EXAMPLE', userId: 'legacy' });
    const project = path.join(home, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, '.mimi-seed.json'), JSON.stringify({
      socialProfiles: { instagram: 'missing-profile' },
    }));

    expect(detectAll(home, project).get('instagram')).toMatchObject({
      present: false,
      detail: 'profile missing-profile',
    });
  });

  it('socialProfiles 컨테이너가 잘못되면 기존 기본 토큰을 연결로 보지 않는다', () => {
    writeCred('instagram.json', { accessToken: 'IGAA_LEGACY_EXAMPLE', userId: 'legacy' });
    const project = path.join(home, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, '.mimi-seed.json'), JSON.stringify({
      socialProfiles: 'weather',
    }));

    expect(detectAll(home, project).get('instagram')).toMatchObject({
      present: false,
      detail: expect.stringContaining('must be an object'),
    });
  });

  // 파일 자체가 깨진 경우도 같다 — 예전엔 "매니페스트 없음"으로 보고 기본 토큰을 연결된 것으로 표시했다.
  it('깨진 .mimi-seed.json 이면 기본 토큰을 연결로 보지 않는다', () => {
    writeCred('instagram.json', { accessToken: 'IGAA_LEGACY_EXAMPLE', userId: 'legacy' });
    const project = path.join(home, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, '.mimi-seed.json'), '{"socialProfiles": {"instagram": "weather"');

    expect(detectAll(home, project).get('instagram')).toMatchObject({
      present: false,
      detail: expect.stringContaining('.mimi-seed.json'),
    });
  });
});

describe('isSatisfied — fallback', () => {
  it('Play SA 가 없어도 OAuth 가 있으면 동작하는 것으로 본다', () => {
    writeCred('tokens.json', { access_token: 'x' });
    const d = detectAll(home);
    expect(d.get('playstore')!.present).toBe(false);
    expect(isSatisfied(credById('playstore'), d)).toBe(true); // OAuth 폴백
    expect(isSatisfied(credById('bigquery'), d)).toBe(true);
  });

  it('OAuth 도 없으면 폴백이 성립하지 않는다', () => {
    const d = detectAll(home);
    expect(isSatisfied(credById('playstore'), d)).toBe(false);
  });
});

describe('missingRequired', () => {
  it('Play SA 는 필수가 아니다 (OAuth 로 대부분의 Play 작업이 된다)', () => {
    // 이 단언이 깨지면 doctor 와 mimi_seed_status 가 다시 갈라진 것이다.
    expect(credById('playstore').requirement).toBe('optional');

    process.env.MIMI_SEED_TOKEN = 'tok';
    writeCred('tokens.json', { access_token: 'x' });
    const missing = missingRequired(detectAll(home), ['android']);
    expect(missing.map((s) => s.id)).toEqual([]);
  });

  it('iOS 프로젝트에서는 App Store Connect 가 필수다', () => {
    process.env.MIMI_SEED_TOKEN = 'tok';
    writeCred('tokens.json', { access_token: 'x' });
    const missing = missingRequired(detectAll(home), ['ios']);
    expect(missing.map((s) => s.id)).toEqual(['appstore']);
  });

  it('Android 전용 프로젝트에서는 App Store Connect 를 요구하지 않는다', () => {
    process.env.MIMI_SEED_TOKEN = 'tok';
    writeCred('tokens.json', { access_token: 'x' });
    expect(missingRequired(detectAll(home), ['android'])).toEqual([]);
  });

  it('로컬 설정에는 클라우드 계정이 필요하지 않다', () => {
    const missing = missingRequired(detectAll(home), []);
    expect(missing.map((s) => s.id).sort()).toEqual(['oauth']);
    expect(planSetup(detectAll(home)).map(s => s.id)).not.toContain('mimiseed');
  });
});

describe('planSetup', () => {
  it('여러 그룹을 섞어서 선택해도 필수 항목과 같은 우선순위의 등록 순서를 지킨다', () => {
    const only: CredId[] = ['threads', 'gitlab', 'drive', 'appstore', 'facebook', 'github', 'oauth', 'bigquery'];
    const plan = planSetup(new Map(), { only, platforms: ['ios'] });
    expect(plan.map((spec) => spec.id)).toEqual([
      'oauth', 'appstore', 'bigquery', 'drive', 'github', 'gitlab', 'facebook', 'threads',
    ]);
  });

  it('재연결은 플랫폼 필터보다 우선하지만 명시적으로 선택한 범위를 벗어나지 않는다', () => {
    const plan = planSetup(new Map(), {
      only: ['appstore', 'github'], reconnect: ['appstore', 'tiktok'], platforms: ['android'],
    });
    expect(plan.map((spec) => spec.id)).toEqual(['appstore', 'github']);
  });

  it('이미 연결된 항목은 제외한다 (멱등 — 재실행하면 남은 것만 묻는다)', () => {
    writeCred('tokens.json', { access_token: 'x' });
    const plan = planSetup(detectAll(home));
    expect(plan.map((s) => s.id)).not.toContain('oauth');
  });

  it('--reconnect 는 이미 연결돼 있어도 다시 포함한다', () => {
    writeCred('tokens.json', { access_token: 'x' });
    const plan = planSetup(detectAll(home), { reconnect: ['oauth'] });
    expect(plan.map((s) => s.id)).toContain('oauth');
  });

  it('만료됐거나 7일 안에 만료되는 Meta 토큰은 자동으로 다시 포함한다', () => {
    writeCred('facebook.json', {
      pageAccessToken: 'EAA_EXAMPLE',
      pageId: 'page-1',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    writeCred('instagram.json', {
      accessToken: 'IGAA_EXAMPLE',
      userId: 'ig-1',
      expiresAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    });
    writeCred('threads.json', {
      accessToken: 'TH_TEST',
      userId: 'th-1',
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });

    const ids = planSetup(detectAll(home)).map((s) => s.id);
    expect(ids).toContain('facebook');
    expect(ids).toContain('instagram');
    expect(ids).not.toContain('threads');
  });

  it('--only 는 지정한 것만 남긴다', () => {
    const plan = planSetup(detectAll(home), { only: ['jenkins', 'facebook'] });
    expect(plan.map((s) => s.id)).toEqual(['jenkins', 'facebook']);
  });

  it('core → ci → marketing 순, 그 안에서 필수 먼저', () => {
    const groups = planSetup(detectAll(home)).map((s) => s.group);
    const order = { core: 0, ci: 1, marketing: 2 };
    for (let i = 1; i < groups.length; i++) {
      expect(order[groups[i]]).toBeGreaterThanOrEqual(order[groups[i - 1]]);
    }
    const core = planSetup(detectAll(home)).filter((s) => s.group === 'core');
    expect(core[0].requirement).not.toBe('optional'); // 필수가 앞에
  });

  it('플랫폼이 안 맞으면 platform 전용 항목은 묻지 않는다', () => {
    const plan = planSetup(detectAll(home), { platforms: ['android'] });
    expect(plan.map((s) => s.id)).not.toContain('appstore');
  });
});

describe('레지스트리 불변식', () => {
  it('등록되지 않은 id 의 오류도 호출 시점의 언어를 따른다', () => {
    const unknown = 'unknown' as CredId;
    vi.stubEnv('MIMI_SEED_LANG', 'ko');
    expect(() => credById(unknown)).toThrow('알 수 없는 자격증명: unknown');
    vi.stubEnv('MIMI_SEED_LANG', 'en');
    expect(() => credById(unknown)).toThrow('Unknown credential: unknown');
  });

  it('그룹별 정의가 빠짐없이 합쳐지고 조회와 탐지에 같은 순서로 쓰인다', () => {
    const ids = [
      'mimiseed', 'oauth', 'appstore', 'playstore', 'onestore', 'bigquery', 'drive',
      'github', 'gitlab', 'jenkins',
      'googleads', 'youtube', 'facebook', 'instagram', 'threads', 'tiktok', 'anthropic',
    ] as const satisfies readonly CredId[];
    expect(CREDENTIALS.map((spec) => spec.id)).toEqual(ids);
    expect([...detectAll(home, home).keys()]).toEqual(ids);
    for (const spec of CREDENTIALS) expect(credById(spec.id)).toBe(spec);
    expect(tryCredById('unknown')).toBeUndefined();
  });

  it('id 가 유일하다', () => {
    const ids = CREDENTIALS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('모든 항목에 obtain(발급 안내)과 fix(복구 명령)가 있다 — obtain 은 ko/en 양쪽', () => {
    for (const spec of CREDENTIALS) {
      expect(spec.obtain.ko.length, `${spec.id}: obtain.ko 비어 있음`).toBeGreaterThan(0);
      expect(spec.obtain.en.length, `${spec.id}: obtain.en 비어 있음`).toBeGreaterThan(0);
      expect(spec.fix, `${spec.id}: fix 비어 있음`).toBeTruthy();
    }
  });

  // 지역화 누락은 타입으로는 못 잡는다 (빈 문자열도 string 이다) — 값으로 막는다.
  it('모든 항목에 label 이 ko/en 양쪽 다 있다', () => {
    for (const spec of CREDENTIALS) {
      expect(spec.label.ko, `${spec.id}: label.ko 비어 있음`).toBeTruthy();
      expect(spec.label.en, `${spec.id}: label.en 비어 있음`).toBeTruthy();
    }
  });

  // 이 테스트가 두 패키지 사이의 계약이다: CLI 가 부르는 bin 이 실제로 발행돼 있어야 한다.
  //
  // 예전엔 자격증명 마법사가 쓰는 bin 만 검사해서, cloud.ts 가 부르던 firebase/admob/ga4 는
  // 계약 밖에 있었다. 이제 McpBin 유니언(MCP_BINS) 전체를 확인한다.
  it('모든 mcp-bin 이 mcp-server 의 package.json bin 에 실재한다', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../../mcp-server/package.json', import.meta.url), 'utf8'),
    ) as { bin: Record<string, string> };
    const published = new Set(Object.keys(pkg.bin));

    expect(MCP_BINS.length).toBeGreaterThan(0);
    const orphan = MCP_BINS.filter((b) => !published.has(b));
    expect(orphan, `mcp-server 에 없는 bin: ${orphan.join(', ')}`).toEqual([]);
  });

  it('자격증명 레지스트리가 부르는 bin 은 모두 McpBin 유니언 안에 있다', () => {
    const used = CREDENTIALS.filter((c) => c.setup.kind === 'mcp-bin').map(
      (c) => (c.setup as { bin: string }).bin,
    );
    expect(used.length).toBeGreaterThan(0);
    const untyped = used.filter((b) => !(MCP_BINS as readonly string[]).includes(b));
    expect(untyped, `McpBin 유니언에 없는 bin: ${untyped.join(', ')}`).toEqual([]);
  });
});

// 깨진 자격증명 파일은 "없음"과 구분한다 — 예전엔 둘 다 '미설정'으로만 보여 원인을 모른 채 setup 을 다시 했다.
describe('깨진 자격증명 파일', () => {
  const writeRaw = (name: string, text: string) => {
    const dir = path.join(home, '.mimi-seed');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };

  it('파일이 없으면 invalid 가 없다', () => {
    expect(detectAll(home).get('oauth')).not.toHaveProperty('invalid');
  });

  it('깨진 파일은 present:false 이면서 invalid 에 경로와 원인을 싣는다', () => {
    writeRaw('tokens.json', '{"access_token": "ya29.SECRETVALUE"');
    writeRaw('ci.json', '');
    const d = detectAll(home);
    expect(d.get('oauth')).toMatchObject({
      present: false,
      invalid: { file: path.join(home, '.mimi-seed', 'tokens.json'), reason: expect.stringMatching(/JSON/) },
    });
    // ci.json 은 github · gitlab 두 명세가 같이 쓴다 — 둘 다 손상으로 보여야 한다.
    expect(d.get('github')?.invalid?.reason).toMatch(/empty|빈 파일/);
    expect(d.get('gitlab')?.invalid?.file).toBe(path.join(home, '.mimi-seed', 'ci.json'));
  });

  // 예전엔 존재만 봐서 깨진 키도 ✓ 였다 — MCP 서버는 그 키를 못 쓰는데.
  it('깨진 키 파일은 "연결됨"이 아니다 (tokens.json · 패키지별 Play SA)', () => {
    writeRaw('tokens.json', '');
    fs.mkdirSync(path.join(home, '.mimi-seed', 'play-service-accounts'), { recursive: true });
    fs.writeFileSync(path.join(home, '.mimi-seed', 'play-service-accounts', 'com.example.app.json'), '{"type":');
    const d = detectAll(home);
    expect(d.get('oauth')?.present).toBe(false);
    expect(d.get('playstore')).toMatchObject({
      present: false,
      invalid: { file: path.join(home, '.mimi-seed', 'play-service-accounts', 'com.example.app.json') },
    });
    // 읽을 수 있는 패키지별 키가 하나라도 있으면 연결됨
    fs.writeFileSync(path.join(home, '.mimi-seed', 'play-service-accounts', 'com.example.other.json'), '{"type":"service_account"}');
    expect(detectAll(home).get('playstore')?.present).toBe(true);
  });

  it('키가 없는 암호화 파일은 "손상"이 아니라 잠김으로 보인다', () => {
    const key = randomBytes(32);
    setDataKeySourceForTests(() => ({ state: 'absent', backend: 'Test Keychain' }));
    try {
      writeRaw('tokens.json', JSON.stringify(sealCredential('{"refresh_token":"x"}', key, 'tokens.json')));
      const oauth = detectAll(home).get('oauth');
      expect(oauth).toMatchObject({ present: false, invalid: { locked: true, reason: expect.stringContaining('Test Keychain') } });
      expect(credentialProblemText(oauth!.invalid!, 'mimi-seed auth login')).toMatch(/^(암호화된 파일을 열 수 없음|cannot open encrypted file): .*tokens\.json/);
      // 키가 있으면 연결됨
      setDataKeySourceForTests(() => ({ state: 'ok', key, backend: 'Test Keychain' }));
      expect(detectAll(home).get('oauth')?.present).toBe(true);
    } finally {
      setDataKeySourceForTests();
    }
  });

  it('원인에는 파일 내용(토큰 조각)이 실리지 않는다', () => {
    writeRaw('tokens.json', '{"refresh_token": LEAKMARKER_abc}');
    expect(JSON.stringify(detectAll(home).get('oauth'))).not.toMatch(/LEAKMARKER/);
  });

  it('credentialFileProblemMessage 는 손상일 때만 원인과 그 자격증명의 복구 명령을 준다', () => {
    expect(credentialFileProblemMessage('~/.mimi-seed/jenkins.json', home)).toBeNull();
    writeRaw('jenkins.json', '{"url": ');
    const message = credentialFileProblemMessage('~/.mimi-seed/jenkins.json', home);
    expect(message).toContain(path.join(home, '.mimi-seed', 'jenkins.json'));
    expect(message).toContain(credById('jenkins').fix);
  });
});

