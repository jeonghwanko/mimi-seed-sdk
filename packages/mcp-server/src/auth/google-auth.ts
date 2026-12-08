import { PROFILE_ID } from '#core/project-accounts.js';
import { google } from '../lib/googleapis-lite.js';
import http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { CodeChallengeMethod } from 'google-auth-library';
import { verifyYouTubeChannel, YOUTUBE_CHANNEL_ID, YouTubeChannelError } from './youtube-channel.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getMcpOAuthClient } from './constants.js';
import { jsonFileProblem } from '../lib/json-file.js';
import { AuthError, authText, classifyError, type AuthErrorPayload } from './errors.js';

// 스코프 목록의 SSOT 는 scopes.ts (도메인 → 스코프 매핑). 여기서는 로그인 요청 조립만 한다.
import { LOGIN_DOMAIN_IDS, scopesForDomains, summarizeGrantedDomains, IDENTITY_SCOPES, type AuthDomainId } from './scopes.js';
import { writeCredentialJson } from '#core/atomic-write.js';
import { fetchWithTimeout } from '../lib/http.js';
import { catalog } from '#core/lang.js';
import { readCredentialFileSync } from '#core/credential-read.js';

const M = catalog(
  { changed: '요청을 준비하는 동안 Google 인증이 변경됐습니다. 같은 프로필로 다시 시도하세요.' },
  { changed: 'Google authentication changed while the request was being prepared. Try again with the same profile.' },
);

export type { AuthDomainId } from './scopes.js';

// Primary config dir. Legacy `~/.preseed` is read as a fallback during the
// rebrand so existing auth sessions don't force a re-login; new writes go to
// the new dir.
const TOKEN_DIR = path.join(os.homedir(), '.mimi-seed');
const LEGACY_TOKEN_DIR = path.join(os.homedir(), '.preseed');
const TOKEN_PATH = path.join(TOKEN_DIR, 'tokens.json');
const LEGACY_TOKEN_PATH = path.join(LEGACY_TOKEN_DIR, 'tokens.json');
const CREDENTIALS_PATH = path.join(TOKEN_DIR, 'credentials.json');

export const GOOGLE_PROFILE_ID = PROFILE_ID;
export function googleProfilePath(profile: string): string {
  if (!GOOGLE_PROFILE_ID.test(profile)) throw new Error('Invalid Google profile ID: use lowercase letters, digits, _ or - (1–64 characters).');
  return path.join(TOKEN_DIR, 'google-profiles', `${profile}.json`);
}

type OAuthCredentials = { clientId: string; clientSecret: string };
type GoogleProfile = { credentials: OAuthCredentials; tokens: StoredTokens };
function readProfile(profile: string): GoogleProfile | null {
  const file = googleProfilePath(profile);
  try { return JSON.parse(readCredentialFileSync(file)) as GoogleProfile; } catch { return null; } // 깨진 프로필은 '로그인 안 됨' — ensureFreshAccessToken 이 jsonFileProblem 으로 원인을 따로 알린다
}

/** Only safe metadata; never return tokens or OAuth client secrets to MCP callers. */
export function listGoogleProfiles() {
  const dir = path.join(TOKEN_DIR, 'google-profiles');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((file) => file.endsWith('.json') && GOOGLE_PROFILE_ID.test(file.slice(0, -5)))
    .sort().map((file) => {
      const profile = file.slice(0, -5);
      const tokens = readProfile(profile)?.tokens;
      return {
        profile,
        connected: !!tokens?.refresh_token,
        accountEmail: tokens?.accountEmail ?? null,
        youtubeChannel: tokens?.youtubeChannel ?? null,
      };
    });
}

