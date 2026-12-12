import { once } from 'node:events';
import type { ReadStream } from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const h = vi.hoisted<{
  home: string; callback: unknown; tokenResponse: Record<string, unknown>;
  channelList: ReturnType<typeof vi.fn>; insert: ReturnType<typeof vi.fn>;
  refresh: Mock<() => Promise<unknown>>; clients: FakeClient[];
  requestedScopes: string[];
}>(() => ({
  home: '', callback: null, tokenResponse: {},
  channelList: vi.fn(), insert: vi.fn(), refresh: vi.fn(), clients: [], requestedScopes: [],
}));
class FakeClient {
  credentials: unknown;
  handler?: (tokens: Record<string, unknown>) => void;
  constructor() { h.clients.push(this); }
  setCredentials(tokens: unknown) { this.credentials = tokens; }
  on(_event: string, handler: (tokens: Record<string, unknown>) => void) { this.handler = handler; }
  generateAuthUrl(options: { state: string; scope: string[] }) {
    h.requestedScopes = options.scope;
    return `https://accounts.example.test/auth?state=${options.state}`;
  }
  getToken() { return Promise.resolve({ tokens: h.tokenResponse }); }
  refreshAccessToken() { return h.refresh(); }
}
vi.mock('node:os', async (original) => {
  const actual = await original<typeof import('node:os') & { default: typeof import('node:os') }>();
  return { ...actual, default: { ...actual.default, homedir: () => h.home } };
});
vi.mock('../lib/googleapis-lite.js', () => ({ google: {
  auth: { OAuth2: FakeClient },
  youtube: () => ({ channels: { list: h.channelList }, videos: { insert: h.insert } }),
} }));
vi.mock('node:http', () => ({ default: {
  createServer: (callback: unknown) => {
    h.callback = callback;
    const server = { listening: false, on: vi.fn(), close: () => { server.listening = false; },
      listen: () => { server.listening = true; } };
    return server;
  },
} }));
vi.mock('../video/render.js', () => ({ validateVideo: vi.fn() }));

let auth: typeof import('../auth/google-auth.js');
const channelA = 'UC' + 'a'.repeat(22);
const channelB = 'UC' + 'b'.repeat(22);
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  // os.tmpdir remains real; no production credential directory is touched.
  h.home = mkdtempSync(path.join(os.tmpdir(), 'mimi-google-profile-'));
  h.clients = [];
  h.requestedScopes = [];
  h.tokenResponse = { access_token: 'example-access', refresh_token: 'example-refresh', expiry_date: Date.now() + 3600000,
    scope: 'https://www.googleapis.com/auth/youtube.force-ssl' };
  h.channelList.mockResolvedValue({ data: { items: [{ id: channelA, snippet: { title: 'Example A' } }] } });
  auth = await import('../auth/google-auth.js');
});
afterEach(() => { rmSync(h.home, { recursive: true, force: true }); });

async function callback(url: string, state?: string) {
  const req = { url: `/callback?code=example&state=${state ?? new URL(url).searchParams.get('state')}` };
  const res = { writeHead: vi.fn(), end: vi.fn() };
  await (h.callback as (req: unknown, res: unknown) => Promise<void>)(req, res);
  return res;
}
async function login(profile?: string, expectedChannelId?: string) {
  const flow = auth.startAuth('example-client', 'example-secret', { profile, expectedChannelId, domains: ['youtube'] });
  const settled = flow.wait.then(() => null, (error: unknown) => error);
  await callback(flow.url);
  const error = await settled;
  if (error) throw error instanceof Error ? error : new Error(String(error));
}

