import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSocialSetup } from '../social/setup-command.js';
import { createSetupTerminal, type SetupIO } from '../social/setup-terminal.js';
import { loadFacebookConfig } from '../facebook/config.js';
import { loadInstagramConfig } from '../instagram/config.js';
import { loadThreadsConfig } from '../threads/config.js';
import { connectFacebook } from '../facebook/setup.js';
import { connectInstagram, refreshInstagramToken } from '../instagram/setup.js';
import { connectThreads, refreshThreadsToken } from '../threads/setup.js';
import { connectInstagramInBrowser, InstagramLoginError } from '../instagram/browser-login.js';
import { connectThreadsInBrowser } from '../threads/browser-login.js';
import { connectWithMetaApp, MetaDirectLoginError } from '../social/meta-direct-login.js';
import { loadMetaApp, saveMetaApp } from '../social/meta-app-config.js';
import { resolveSocialConfigTarget } from '../social/profile-store.js';

vi.mock('../facebook/config.js', () => ({ loadFacebookConfig: vi.fn() }));
vi.mock('../instagram/config.js', () => ({ loadInstagramConfig: vi.fn() }));
vi.mock('../threads/config.js', () => ({ loadThreadsConfig: vi.fn() }));
vi.mock('../facebook/setup.js', () => ({ connectFacebook: vi.fn() }));
vi.mock('../instagram/setup.js', () => ({ connectInstagram: vi.fn(), refreshInstagramToken: vi.fn() }));
vi.mock('../threads/setup.js', () => ({ connectThreads: vi.fn(), refreshThreadsToken: vi.fn() }));
vi.mock('../instagram/browser-login.js', () => ({
  connectInstagramInBrowser: vi.fn(),
  InstagramLoginError: class extends Error { constructor(readonly code: string) { super(code); } },
}));
vi.mock('../threads/browser-login.js', () => ({ connectThreadsInBrowser: vi.fn(), ThreadsLoginError: class extends Error {} }));
vi.mock('../social/meta-direct-login.js', () => ({
  connectWithMetaApp: vi.fn(),
  MetaDirectLoginError: class extends Error { constructor(readonly code: string) { super(code); } },
}));
vi.mock('../social/meta-app-config.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../social/meta-app-config.js')>(), loadMetaApp: vi.fn(), saveMetaApp: vi.fn(),
}));
vi.mock('../social/profile-store.js', () => ({ resolveSocialConfigTarget: vi.fn() }));

const ok = { ok: true, text: 'connected' };
const failed = { ok: false, text: 'verification failed' };
const app = { appId: '123456', appSecret: 'example'.repeat(3), redirectUri: 'https://localhost:8765/callback' };
const token = ['example', 'input'].join('-');