export interface StoredTokens {
  youtubeChannel?: { id: string; title: string };
  access_token: string;
  refresh_token: string;
  token_type: string;
  expiry_date: number;
  /** 공백 구분 부여 스코프. 신규 도구(GA4 등) pre-flight 스코프 검사에 사용. 구 토큰은 undefined. */
  scope?: string;
  /**
   * 이 토큰이 속한 Google 계정 이메일. 로그인 시 id_token 에서 기록하고, 기록 전 토큰은
   * resolveAccountEmail() 이 tokeninfo 로 한 번 채운다. 표시·오류 안내용이며 인가 판단에 쓰지 않는다.
   */
  accountEmail?: string;
}

/**
 * id_token(JWT) payload 의 email. 토큰 엔드포인트가 TLS 로 직접 준 값이라 서명 검증 없이
 * 표시용으로만 읽는다. 형식이 다르거나 email 이 없으면 undefined.
 */
export function emailFromIdToken(idToken: string | null | undefined): string | undefined {
  const payload = idToken?.split('.')[1];
  if (!payload) return undefined;
  try {
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as { email?: unknown };
    return typeof json.email === 'string' && json.email ? json.email : undefined;
  } catch {
    // 표시용 email 일 뿐 — 형식이 다른 id_token 은 '모름'으로 둔다
    return undefined;
  }
}

export function getStoredCredentials(profile?: string): { clientId: string; clientSecret: string } | null {
  if (profile !== undefined) return readProfile(profile)?.credentials ?? null;
  if (!fs.existsSync(CREDENTIALS_PATH)) return null;
  try {
    const data = JSON.parse(readCredentialFileSync(CREDENTIALS_PATH));
    return { clientId: data.clientId, clientSecret: data.clientSecret };
  } catch {
    // 읽을 수 없으면 '미설정' — 깨진 파일은 mimi_seed_status 가 json-file 로 따로 보고한다
    return null;
  }
}

/**
 * The OAuth client for starting a login. A profile's own saved client wins. A profile that has never signed in falls
 * back to the default login's client: it is the same desktop app, just another Google account. Without this, the
 * first sign-in of a new profile (e.g. a separate YouTube channel) demanded the client environment variables again.
 */
export function loginOAuthClient(profile?: string): { clientId: string; clientSecret: string } | null {
  return getStoredCredentials(profile) ?? (profile !== undefined ? getStoredCredentials() : null);
}

/** Google profiles whose stored grant includes YouTube upload (`youtube` domain). Safe metadata only. */
export function youtubeUploadProfiles(): Array<{ profile: string; channelTitle: string | null }> {
  return listGoogleProfiles()
    .filter(({ profile, connected }) =>
      connected && summarizeGrantedDomains(readProfile(profile)?.tokens?.scope).granted.includes('youtube'))
    // The title is channel-owner input: drop control characters before it reaches a terminal or an agent.
    .map(({ profile, youtubeChannel }) => ({
      profile,
      channelTitle: youtubeChannel?.title ? youtubeChannel.title.replace(/\p{Cc}/gu, '').slice(0, 60) || null : null,
    }));
}

export function saveCredentials(clientId: string, clientSecret: string) {
  writeCredentialJson(CREDENTIALS_PATH, { clientId, clientSecret });
}

/** getStoredTokens 가 읽는 파일 — 프로필이면 그 파일, 아니면 tokens.json (없으면 레거시 경로). */
export function googleTokenFilePath(profile?: string): string {
  if (profile !== undefined) return googleProfilePath(profile);
  return !fs.existsSync(TOKEN_PATH) && fs.existsSync(LEGACY_TOKEN_PATH) ? LEGACY_TOKEN_PATH : TOKEN_PATH;
}

export function getStoredTokens(profile?: string): StoredTokens | null {
  if (profile !== undefined) return readProfile(profile)?.tokens ?? null;
  // Prefer new dir; fall back to legacy ~/.preseed during the rebrand window.
  const pathToRead = fs.existsSync(TOKEN_PATH)
    ? TOKEN_PATH
    : fs.existsSync(LEGACY_TOKEN_PATH)
      ? LEGACY_TOKEN_PATH
      : null;
  if (!pathToRead) return null;
  try {
    return JSON.parse(readCredentialFileSync(pathToRead));
  } catch {
    // 깨진 토큰은 '로그인 안 됨' — ensureFreshAccessToken 이 jsonFileProblem 으로 원인을 따로 알린다
    return null;
  }
}