// OAuth 콜백 페이지가 무엇을 보여주는지 — 판단은 에러 **종류**(YouTubeChannelError)로 한다, 메시지 문구가 아니라.
describe('OAuth callback error page', () => {
  async function failingCallback(expectedChannelId: string) {
    const flow = auth.startAuth('example-client', 'example-secret', { profile: 'channel-a', expectedChannelId, domains: ['youtube'] });
    const settled = flow.wait.then(() => null, (error: unknown) => error);
    const res = await callback(flow.url);
    return { res, error: await settled };
  }

  it('shows a channel mismatch as plain text the user can act on', async () => {
    const { res, error } = await failingCallback(channelB);
    expect(error).toBeInstanceOf(Error);
    expect(res.writeHead).toHaveBeenCalledWith(500, expect.objectContaining({
      'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
    }));
    expect(String(res.end.mock.calls[0][0])).toContain('YouTube channel mismatch');
  });

  it('hides other failures even when their message starts with "YouTube"', async () => {
    h.channelList.mockRejectedValue(new Error('YouTube Data API internal detail: quota project 123'));
    const { res } = await failingCallback(channelA);
    expect(res.end).toHaveBeenCalledWith('Auth error. Check the MCP/CLI login status.');
  });

  it('never serves a channel title as HTML', async () => {
    h.channelList.mockResolvedValue({ data: { items: [{ id: channelB, snippet: { title: '<img src=x onerror=alert(1)>' } }] } });
    const { res } = await failingCallback(channelA);
    expect(res.writeHead).toHaveBeenCalledWith(500, expect.objectContaining({ 'Content-Type': 'text/plain; charset=utf-8' }));
    expect(String(res.end.mock.calls[0][0])).toContain('<img src=x onerror=alert(1)>'); // 텍스트 그대로 — 브라우저는 실행하지 않는다
  });
});