function prompts(...answers: string[]) {
  const ask = vi.fn<SetupIO['ask']>(async () => {
    const next = answers.shift();
    if (next === undefined) throw new Error('Unexpected question');
    return next;
  });
  return { interactive: true, ask, log: vi.fn(), error: vi.fn() };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MIMI_SEED_LANG', 'en');
  vi.stubEnv('MIMI_SEED_WEB_BASE', '');
  vi.mocked(resolveSocialConfigTarget).mockImplementation((_, options) => ({
    filePath: 'unused', profile: options?.profile ?? null,
  }));
  vi.mocked(loadFacebookConfig).mockReturnValue(null);
  vi.mocked(loadInstagramConfig).mockReturnValue(null);
  vi.mocked(loadThreadsConfig).mockReturnValue(null);
  vi.mocked(loadMetaApp).mockReturnValue(null);
  vi.mocked(connectFacebook).mockResolvedValue(ok);
  vi.mocked(connectInstagram).mockResolvedValue(ok);
  vi.mocked(connectThreads).mockResolvedValue(ok);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('소셜 연결 명령', () => {
  it.each([
    ['typo'], ['--unknown'], ['fb', 'ig'], ['--profile'], ['--profile', '../other'],
    ['--profile', '--manual-token'], ['--profile', 'one', '--profile', 'two'],
  ].map((args) => ({ args })))('잘못된 인자는 계정을 읽기 전에 거절한다 $args', async ({ args }) => {
    const io = prompts();
    expect(await runSocialSetup(args, io)).toBe(false);
    expect(io.error).toHaveBeenCalledWith(expect.stringContaining('Usage:'));
    expect(resolveSocialConfigTarget).not.toHaveBeenCalled();
    expect(io.ask).not.toHaveBeenCalled();
  });

  it('meta는 앞 단계가 실패해도 세 계정을 차례로 확인하고 실패를 반환한다', async () => {
    const io = prompts(token, '', token, 'example-user', token, '');
    vi.mocked(connectFacebook).mockResolvedValue(failed);
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://example.com');
    expect(await runSocialSetup(['--profile', 'demo', 'META', '--manual-token'], io)).toBe(false);
    expect(vi.mocked(resolveSocialConfigTarget).mock.calls.map(([name]) => name)).toEqual(['facebook', 'instagram', 'threads']);
    expect(connectFacebook).toHaveBeenCalledWith(token, undefined, { profile: 'demo' });
    expect(connectInstagram).toHaveBeenCalledWith(token, 'example-user', true, { profile: 'demo' });
    expect(connectThreads).toHaveBeenCalledWith(token, undefined, true, { profile: 'demo' });
    expect(connectInstagramInBrowser).not.toHaveBeenCalled();
    expect(connectThreadsInBrowser).not.toHaveBeenCalled();
    expect(loadMetaApp).not.toHaveBeenCalled();
    expect(io.ask.mock.calls.filter(([, mode]) => mode === 'hidden')).toHaveLength(3);
  });

  it('대화형 b 선택은 기존처럼 Facebook과 Instagram만 연결한다', async () => {
    vi.stubEnv('MIMI_SEED_LANG', 'ko');
    const io = prompts('B', '', '');
    expect(await runSocialSetup(['--manual-token'], io)).toBe(true);
    expect(io.ask.mock.calls[0][0]).toContain('무엇을 연결');
    expect(loadFacebookConfig).toHaveBeenCalledOnce();
    expect(loadInstagramConfig).toHaveBeenCalledOnce();
    expect(loadThreadsConfig).not.toHaveBeenCalled();
  });

  it('Facebook 페이지 선택은 응답 문구 대신 플래그를 보고 같은 프로필로 다시 요청한다', async () => {
    vi.mocked(resolveSocialConfigTarget).mockReturnValue({ filePath: 'unused', profile: 'mapped' });
    vi.mocked(connectFacebook).mockResolvedValueOnce({ ...failed, needsPageChoice: true });
    const io = prompts(token, '', 'page-two');
    expect(await runSocialSetup(['fb', '--manual-token'], io)).toBe(true);
    expect(connectFacebook).toHaveBeenLastCalledWith(token, 'page-two', { profile: 'mapped' });
  });

  it('Instagram Login 토큰은 기존 계정을 갱신하고 재로그인하지 않는다', async () => {
    const account = { accessToken: 'IGAA' + token, userId: 'example-user' };
    vi.mocked(loadInstagramConfig).mockReturnValue(account);
    vi.mocked(refreshInstagramToken).mockResolvedValue(ok);
    expect(await runSocialSetup(['ig', '--profile', 'demo'], prompts(''))).toBe(true);
    expect(refreshInstagramToken).toHaveBeenCalledWith(account, { profile: 'demo' });
    expect(connectWithMetaApp).not.toHaveBeenCalled();
  });

  it('Facebook Login 방식의 Instagram 계정은 자동 갱신을 시도하지 않는다', async () => {
    vi.mocked(loadInstagramConfig).mockReturnValue({ accessToken: token, userId: 'example-user' });
    expect(await runSocialSetup(['ig'], prompts('n'))).toBe(true);
    expect(refreshInstagramToken).not.toHaveBeenCalled();
    expect(connectInstagram).not.toHaveBeenCalled();
  });

  it('Threads 갱신 실패 시 설정된 브로커를 우선한다', async () => {
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://example.com');
    vi.mocked(loadThreadsConfig).mockReturnValue({ accessToken: token, userId: 'example-user' });
    vi.mocked(refreshThreadsToken).mockResolvedValue(failed);
    vi.mocked(connectThreadsInBrowser).mockResolvedValue(ok);
    expect(await runSocialSetup(['th'], prompts('y'))).toBe(true);
    expect(refreshThreadsToken).toHaveBeenCalledOnce();
    expect(connectThreadsInBrowser).toHaveBeenCalledOnce();
    expect(connectWithMetaApp).not.toHaveBeenCalled();
  });

  it('브로커 로그인 거부는 직접 입력으로 전환하지 않는다', async () => {
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://example.com');
    vi.mocked(connectInstagramInBrowser).mockRejectedValue(new InstagramLoginError('denied'));
    const io = prompts();
    expect(await runSocialSetup(['ig'], io)).toBe(false);
    expect(io.ask).not.toHaveBeenCalled();
    expect(io.error).toHaveBeenCalledWith(expect.stringContaining('denied'));
  });

  it('새 앱은 로그인 검증 후 저장하며 앱 시크릿과 콜백은 숨겨서 묻는다', async () => {
    const io = prompts(app.appId, app.appSecret, '', 'example-redirect');
    vi.mocked(connectWithMetaApp).mockImplementation(async (_, options) => {
      expect(saveMetaApp).not.toHaveBeenCalled();
      expect(await options.readRedirect?.()).toBe('example-redirect');
      return ok;
    });
    expect(await runSocialSetup(['fb', '--reset-app'], io)).toBe(true);
    expect(loadMetaApp).not.toHaveBeenCalled();
    expect(saveMetaApp).toHaveBeenCalledWith('facebook', app);
    expect(io.ask.mock.calls.map(([, mode]) => mode)).toEqual(['hidden', 'hidden', undefined, 'hidden']);
  });

  it('앱 ID 칸에 붙여 넣은 토큰을 숨기고 직접 입력으로 전환한다', async () => {
    const pasted = 'IGAA' + token;
    const io = prompts(pasted, token, '');
    expect(await runSocialSetup(['ig'], io)).toBe(true);
    expect(io.ask.mock.calls.map(([, mode]) => mode)).toEqual(['hidden', 'hidden', 'optional']);
    expect(JSON.stringify(io.log.mock.calls)).not.toContain(pasted);
    expect(connectInstagram).toHaveBeenCalledWith(token, undefined, true, expect.anything());
    expect(saveMetaApp).not.toHaveBeenCalled();
  });

  it('검증에 실패하면 새 앱을 저장하지 않는다', async () => {
    vi.mocked(connectWithMetaApp).mockRejectedValue(new MetaDirectLoginError('denied'));
    expect(await runSocialSetup(['threads'], prompts(app.appId, app.appSecret, ''))).toBe(false);
    expect(saveMetaApp).not.toHaveBeenCalled();
  });

  it('로그인이 실패 결과를 반환하면 새 앱을 저장하지 않는다', async () => {
    vi.mocked(connectWithMetaApp).mockResolvedValue(failed);
    expect(await runSocialSetup(['ig'], prompts(app.appId, app.appSecret, ''))).toBe(false);
    expect(saveMetaApp).not.toHaveBeenCalled();
  });

  it('저장된 루프백 앱은 URL 붙여넣기 없이 연결한다', async () => {
    vi.mocked(loadMetaApp).mockReturnValue({ ...app, redirectUri: 'http://localhost:8765/callback' });
    vi.mocked(connectWithMetaApp).mockResolvedValue(ok);
    expect(await runSocialSetup(['facebook'], prompts())).toBe(true);
    expect(vi.mocked(connectWithMetaApp).mock.calls[0][1].readRedirect).toBeUndefined();
    expect(saveMetaApp).not.toHaveBeenCalled();
  });
});

function terminal(interactive = false) {
  const input = Object.assign(new PassThrough(), { isTTY: interactive });
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on('data', (chunk: Buffer) => { chunks.push(chunk.toString()); });
  const interrupt = vi.fn();
  const io = createSetupTerminal(input, output, interrupt);
  return { input, text: () => chunks.join(''), interrupt, io: { ...io, log: vi.fn(), error: vi.fn() } };
}

describe('소셜 연결 터미널', () => {
  it('한 번에 도착한 여러 줄을 순서대로 읽고 마지막 선택값은 생략할 수 있다', async () => {
    const { input, io, text } = terminal();
    try {
      input.end([token, 'page', token, '', token].join('\r\n'));
      expect(await runSocialSetup(['all'], io)).toBe(true);
      expect(connectFacebook).toHaveBeenCalledWith(token, 'page', expect.anything());
      expect(connectInstagram).toHaveBeenCalledWith(token, undefined, true, expect.anything());
      expect(connectThreads).toHaveBeenCalledWith(token, undefined, true, expect.anything());
      expect(text()).not.toContain(token);
      expect(loadMetaApp).not.toHaveBeenCalled();
    } finally { io.close(); }
  });

  it('필수 입력을 받기 전에 파이프가 닫히면 성공으로 끝나지 않는다', async () => {
    const { input, io } = terminal();
    try {
      input.end();
      await expect(runSocialSetup(['ig', '--manual-token'], io)).rejects.toThrow('Cancelled');
      expect(connectInstagram).not.toHaveBeenCalled();
    } finally { io.close(); }
  });

  it('TTY 숨김 입력은 에코와 다음 질문의 위쪽 화살표 기록에 남지 않는다', async () => {
    const { input, io, text } = terminal(true);
    try {
      const first = io.ask('First: ');
      input.write('first\r');
      expect(await first).toBe('first');
      const secret = io.ask('Hidden: ', 'hidden');
      input.write(token + '\r');
      expect(await secret).toBe(token);
      const next = io.ask('Next: ');
      input.write('\x1b[Avisible\r');
      expect(await next).toBe('visible');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(text()).toContain('Hidden: ');
      expect(text()).toContain('visible');
      expect(text()).not.toContain(token);
    } finally { io.close(); }
  });

  it('TTY의 Ctrl-C와 닫힘을 처리하고 대기 중인 질문을 끝낸다', async () => {
    const { input, io, interrupt } = terminal(true);
    const pending = io.ask('Hidden: ', 'hidden');
    input.write('\x03');
    io.close();
    await expect(pending).rejects.toThrow('Cancelled');
    expect(interrupt).toHaveBeenCalledOnce();
  });
});
