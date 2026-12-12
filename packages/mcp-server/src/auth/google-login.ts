import type http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { CodeChallengeMethod } from 'google-auth-library';
import { AuthError, authText, classifyError } from './errors.js';
import { emailFromIdToken } from './google-account.js';
import { createGoogleLoopback, OAUTH_REDIRECT_URI } from './google-loopback.js';
import { createOAuth2Client } from './google-oauth-client.js';
import { googleProfilePath, saveTokens, type StoredTokens } from './google-token-store.js';
import { LOGIN_DOMAIN_IDS, scopesForDomains, IDENTITY_SCOPES, type AuthDomainId } from './scopes.js';
import { verifyYouTubeChannel, YOUTUBE_CHANNEL_ID, YouTubeChannelError } from './youtube-channel.js';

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
    const close = () => {
      server.close();
      cancelActiveAuth = null;
    };
    const rejectAuth = (e: unknown) => {
      if (attempt.status !== 'pending') return;
      close();
      attempt.status = 'failed';
      reject(new AuthError(classifyError(e, { phase: 'login' })));
    };
    // 핸들러 전체가 try/catch 로 감싸여 있고 모든 경로가 응답 후 rejectAuth 로 끝난다 —
    // createServer 가 void 를 기대하지만 여기서 새어 나갈 rejection 은 없다.
    // eslint-disable-next-line @typescript-eslint/no-misused-promises
    const handler: http.RequestListener = async (req, res) => {
      try {
        const url = new URL(req.url!, OAUTH_REDIRECT_URI);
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
          rejectAuth(e);
          return;
        }
        const tokens = tokenResponse.tokens;
        if (!tokens.access_token || !tokens.refresh_token) {
          res.writeHead(500);
          res.end('Token response invalid');
          rejectAuth(new AuthError({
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

        close();
        attempt.status = 'succeeded';
        resolve(stored);
      } catch (err) {
        try {
          // 사용자가 고칠 수 있는 채널 검증 실패만 그대로 보여주고, 나머지는 일반 문구로 가린다 — 판단은 문구가 아니라
          // 에러 종류로 한다. 메시지에는 채널 제목(사용자 입력)이 들어가므로 text/plain + nosniff 로 HTML 해석을 막는다.
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
          res.end(err instanceof YouTubeChannelError ? err.message : 'Auth error. Check the MCP/CLI login status.');
        } catch { /* noop — already responded */ }
        rejectAuth(err);
      }
    };

    const server = createGoogleLoopback(handler);
    cancelActiveAuth = () => rejectAuth(new Error('Login replaced by a new authentication request.'));
    try {
      server.listen(options.timeoutMs ?? 10 * 60 * 1000, rejectAuth);
    } catch (error) {
      rejectAuth(error);
    }
  });

  return { url: authUrl, wait };
}
