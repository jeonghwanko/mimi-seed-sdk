import http from 'node:http';
import { AuthError, authText, type AuthErrorPayload } from './errors.js';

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

/** IPv4 and IPv6 listeners share one callback, deadline and shutdown path. */
export function createGoogleLoopback(handler: http.RequestListener) {
  const servers = OAUTH_CALLBACK_HOSTS.map(() => http.createServer(handler));
  let timer: NodeJS.Timeout | undefined;

  function close() {
    clearTimeout(timer);
    for (const server of servers) {
      try { server.close(); } catch { /* already closed */ }
    }
  }

  function listen(timeoutMs: number, onError: (error: Error) => void) {
    servers.forEach((server, i) => {
      const host = OAUTH_CALLBACK_HOSTS[i];
      server.on('error', (error: NodeJS.ErrnoException) => {
        // IPv6 may be disabled. An occupied port on either address must still fail the whole login.
        if (host === '::1' && IPV6_UNAVAILABLE_CODES.has(error.code ?? '')) return;
        onError(error.code === 'EADDRINUSE' ? new AuthError(callbackPortInUse(host, error)) : error);
      });
      server.listen(OAUTH_CALLBACK_PORT, host);
    });
    timer = setTimeout(() => {
      onError(new Error(`Auth timeout (${Math.round(timeoutMs / 1000)}s).`));
    }, timeoutMs).unref();
  }

  return { listen, close };
}
