// Public Google auth API shared by the CLI, MCP tools and resources.
// Keep the raw profile reader and token writer internal to the auth modules.
export type { AuthDomainId } from './scopes.js';
export {
  GOOGLE_PROFILE_ID,
  getStoredCredentials,
  getStoredTokens,
  getTokensLastRefreshMs,
  googleProfilePath,
  googleTokenFilePath,
  listGoogleProfiles,
  loginOAuthClient,
  saveCredentials,
  youtubeUploadProfiles,
  type StoredTokens,
} from './google-token-store.js';
export { emailFromIdToken, resolveAccountEmail } from './google-account.js';
export { createOAuth2Client, getAuthenticatedClient } from './google-oauth-client.js';
export { ensureFreshAccessToken, type RefreshStatus } from './google-refresh.js';
export { createPkcePair, getGoogleAuthAttempt, startAuth } from './google-login.js';
export {
  OAUTH_CALLBACK_HOSTS,
  OAUTH_CALLBACK_PORT,
  OAUTH_REDIRECT_URI,
  callbackPortInUse,
} from './google-loopback.js';