/**
 * tokens.json mtime — 마지막 refresh 시각의 근사값.
 * (saveTokens 가 매번 writeFileSync 으로 갱신하므로 mtime ≈ 마지막 갱신/저장.)
 * Google refresh_token 은 7일(미인증 앱) ~ 6개월(인증 앱) 미사용 시 revoke 됨.
 * auth_status 응답 enrichment 에 사용.
 */
export function getTokensLastRefreshMs(profile?: string): number | null {
  if (profile !== undefined) {
    const file = googleProfilePath(profile);
    try { return fs.statSync(file).mtimeMs; } catch { return null; } // 파일이 없으면 갱신 시각도 없다 — auth_status 표시용 부가 정보
  }
  const pathToRead = fs.existsSync(TOKEN_PATH)
    ? TOKEN_PATH
    : fs.existsSync(LEGACY_TOKEN_PATH)
      ? LEGACY_TOKEN_PATH
      : null;
  if (!pathToRead) return null;
  try {
    return fs.statSync(pathToRead).mtimeMs;
  } catch {
    // 파일이 없으면 갱신 시각도 없다 — auth_status 표시용 부가 정보
    return null;
  }
}

// 원자적 교체가 특히 중요한 지점 — 이 함수는 access_token 만료 5분 전마다 다시 불리고,
// MCP 서버 인스턴스 여러 개와 CLI 가 같은 tokens.json 을 동시에 노린다.
function saveTokens(tokens: StoredTokens, profile?: string, credentials?: OAuthCredentials) {
  if (profile !== undefined) {
    const creds = credentials ?? getStoredCredentials(profile);
    if (!creds) throw new Error(`Missing OAuth credentials for profile ${profile}. Sign in again.`);
    // Client credentials and tokens belong to one grant and commit together.
    writeCredentialJson(googleProfilePath(profile), { credentials: creds, tokens });
  } else {
    if (credentials) saveCredentials(credentials.clientId, credentials.clientSecret);
    writeCredentialJson(TOKEN_PATH, tokens);
  }
}

/** OAuth 루프백 콜백. redirect URI 는 Google 콘솔에 등록된 값이라 호스트명을 바꾸면 안 된다. */
export const OAUTH_CALLBACK_PORT = 9876;
export const OAUTH_REDIRECT_URI = `http://localhost:${OAUTH_CALLBACK_PORT}/callback`;
/** `localhost` 가 풀릴 수 있는 두 루프백 주소 — 외부 인터페이스에는 열지 않는다. */
export const OAUTH_CALLBACK_HOSTS = ['127.0.0.1', '::1'] as const;
/** ::1 을 못 여는 머신(IPv6 비활성)에서 나는 에러 — 무시하고 127.0.0.1 만 쓴다. */
const IPV6_UNAVAILABLE_CODES = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EINVAL']);

/** 콜백 포트가 한 루프백 주소에서 점유됐을 때의 안내 (현재 언어). */
export function callbackPortInUse(host: string, err: Error): AuthErrorPayload {
  const address = host.includes(':') ? `[${host}]:${OAUTH_CALLBACK_PORT}` : `${host}:${OAUTH_CALLBACK_PORT}`;
  return {
    code: 'CALLBACK_PORT_IN_USE',
    ...authText().callbackAddressInUse(address, OAUTH_CALLBACK_PORT),
    retriable: true,
    needsReauth: false,
    cause: err.message,
  };
}