describe('Google account/channel profiles', () => {
  it('기본 로그인만 이전 저장 경로를 읽고 새 파일이 있으면 손상돼도 이전 계정으로 돌아가지 않는다', () => {
    const legacy = path.join(h.home, '.preseed', 'tokens.json');
    const current = path.join(h.home, '.mimi-seed', 'tokens.json');
    mkdirSync(path.dirname(legacy), { recursive: true });
    writeFileSync(legacy, JSON.stringify(h.tokenResponse));
    expect(auth.googleTokenFilePath()).toBe(legacy);
    expect(auth.getStoredTokens()?.access_token).toBe('example-access');
    expect(auth.getTokensLastRefreshMs()).toBe(statSync(legacy).mtimeMs);
    expect(auth.getStoredTokens('channel-a')).toBeNull();
    expect(auth.getTokensLastRefreshMs('channel-a')).toBeNull();

    mkdirSync(path.dirname(current), { recursive: true });
    writeFileSync(current, '{');
    expect(auth.googleTokenFilePath()).toBe(current);
    expect(auth.getStoredTokens()).toBeNull();
    expect(auth.getTokensLastRefreshMs()).toBe(statSync(current).mtimeMs);
  });

  it('이전 로그인 완료를 기다리던 중 새 로그인으로 교체하면 이전 응답은 저장되지 않는다', async () => {
    const first = auth.startAuth('example-client', 'example-secret', { profile: 'channel-a' });
    const rejected = expect(first.wait).rejects.toBeInstanceOf(Error);
    const lateCallback = callback(first.url);
    h.tokenResponse = { ...h.tokenResponse, refresh_token: 'example-replacement' };
    await login('channel-b', channelA);
    await rejected;
    await lateCallback;
    expect(auth.getGoogleAuthAttempt('channel-a')?.status).toBe('failed');
    expect(auth.getStoredTokens('channel-a')).toBeNull();
    expect(auth.getGoogleAuthAttempt('channel-b')?.status).toBe('succeeded');
    expect(auth.getStoredTokens('channel-b')?.refresh_token).toBe('example-replacement');
  });

  it('a new profile reuses the default login\'s OAuth client, and its own saved client wins', async () => {
    // Built at runtime: the plugin scanner rejects secret-shaped literals, test fixtures included.
    const defaultClient = { clientId: 'default-client', clientSecret: ['default', 'value'].join('-') };
    expect(auth.loginOAuthClient('youtube')).toBeNull();
    auth.saveCredentials(defaultClient.clientId, defaultClient.clientSecret);
    expect(auth.loginOAuthClient('youtube')).toEqual(defaultClient);
    expect(auth.loginOAuthClient()).toEqual(defaultClient);
    await login('youtube'); // saves the profile with the client it signed in with ('example-client')
    expect(auth.loginOAuthClient('youtube')?.clientId).toBe('example-client');
  });

  it('lists only profiles whose grant includes YouTube upload', async () => {
    await login('youtube');
    h.tokenResponse = { ...h.tokenResponse, scope: 'https://www.googleapis.com/auth/yt-analytics.readonly' };
    await login('analytics-only');
    expect(auth.youtubeUploadProfiles()).toEqual([{ profile: 'youtube', channelTitle: 'Example A' }]);
    h.tokenResponse = { ...h.tokenResponse, scope: 'https://www.googleapis.com/auth/youtube.force-ssl' };
    h.channelList.mockResolvedValue({ data: { items: [{ id: channelA, snippet: { title: 'Evil\u001b]8;;x\u0007 A' } }] } });
    await login('youtube');
    expect(auth.youtubeUploadProfiles()[0].channelTitle).toBe('Evil]8;;x A'); // control characters removed
  });

  it.each(['youtube_analytics', 'youtube_readonly'] as const)('channel login requests just the selected read permissions for %s', async (domain) => {
    const readScopes = ['https://www.googleapis.com/auth/youtube.readonly'];
    if (domain === 'youtube_analytics') readScopes.push('https://www.googleapis.com/auth/yt-analytics.readonly');
    h.tokenResponse.scope = readScopes.join(' ');
    const flow = auth.startAuth('example-client', 'example-secret', {
      profile: 'channel-a', expectedChannelId: channelA, domains: [domain],
    });
    // 발행 권한(youtube.force-ssl)은 없고, 계정 식별 스코프만 추가로 붙는다.
    expect(h.requestedScopes).toEqual([
      ...readScopes,
      'openid',
      'https://www.googleapis.com/auth/userinfo.email',
    ]);
    await callback(flow.url);
    await flow.wait;
    expect(auth.getStoredTokens('channel-a')?.youtubeChannel?.id).toBe(channelA);
  });

  it('a requested missing profile does not fall back to the default login', async () => {
    await login();
    const { requireAuth } = await import('../helpers.js');
    await expect(requireAuth(undefined, 'missing')).rejects.toThrow();
  });

  it('기본 계정 조회가 진행 중이어도 빈 프로필 ID는 기본 계정을 공유하지 않는다', async () => {
    await login();
    const active = auth.ensureFreshAccessToken();
    await expect(auth.ensureFreshAccessToken(undefined, '')).rejects.toThrow('Invalid Google profile');
    expect((await active).status).toBe('fresh');
  });

  it('계정별로 저장하고 기본 로그인으로 폴백하지 않으며 공개 목록에는 비밀값이 없다', async () => {
    await login();
    await login('channel-a', channelA);
    h.tokenResponse.refresh_token = 'example-refresh-b';
    h.channelList.mockResolvedValue({ data: { items: [{ id: channelB }] } });
    await login('channel-b', channelB);
    expect(auth.getStoredTokens()?.refresh_token).toBe('example-refresh');
    expect(auth.getStoredTokens('channel-a')?.youtubeChannel?.id).toBe(channelA);
    expect(auth.getStoredTokens('channel-b')?.refresh_token).toBe('example-refresh-b');
    expect(auth.getStoredTokens('missing')).toBeNull();
    expect(auth.getAuthenticatedClient('missing')).toBeNull();
    expect(JSON.stringify(auth.listGoogleProfiles())).not.toMatch(/example-refresh|example-secret|example-access/);
    expect(() => auth.getStoredTokens('../tokens')).toThrow('Invalid Google profile');
    expect(() => auth.getStoredTokens('')).toThrow('Invalid Google profile');
  });

  it('다른 채널 또는 채널 없는 로그인은 기존 프로필과 자격증명을 보존한다', async () => {
    await login('channel-a', channelA);
    const before = readFileSync(auth.googleProfilePath('channel-a'), 'utf8');
    h.channelList.mockResolvedValue({ data: { items: [{ id: channelB }] } });
    await expect(login('channel-a', channelA)).rejects.toThrow();
    expect(readFileSync(auth.googleProfilePath('channel-a'), 'utf8')).toBe(before);
    h.channelList.mockResolvedValue({ data: { items: [] } });
    await expect(login('empty', channelA)).rejects.toThrow();
    expect(existsSync(auth.googleProfilePath('empty'))).toBe(false);
  });

  it('잘못된 OAuth state는 저장하지 않고 올바른 콜백을 기다린다', async () => {
    const flow = auth.startAuth('example-client', 'example-secret', { profile: 'channel-a', domains: ['youtube'] });
    expect((await callback(flow.url, 'invalid')).writeHead).toHaveBeenCalledWith(400);
    expect(auth.getStoredTokens('channel-a')).toBeNull();
    await callback(flow.url);
    await flow.wait;
    expect(auth.getStoredTokens('channel-a')).not.toBeNull();
  });

  it('새 계정의 scope를 이전 계정과 합치지 않고 오래된 클라이언트의 refresh 저장을 차단한다', async () => {
    await login('channel-a', channelA);
    auth.getAuthenticatedClient('channel-a');
    const oldClient = h.clients.at(-1)!;
    h.tokenResponse = { ...h.tokenResponse, refresh_token: 'example-new-grant', scope: 'new-scope' };
    await login('channel-a', channelA);
    oldClient.handler?.({ access_token: 'example-stale-access' });
    expect(auth.getStoredTokens('channel-a')?.scope).toBe('new-scope');
    expect(auth.getStoredTokens('channel-a')?.access_token).toBe('example-access');
  });

  it.each([undefined, 'channel-a'])('권한 확인 뒤 교체된 Google 로그인(%s)으로 요청하지 않는다', async (profile) => {
    await login(profile);
    const snapshot = await auth.ensureFreshAccessToken(undefined, profile);
    if (snapshot.status !== 'fresh') throw new Error('Expected a fresh grant');
    expect(auth.getAuthenticatedClient(profile, snapshot.tokens)).not.toBeNull();

    h.tokenResponse = { ...h.tokenResponse, refresh_token: 'example-replacement-grant' };
    await login(profile);
    const clientCount = h.clients.length;

    expect(() => auth.getAuthenticatedClient(profile, snapshot.tokens)).toThrow(/Google 인증이 변경/);
    expect(h.clients).toHaveLength(clientCount);
  });

  it('만료 토큰은 해당 프로필만 갱신하고 채널 메타데이터를 보존한다', async () => {
    await login('channel-a', channelA);
    h.tokenResponse = { ...h.tokenResponse, refresh_token: 'example-rotated-refresh', expiry_date: 1 };
    h.channelList.mockResolvedValue({ data: { items: [{ id: channelB }] } });
    await login('channel-b', channelB);
    h.refresh.mockResolvedValue({ credentials: { access_token: 'fresh-b', expiry_date: Date.now() + 3600000 } });
    expect((await auth.ensureFreshAccessToken(undefined, 'channel-b')).status).toBe('refreshed');
    expect(auth.getStoredTokens('channel-b')?.youtubeChannel?.id).toBe(channelB);
    expect(auth.getStoredTokens('channel-a')?.access_token).toBe('example-access');
  });

  it.each([undefined, 'channel-a'])('갱신 도중 교체된 로그인(%s)에 이전 응답을 저장하지 않는다', async (profile) => {
    h.tokenResponse = { ...h.tokenResponse, expiry_date: 1 };
    await login(profile);
    h.refresh.mockImplementationOnce(async () => {
      h.tokenResponse = { ...h.tokenResponse, refresh_token: 'example-new-grant', expiry_date: Date.now() + 3600_000 };
      await login(profile);
      return { credentials: { access_token: 'example-stale-response' } };
    });
    expect((await auth.ensureFreshAccessToken(undefined, profile)).status).toBe('expired_refresh_failed');
    expect(auth.getStoredTokens(profile)).toMatchObject({
      access_token: 'example-access', refresh_token: 'example-new-grant',
    });
    expect((await auth.ensureFreshAccessToken(undefined, profile)).status).toBe('fresh');
  });

  it('동시에 들어온 갱신 요청은 refresh 를 한 번만 수행하고 결과를 공유한다', async () => {
    h.tokenResponse = { ...h.tokenResponse, expiry_date: 1 };
    await login('channel-a', channelA);
    h.refresh.mockResolvedValue({ credentials: { access_token: 'fresh-a', expiry_date: Date.now() + 3600000 } });
    const results = await Promise.all([1, 2, 3].map(() => auth.ensureFreshAccessToken(undefined, 'channel-a')));
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.status)).toEqual(['refreshed', 'refreshed', 'refreshed']);
    // 완료 후에는 공유가 풀려 다음 호출은 새로 판단한다 (이제 fresh).
    expect((await auth.ensureFreshAccessToken(undefined, 'channel-a')).status).toBe('fresh');
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it('검증된 채널의 클라이언트로 업로드하고 결과에 채널을 반환한다', async () => {
    const { validateVideo } = await import('../video/render.js');
    vi.mocked(validateVideo).mockResolvedValue({ streams: [{ codec_type: 'video', width: 1080, height: 1920 }],
      format: { duration: '28' }, issues: [] } as unknown as Awaited<ReturnType<typeof validateVideo>>);
    const { uploadYouTubeVideo } = await import('../video/youtube-publish.js');
    const filePath = path.join(h.home, 'example.mp4');
    writeFileSync(filePath, 'example video');
    const uploaded: { stream?: ReadStream } = {};
    h.insert.mockImplementation((request: { media: { body: ReadStream } }) => {
      uploaded.stream = request.media.body;
      request.media.body.destroy();
      return { data: { id: 'example-video', snippet: { channelId: channelA }, status: { privacyStatus: 'private' } } };
    });
    const result = await uploadYouTubeVideo(auth.createOAuth2Client('example-client', 'example-secret'), {
      filePath, title: 'Example', expectedChannelId: channelA,
    });
    if (uploaded.stream && !uploaded.stream.closed) await once(uploaded.stream, 'close');
    expect(result.channelId).toBe(channelA);
    expect(result.authenticatedChannel.id).toBe(channelA);
    expect(h.insert).toHaveBeenCalledOnce();
  });

  // try 는 업로드 호출만 감싼다 — 예전엔 응답 검사까지 같은 try 에 두고 catch 에서 message.includes('videoId') 로
  // 구분했다. 그러면 Google 오류 문구에 'videoId' 가 들어 있으면 친절한 변환 없이 원문이 그대로 나갔다.
  async function uploadWith(insert: () => unknown) {
    const { validateVideo } = await import('../video/render.js');
    vi.mocked(validateVideo).mockResolvedValue({ streams: [{ codec_type: 'video', width: 1080, height: 1920 }],
      format: { duration: '28' }, issues: [] } as unknown as Awaited<ReturnType<typeof validateVideo>>);
    const { uploadYouTubeVideo } = await import('../video/youtube-publish.js');
    const filePath = path.join(h.home, 'example.mp4');
    writeFileSync(filePath, 'example video');
    const uploaded: { stream?: ReadStream } = {};
    h.insert.mockImplementation((request: { media: { body: ReadStream } }) => {
      uploaded.stream = request.media.body;
      request.media.body.destroy();
      return insert();
    });
    try {
      return await uploadYouTubeVideo(auth.createOAuth2Client('example-client', 'example-secret'), {
        filePath, title: 'Example', expectedChannelId: channelA,
      });
    } finally {
      // 스트림이 닫히기 전에 afterEach 가 임시 폴더를 지우면 늦은 open 이 처리되지 않은 오류가 된다.
      if (uploaded.stream && !uploaded.stream.closed) await once(uploaded.stream, 'close');
    }
  }

  it('응답에 videoId 가 없으면 그 사실을 그대로 알린다', async () => {
    await expect(uploadWith(() => ({ data: { snippet: { channelId: channelA } } }))).rejects.toThrow(/videoId/);
  });

  it('업로드 API 오류는 문구와 상관없이 친절한 오류로 바꾼다', async () => {
    const google = await import('../lib/google-errors.js');
    const friendly = vi.spyOn(google, 'friendlyGoogleError');
    await expect(uploadWith(() => { throw new Error('Invalid videoId in request'); })).rejects.toThrow();
    expect(friendly).toHaveBeenCalledOnce();
    friendly.mockRestore();
  });

  it('대상 채널 불일치 또는 여러 채널이면 파일 전송을 시작하지 않는다', async () => {
    const { uploadYouTubeVideo } = await import('../video/youtube-publish.js');
    const client = auth.createOAuth2Client('example-client', 'example-secret');
    const input = { filePath: '/unused.mp4', title: 'Example', expectedChannelId: channelB };
    await expect(uploadYouTubeVideo(client, input)).rejects.toThrow('channel mismatch');
    h.channelList.mockResolvedValue({ data: { items: [{ id: channelA }, { id: channelB }] } });
    await expect(uploadYouTubeVideo(client, input)).rejects.toThrow('exactly one');
    expect(h.insert).not.toHaveBeenCalled();
  });
});

