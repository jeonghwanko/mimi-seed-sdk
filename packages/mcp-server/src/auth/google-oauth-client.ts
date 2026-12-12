import { catalog } from '#core/lang.js';
import { google } from '../lib/googleapis-lite.js';
import { OAUTH_REDIRECT_URI } from './google-loopback.js';
import { getStoredCredentials, getStoredTokens, readProfile, saveTokens, type StoredTokens } from './google-token-store.js';

const M = catalog(
  { changed: '요청을 준비하는 동안 Google 인증이 변경됐습니다. 같은 프로필로 다시 시도하세요.' },
  { changed: 'Google authentication changed while the request was being prepared. Try again with the same profile.' },
);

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