/**
 * PKCE (RFC 7636) verifier/challenge 쌍.
 *
 * 설치형 앱의 client secret 은 사실상 공개값이다 (`mcp-auth-config` 로 누구나 받는다). 그래서 secret 만으로는
 * 인가 코드를 가로챈 쪽 — 같은 머신의 다른 프로세스가 콜백 포트를 먼저 잡거나, 브라우저 기록·확장이 리다이렉트
 * URL 을 본 경우 — 이 토큰을 교환하는 것을 막지 못한다. verifier 는 이 프로세스 메모리에만 있으므로 코드만
 * 가진 쪽은 교환에 실패한다. `generateCodeVerifierAsync()` 는 async 라 동기인 `startAuth` 에 맞지 않아
 * 같은 규칙(43자 base64url verifier, S256)으로 직접 만든다.
 */
export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function createOAuth2Client(clientId: string, clientSecret: string) {
  return new google.auth.OAuth2(clientId, clientSecret, OAUTH_REDIRECT_URI);
}

/**
 * Get authenticated OAuth2 client.
 * Returns null if not authenticated yet.
 */
export function getAuthenticatedClient(profile?: string, expectedTokens?: StoredTokens): ReturnType<typeof createOAuth2Client> | null {
  const grant = profile === undefined ? undefined : readProfile(profile);
  const creds = profile === undefined ? getStoredCredentials() : grant?.credentials;
  const tokens = profile === undefined ? getStoredTokens() : grant?.tokens;
  if (!creds || !tokens) return null;

  // requireAuth가 권한을 확인한 토큰과 실제 요청에 쓰는 토큰이 일치해야 한다.
  if (expectedTokens && (
    tokens.refresh_token !== expectedTokens.refresh_token ||
    tokens.access_token !== expectedTokens.access_token ||
    tokens.scope !== expectedTokens.scope
  )) {
    throw new Error(M().changed);
  }

  const client = createOAuth2Client(creds.clientId, creds.clientSecret);
  client.setCredentials(tokens);

  // Auto-refresh
  client.on('tokens', (newTokens) => {
    const stored = getStoredTokens(profile);
    if (stored && stored.refresh_token === tokens.refresh_token) {
      saveTokens({
        ...stored,
        ...(newTokens.access_token && { access_token: newTokens.access_token }),
        ...(newTokens.refresh_token && { refresh_token: newTokens.refresh_token }),
        ...(newTokens.expiry_date && { expiry_date: newTokens.expiry_date }),
        ...(newTokens.scope && { scope: newTokens.scope }),
      }, profile);
    }
  });

  return client;
}

// 동시 실행 방지용 — 활성 콜백 서버 참조
let cancelActiveAuth: (() => void) | null = null;
const authAttempts = new Map<string, { status: 'pending' | 'succeeded' | 'failed'; expectedChannelId?: string }>();
export function getGoogleAuthAttempt(profile?: string) { return authAttempts.get(profile ?? '') ?? null; }

/**
 * OAuth 플로우 시작.
 * URL과 대기 Promise를 즉시 반환. localhost:9876 콜백 서버는 백그라운드로 실행.
 * 호출자가 URL을 사용자에게 전달하거나 private 브라우저를 직접 연다.
 * `wait` Promise: 토큰 저장 시 resolve, 타임아웃/에러 시 reject.
 * 재호출 시 기존 세션 자동 정리.
 *
 * `domains` 로 권한 도메인 서브셋만 요청할 수 있다 (미지정 시 전체 — 기존 동작).
 * include_granted_scopes 덕에 재로그인은 기존 부여 스코프를 유지한 채 새 스코프만
 * 얹는다(incremental authorization) — 토큰 응답의 scope 필드에도 누적 전체가 온다.
 */