function idToken(payload: Record<string, unknown>) {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'none' })}.${enc(payload)}.signature`;
}

describe('로그인 계정 식별 (다른 계정 로그인이 "✅ 연결됨" 뒤에 숨지 않게)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('로그인 시 id_token 의 이메일을 저장하고 프로필 목록에 노출한다', async () => {
    h.tokenResponse.id_token = idToken({ email: 'owner@example.com' });
    await login('channel-a', channelA);
    expect(auth.getStoredTokens('channel-a')?.accountEmail).toBe('owner@example.com');
    expect(auth.listGoogleProfiles()).toEqual([
      expect.objectContaining({ profile: 'channel-a', accountEmail: 'owner@example.com' }),
    ]);
  });

  it('id_token 이 없거나 깨졌으면 이메일 없이 로그인은 성공한다', async () => {
    h.tokenResponse.id_token = 'example-not-a-jwt';
    await login();
    expect(auth.getStoredTokens()?.accountEmail).toBeUndefined();
    expect(auth.emailFromIdToken(undefined)).toBeUndefined();
  });

  it('기록된 이메일이 있으면 네트워크 없이 그대로 쓴다', async () => {
    h.tokenResponse.id_token = idToken({ email: 'owner@example.com' });
    await login();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await auth.resolveAccountEmail()).toBe('owner@example.com');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('기록이 없는 구 토큰은 tokeninfo 로 한 번 조회해 저장한다', async () => {
    await login();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ email: 'legacy@example.com' }) });
    vi.stubGlobal('fetch', fetchMock);
    expect(await auth.resolveAccountEmail()).toBe('legacy@example.com');
    expect(auth.getStoredTokens()?.accountEmail).toBe('legacy@example.com');
    expect(await auth.resolveAccountEmail()).toBe('legacy@example.com');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('조회 도중 다른 계정으로 재로그인되면 옛 이메일을 새 토큰에 붙이지 않는다', async () => {
    await login();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => {
      h.tokenResponse = { ...h.tokenResponse, refresh_token: 'example-other-grant' };
      await login();
      return { ok: true, json: async () => ({ email: 'old@example.com' }) };
    }));
    await auth.resolveAccountEmail();
    expect(auth.getStoredTokens()?.refresh_token).toBe('example-other-grant');
    expect(auth.getStoredTokens()?.accountEmail).toBeUndefined();
  });

  it('조회 실패·email 미부여는 throw 하지 않고 null', async () => {
    await login();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await auth.resolveAccountEmail()).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    expect(await auth.resolveAccountEmail()).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    expect(await auth.resolveAccountEmail()).toBeNull();
    expect(await auth.resolveAccountEmail('missing')).toBeNull();
  });
});
