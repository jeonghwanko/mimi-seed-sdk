import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { runMcpBin } = vi.hoisted(() => ({
  runMcpBin: vi.fn(async () => 0),
}));

vi.mock('../mcp-bin.js', () => ({
  MCP_PKG: '@yoonion/mimi-seed-mcp',
  runMcpBin,
}));

const { cmdSetup } = vi.hoisted(() => ({ cmdSetup: vi.fn(async () => {}) }));
vi.mock('../setup.js', () => ({ cmdSetup }));

// 실제 홈의 자격증명이 결과를 바꾸지 않게 — 기본은 아무것도 연결 안 된 상태.
const { detectAll } = vi.hoisted(() => ({ detectAll: vi.fn(() => new Map()) }));
vi.mock('../credentials.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../credentials.js')>()), detectAll }));

import { cmdAuth, SOCIAL_CREDENTIALS } from '../auth.js';
import { tryCredById } from '../credentials.js';

describe('cmdAuth social routes', () => {
  beforeEach(() => runMcpBin.mockClear());

  it('meta 는 통합 소셜 설정 진입점을 연다', async () => {
    await cmdAuth(['meta']);
    expect(runMcpBin).toHaveBeenCalledWith('mimi-seed-social-auth', ['all']);
  });

  it.each(['facebook', 'instagram', 'threads'] as const)(
    '%s 는 해당 소셜 설정만 연다',
    async (platform) => {
      await cmdAuth([platform]);
      expect(runMcpBin).toHaveBeenCalledWith('mimi-seed-social-auth', [platform]);
    },
  );

  it('Instagram/Threads 프로필 옵션을 setup bin에 전달한다', async () => {
    await cmdAuth(['instagram', '--profile', 'weather-app']);
    expect(runMcpBin).toHaveBeenCalledWith(
      'mimi-seed-social-auth',
      ['instagram', '--profile', 'weather-app'],
    );
  });

  it('tiktok은 전용 Business OAuth 설정 진입점을 연다', async () => {
    await cmdAuth(['tiktok']);
    expect(runMcpBin).toHaveBeenCalledWith('mimi-seed-tiktok-business-auth', []);
  });

  it('social 은 게시 채널 전부를 setup 마법사로 묶고, setup 플래그를 그대로 넘긴다', async () => {
    cmdSetup.mockClear();
    await cmdAuth(['social', '--reconnect', 'threads']);
    expect(cmdSetup).toHaveBeenCalledWith(['--only', 'youtube,facebook,instagram,threads,tiktok', '--reconnect', 'threads']);
    expect(runMcpBin).not.toHaveBeenCalled();
  });

  it('social 이 묶는 id 는 모두 자격증명 레지스트리에 있다 (setup 의 --only 는 모르는 id 를 조용히 버린다)', () => {
    for (const id of SOCIAL_CREDENTIALS) expect(tryCredById(id), id).toBeDefined();
  });
});

describe('cmdAuth — 소셜 서버 등록 안내', () => {
  let out: string;
  beforeEach(() => {
    out = '';
    runMcpBin.mockClear();
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out += String(chunk); return true; });
  });
  afterEach(() => vi.restoreAllMocks());

  // 게시 도구는 별도 MCP 서버에 있다 — 메인 서버만 등록한 사람은 연결해 놓고도 도구를 못 찾는다.
  it.each(['meta', 'facebook', 'instagram', 'threads', 'tiktok'])('%s 연결에 성공하면 소셜 서버 등록 명령을 알린다', async (sub) => {
    await cmdAuth([sub]);
    expect(out).toContain('mimi-seed-social-mcp');
  });

  it('연결이 실패하고 저장된 소셜 자격증명도 없으면 등록 안내 대신 실패 코드로 끝난다', async () => {
    runMcpBin.mockResolvedValueOnce(1);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await cmdAuth(['threads']);
    expect(exit).toHaveBeenCalledWith(1);
    expect(out).not.toContain('mimi-seed-social-mcp');
  });

  it('meta 가 일부만 연결돼 실패 코드여도 저장된 소셜 자격증명이 있으면 알린다', async () => {
    runMcpBin.mockResolvedValueOnce(1);
    detectAll.mockReturnValueOnce(new Map([['facebook', { present: true }]]) as never);
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await cmdAuth(['meta']);
    expect(out).toContain('mimi-seed-social-mcp');
  });

  it('메인 서버 도구의 자격증명은 소셜 서버를 말하지 않는다', async () => {
    await cmdAuth(['googleads']);
    expect(out).not.toContain('mimi-seed-social-mcp');
  });
});