export function startAuth(
  clientId: string,
  clientSecret: string,
  options: { timeoutMs?: number; domains?: readonly AuthDomainId[]; profile?: string; expectedChannelId?: string } = {},
): { url: string; wait: Promise<StoredTokens> } {
  const { profile, expectedChannelId } = options;
  if (profile !== undefined) googleProfilePath(profile);
  if (expectedChannelId !== undefined && (!profile || !YOUTUBE_CHANNEL_ID.test(expectedChannelId))) {
    throw new Error('expectedChannelId requires a named profile and a valid YouTube channel ID.');
  }
  if (cancelActiveAuth) cancelActiveAuth();
  const attempt = { status: 'pending' as 'pending' | 'succeeded' | 'failed', expectedChannelId };
  authAttempts.set(profile ?? '', attempt);

  const oauth2Client = createOAuth2Client(clientId, clientSecret);
  const selected = options.domains?.length ? options.domains : LOGIN_DOMAIN_IDS;
  const needsYouTubeDomain = expectedChannelId && !selected.some((id) => id === 'youtube' || id === 'youtube_readonly' || id === 'youtube_analytics');
  const requestedScopes = [...new Set([
    ...scopesForDomains(needsYouTubeDomain ? [...new Set([...selected, 'youtube'] as AuthDomainId[])] : selected),
    ...IDENTITY_SCOPES,
  ])];
  const state = randomUUID();
  const { codeVerifier, codeChallenge } = createPkcePair();
  const authUrl = oauth2Client.generateAuthUrl({
    state,
    code_challenge: codeChallenge,
    // 타입은 enum 이지만 값 import 는 기동 비용 때문에 금지 (lib/google-auth-lite.ts) — 런타임 값은 문자열이다.
    code_challenge_method: 'S256' as CodeChallengeMethod,
    access_type: 'offline',
    scope: requestedScopes,
    // Private windows can still share cookies with an already-running private session.
    // Force Google to show the account chooser so an unrelated signed-in account is
    // never selected implicitly.
    prompt: 'consent select_account',
    include_granted_scopes: true,
  });

  let exchanging = false;
  const wait = new Promise<StoredTokens>((resolve, reject) => {
    const rejectAuth = (e: unknown) => {
      attempt.status = 'failed';
      reject(new AuthError(classifyError(e, { phase: 'login' })));
    };
    // 핸들러 전체가 try/catch 로 감싸여 있고 모든 경로가 응답 후 rejectAuth 로 끝난다 —
    // createServer 가 void 를 기대하지만 여기서 새어 나갈 rejection 은 없다.
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    const handler: http.RequestListener = async (req, res) => {
      try {
        const url = new URL(req.url!, `http://localhost:9876`);
        if (url.pathname !== '/callback') {
          res.writeHead(404);
          res.end();
          return;
        }
        if (url.searchParams.get('state') !== state) {
          res.writeHead(400);
          res.end('Invalid OAuth state');
          return;
        }
        // Google이 동의 거부 시 ?error=access_denied 로 콜백
        const errParam = url.searchParams.get('error');
        if (errParam) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Google authentication was denied.');
          try { server.close(); } catch { /* noop */ }
          rejectAuth(new Error(errParam));
          return;
        }
        const code = url.searchParams.get('code');
        if (!code) {
          res.writeHead(400);
          res.end('No code');
          return;
        }
        if (attempt.status !== 'pending' || exchanging) {
          res.writeHead(409);
          res.end('Login is no longer accepting callbacks.');
          return;
        }
        exchanging = true;
        let tokenResponse;
        try {
          tokenResponse = await oauth2Client.getToken({ code, codeVerifier });
        } catch (e) {
          res.writeHead(500);
          res.end('Code exchange failed');
          try { server.close(); } catch { /* noop */ }
          rejectAuth(e);
          return;
        }
        const tokens = tokenResponse.tokens;
        if (!tokens.access_token || !tokens.refresh_token) {
          res.writeHead(500);
          res.end('Token response invalid');
          try { server.close(); } catch { /* noop */ }
          attempt.status = 'failed';
          reject(new AuthError({
            code: 'TOKEN_RESPONSE_INVALID',
            ...authText().tokenResponseInvalid,
            retriable: true,
            needsReauth: true,
            cause: JSON.stringify({ has_access: !!tokens.access_token, has_refresh: !!tokens.refresh_token }),
          }));
          return;
        }
        oauth2Client.setCredentials(tokens);
        const youtubeChannel = (expectedChannelId || (profile && requestedScopes.some((scope) => scope.includes('/auth/youtube') || scope.includes('/auth/yt-analytics'))))
          ? await verifyYouTubeChannel(oauth2Client, expectedChannelId) : undefined;
        // A fresh login may be another Google account. Never union its scopes with
        // the previous account's grant; Google's response is authoritative.
        const stored: StoredTokens = {
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          token_type: tokens.token_type ?? 'Bearer',
          expiry_date: tokens.expiry_date ?? Date.now() + 3600_000,
          scope: tokens.scope ?? requestedScopes.join(' '),
          ...(youtubeChannel && { youtubeChannel }),
        };
        const accountEmail = emailFromIdToken(tokens.id_token);
        if (accountEmail) stored.accountEmail = accountEmail;
        if (attempt.status !== 'pending') throw new Error('Login cancelled or timed out; credentials were not saved.');
        saveTokens(stored, profile, { clientId, clientSecret });

        const page = authText().callbackPage;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <html lang="${page.lang}"><body style="font-family:system-ui;display:flex;justify-content:center;align-items:center;height:100vh;margin:0">
            <div style="text-align:center">
              <h1>${page.title}</h1>
              <p>${page.body}</p>
            </div>
          </body></html>
        `);

        server.close();
        attempt.status = 'succeeded';
        resolve(stored);
      } catch (err) {
        try {
          // 사용자가 고칠 수 있는 채널 검증 실패만 그대로 보여주고, 나머지는 일반 문구로 가린다 — 판단은 문구가 아니라
          // 에러 종류로 한다. 메시지에는 채널 제목(사용자 입력)이 들어가므로 text/plain + nosniff 로 HTML 해석을 막는다.
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
          res.end(err instanceof YouTubeChannelError ? err.message : 'Auth error. Check the MCP/CLI login status.');
        } catch { /* noop — already responded */ }
        try { server.close(); } catch { /* noop */ }
        rejectAuth(err);
      }
    };

    // 루프백에만 묶는다. 예전엔 listen(9876) 이 모든 인터페이스(::)에 열려서 같은 네트워크의
    // 다른 기기가 콜백 포트에 닿을 수 있었다. redirect URI 가 `http://localhost:9876` 이고
    // 브라우저는 localhost 를 ::1 로 먼저 풀 수도, 127.0.0.1 로 풀 수도 있으므로 둘 다 연다.
    const httpServers = OAUTH_CALLBACK_HOSTS.map(() => http.createServer(handler));
    const server = {
      close() {
        for (const s of httpServers) {
          try { s.close(); } catch { /* noop */ }
        }
      },
      get listening() {
        return httpServers.some((s) => s.listening);
      },
    };

    cancelActiveAuth = () => {
      if (attempt.status !== 'pending') return;
      try { server.close(); } catch { /* noop */ }
      rejectAuth(new Error('Login replaced by a new authentication request.'));
    };

    httpServers.forEach((s, i) => {
      const host = OAUTH_CALLBACK_HOSTS[i];
      s.on('error', (err: NodeJS.ErrnoException) => {
        // IPv6 가 꺼진 머신에는 ::1 이 없다 — 그럴 땐 127.0.0.1 하나로 충분하다.
        if (host === '::1' && IPV6_UNAVAILABLE_CODES.has(err.code ?? '')) return;
        server.close();
        if (err.code === 'EADDRINUSE') {
          // 한 주소만 점유돼도 실패시킨다 — 그 주소로 풀리는 브라우저의 콜백(= 인가 코드)이
          // 다른 프로세스로 가기 때문이다. 대신 어느 주소인지와 할 일을 분명히 알린다.
          attempt.status = 'failed';
          reject(new AuthError(callbackPortInUse(host, err)));
          return;
        }
        rejectAuth(err);
      });
      s.listen(OAUTH_CALLBACK_PORT, host);
    });

    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
    setTimeout(() => {
      if (server.listening) {
        try { server.close(); } catch { /* noop */ }
        rejectAuth(new Error(`Auth timeout (${Math.round(timeoutMs / 1000)}s).`));
      }
    }, timeoutMs).unref();
  });

  return { url: authUrl, wait };
}

export type RefreshStatus =
  | { status: 'fresh'; tokens: StoredTokens; msUntilExpiry: number }
  | { status: 'refreshed'; tokens: StoredTokens; msUntilExpiry: number }
  | { status: 'expired_refresh_failed'; tokens: StoredTokens; error: AuthErrorPayload }
  | { status: 'unauthenticated'; error: AuthErrorPayload };

/**
 * 저장된 access_token이 만료/곧만료면 refresh_token으로 silent 갱신 시도.
 * - 갱신 성공 시 tokens.json 업데이트
 * - refresh_token 자체가 invalid한 경우 'expired_refresh_failed' 반환
 * - 토큰 자체가 없으면 'unauthenticated'
 *
 * MCP 도구와 CLI 양쪽에서 공유.
 */
/**
 * 사전 갱신 마진. 기존 60_000(1분)에서 300_000(5분)으로 상향 — Google OAuth access_token 의
 * 통상 lifetime 이 1h 이므로, 5분 마진으로 매 도구 호출 시 만료 임박 시 사전 갱신해
 * "토큰 만료 → 도구 fail → 재호출" 의 단절 마찰 제거. 5분 마진은 평균 도구 작업 시간을 흡수.
 */
// 같은 프로세스에서 병렬 툴 호출이 동시에 만료 임박을 보면 각자 refresh 하고 tokens.json 을
// 경쟁적으로 덮어썼다. 진행 중인 갱신을 프로필별로 공유해 refresh 를 1회로 합친다.
const inflightRefresh = new Map<string, Promise<RefreshStatus>>();

export function ensureFreshAccessToken(marginMs = 300_000, profile?: string): Promise<RefreshStatus> {
  const key = `${profile ?? ''}\u0000${marginMs}`;
  const running = inflightRefresh.get(key);
  if (running) return running;
  const promise = ensureFreshAccessTokenOnce(marginMs, profile).finally(() => inflightRefresh.delete(key));
  inflightRefresh.set(key, promise);
  return promise;
}

async function ensureFreshAccessTokenOnce(marginMs: number, profile?: string): Promise<RefreshStatus> {
  const grant = profile === undefined ? undefined : readProfile(profile);
  const tokens = profile === undefined ? getStoredTokens() : grant?.tokens;
  if (!tokens) {
    // "토큰 없음"과 "토큰 파일이 깨짐"은 복구 명령은 같아도(재로그인) 원인은 다르다 — 깨졌으면 그렇다고 말한다.
    const file = googleTokenFilePath(profile);
    const problem = jsonFileProblem(file);
    return {
      status: 'unauthenticated',
      error: {
        code: 'UNAUTHENTICATED',
        ...(problem ? authText().tokenFileInvalid(file, problem) : authText().unauthenticated),
        retriable: false,
        needsReauth: true,
      },
    };
  }

  const now = Date.now();
  const msUntilExpiry = (tokens.expiry_date ?? 0) - now;
  if (tokens.expiry_date && msUntilExpiry > marginMs) {
    return { status: 'fresh', tokens, msUntilExpiry };
  }

  if (!tokens.refresh_token) {
    return {
      status: 'expired_refresh_failed',
      tokens,
      error: {
        code: 'NO_REFRESH_TOKEN',
        ...authText().noRefreshToken,
        retriable: false,
        needsReauth: true,
      },
    };
  }

  // refresh 시도 — credentials.json(디스크) 우선. 디스크에 있으면 원격 조회 자체를 안 한다 —
  // 매시간 refresh 가 웹 콘솔 생존에 의존하면 콘솔 장애가 모든 로컬 도구 호출을 죽인다.
  // 없을 때만 env → 원격(getMcpOAuthClient) 순으로 받고, 성공 시 디스크에 저장해
  // 원격 의존을 최초 1회로 끝낸다. 조회 실패는 raw throw 가 아니라 분류된 에러로 반환.
  let clientId: string;
  let clientSecret: string;
  const stored = profile === undefined ? getStoredCredentials() : grant?.credentials;
  if (stored?.clientId && stored?.clientSecret) {
    ({ clientId, clientSecret } = stored);
  } else {
    try {
      if (profile !== undefined) throw new Error(`Missing credentials for profile ${profile}. Sign in again.`);
      ({ clientId, clientSecret } = await getMcpOAuthClient());
      saveCredentials(clientId, clientSecret);
    } catch (e: unknown) {
      return {
        status: 'expired_refresh_failed',
        tokens,
        error: classifyError(e, { phase: 'refresh' }),
      };
    }
  }

  const client = createOAuth2Client(clientId, clientSecret);
  client.setCredentials({ refresh_token: tokens.refresh_token });

  try {
    const { credentials } = await client.refreshAccessToken();
    const refreshed: StoredTokens = {
      ...tokens,
      access_token: credentials.access_token ?? tokens.access_token,
      refresh_token: credentials.refresh_token ?? tokens.refresh_token,
      token_type: credentials.token_type ?? tokens.token_type ?? 'Bearer',
      expiry_date: credentials.expiry_date ?? Date.now() + 3600_000,
      // refresh 응답은 scope 를 생략할 수 있으므로 기존 값을 보존(blank 방지).
      scope: credentials.scope ?? tokens.scope,
    };
    if (getStoredTokens(profile)?.refresh_token !== tokens.refresh_token) {
      throw new Error('Google login changed during refresh. Retry with the selected profile.');
    }
    saveTokens(refreshed, profile);
    return {
      status: 'refreshed',
      tokens: refreshed,
      msUntilExpiry: refreshed.expiry_date - Date.now(),
    };
  } catch (e: unknown) {
    return {
      status: 'expired_refresh_failed',
      tokens,
      error: classifyError(e, { phase: 'refresh' }),
    };
  }
}

/**
 * 저장된 로그인이 어느 Google 계정인지. 로그인 때 기록한 값을 우선 쓰고, 기록이 없는 구 토큰은
 * tokeninfo 로 한 번 조회해 저장한다(다음부터 네트워크 없음). 조회 실패·email 스코프 미부여면 null —
 * 상태 표시가 이것 때문에 실패하면 안 되므로 절대 throw 하지 않는다.
 *
 * 호출 전에 ensureFreshAccessToken() 으로 access_token 을 갱신해 두는 것이 호출자 책임이다.
 */
export async function resolveAccountEmail(profile?: string): Promise<string | null> {
  const tokens = getStoredTokens(profile);
  if (!tokens) return null;
  if (tokens.accountEmail) return tokens.accountEmail;
  if (!tokens.access_token) return null;
  try {
    // 상태 표시용 — 느린 네트워크에서 status 가 매달리지 않게 5초 1회만 시도한다.
    const res = await fetchWithTimeout(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(tokens.access_token)}`,
      {},
      { timeoutMs: 5_000, maxAttempts: 1 },
    );
    if (!res.ok) return null;
    const info = (await res.json()) as { email?: unknown };
    const email = typeof info.email === 'string' && info.email ? info.email : null;
    if (!email) return null;
    // 조회 사이에 다른 계정으로 재로그인됐으면 옛 계정 이메일을 새 토큰에 붙이지 않는다.
    const current = getStoredTokens(profile);
    if (current && current.refresh_token === tokens.refresh_token && !current.accountEmail) {
      saveTokens({ ...current, accountEmail: email }, profile);
    }
    return email;
  } catch {
    // 상태 표시용 이메일 조회 — 네트워크·응답 실패는 '모름'으로 두며 인증 자체에는 영향이 없다
    return null;
  }
}
