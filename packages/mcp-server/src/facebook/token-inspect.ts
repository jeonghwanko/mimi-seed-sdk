// What Meta itself says about a Facebook token — validity and real expiry — via GET /debug_token.
//
// The saved `expiresAt` is only what we believed at save time. A Page token made from a long-lived User token has
// no expiry date at all, one made from a short-lived User token dies within hours, and either can be invalidated
// early (password change, permission removed). debug_token is the only way to know, and it needs an app access
// token (`<appId>|<appSecret>`), so it runs only when the user's own Facebook app is configured.

import { fetchWithTimeout, type FetchOptions } from '../lib/http.js';
import { FACEBOOK_GRAPH } from '../lib/meta-graph.js';
import { metaApiError } from '../lib/meta-auth.js';
import { loadMetaApp, type MetaAppConfig } from '../social/meta-app-config.js';

export interface FacebookTokenInfo {
  isValid: boolean;
  /** The app the token was issued to. */
  appId?: string;
  /** ISO time, or null when Meta reports no expiry (`expires_at: 0`). */
  expiresAt: string | null;
  /** PAGE, USER, … as Meta reports it. */
  type?: string;
  scopes: string[];
}

interface DebugTokenBody {
  data?: { is_valid?: unknown; app_id?: unknown; expires_at?: unknown; type?: unknown; scopes?: unknown };
  error?: { message: string; code: number };
}

/** The saved Facebook app, or null when there is none or the file cannot be read (inspection is optional). */
export function savedFacebookApp(homeDir?: string): MetaAppConfig | null {
  try {
    return loadMetaApp('facebook', homeDir);
  } catch {
    // An unreadable meta-apps.json only skips the optional check; social_status reports the broken file itself.
    return null;
  }
}

export function parseDebugToken(body: DebugTokenBody): FacebookTokenInfo {
  const data = body.data ?? {};
  const expires = typeof data.expires_at === 'number' ? data.expires_at : 0;
  return {
    isValid: data.is_valid === true,
    appId: typeof data.app_id === 'string' ? data.app_id : typeof data.app_id === 'number' ? String(data.app_id) : undefined,
    expiresAt: expires > 0 ? new Date(expires * 1000).toISOString() : null,
    type: typeof data.type === 'string' ? data.type : undefined,
    scopes: Array.isArray(data.scopes) ? data.scopes.filter((s): s is string => typeof s === 'string') : [],
  };
}

/** Raw debug_token call. Provider errors are thrown with the token and app secret redacted. */
export async function debugFacebookToken(token: string, app: MetaAppConfig, http: FetchOptions = {}): Promise<FacebookTokenInfo> {
  const qs = new URLSearchParams({ input_token: token, access_token: `${app.appId}|${app.appSecret}` });
  const res = await fetchWithTimeout(`${FACEBOOK_GRAPH}/debug_token?${qs}`, { redirect: 'error' }, http);
  const text = await res.text();
  let body: DebugTokenBody;
  try {
    body = JSON.parse(text) as DebugTokenBody;
  } catch {
    throw metaApiError('facebook', res.status, text.split(app.appSecret).join('***').split(token).join('***'));
  }
  if (body.error) {
    throw metaApiError('facebook', res.status, `${body.error.message} (code ${body.error.code})`, body.error.code);
  }
  return parseDebugToken(body);
}

/**
 * Meta's verdict on a token, or null when it cannot be had: no app saved, the call failed, or the token belongs to
 * another app (a Graph API Explorer token, say) and Meta will not vouch for it to ours. "Not checked" never blocks a
 * save — only a definite `is_valid: false` for a token of this very app does.
 */
export async function inspectFacebookToken(
  token: string,
  app: MetaAppConfig | null = savedFacebookApp(),
  http: FetchOptions = {},
): Promise<FacebookTokenInfo | null> {
  if (!app) return null;
  let info: FacebookTokenInfo;
  try {
    info = await debugFacebookToken(token, app, http);
  } catch {
    return null; // optional check: a failed debug_token call means "not checked", and the caller says so
  }
  // Only a verdict about a token of this very app counts; without app_id we cannot tell whose token it is.
  if (info.appId !== app.appId) return null;
  return info;
}
