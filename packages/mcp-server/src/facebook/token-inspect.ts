// What Meta itself says about a Facebook token — validity and real expiry — via GET /debug_token.
//
// The saved `expiresAt` is only what we believed at save time. A Page token made from a long-lived User token has
// no expiry date at all, one made from a short-lived User token dies within hours, and either can be invalidated
// early (password change, permission removed). debug_token is the only way to know, and it needs an app access
// token (`<appId>|<appSecret>`), so it runs only when the user's own Facebook app is configured.

import { fetchWithTimeout } from '../lib/http.js';
import { FACEBOOK_GRAPH } from '../lib/meta-graph.js';
import { metaApiError } from '../lib/meta-auth.js';
import { loadMetaApp, type MetaAppConfig } from '../social/meta-app-config.js';

export interface FacebookTokenInfo {
  isValid: boolean;
  /** ISO time, or null when Meta reports no expiry (`expires_at: 0`). */
  expiresAt: string | null;
  /** PAGE, USER, … as Meta reports it. */
  type?: string;
  scopes: string[];
}

interface DebugTokenBody {
  data?: { is_valid?: unknown; expires_at?: unknown; type?: unknown; scopes?: unknown };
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
    expiresAt: expires > 0 ? new Date(expires * 1000).toISOString() : null,
    type: typeof data.type === 'string' ? data.type : undefined,
    scopes: Array.isArray(data.scopes) ? data.scopes.filter((s): s is string => typeof s === 'string') : [],
  };
}

/** Returns null when no app is available to ask with. Provider errors are thrown with tokens redacted. */
export async function inspectFacebookToken(
  token: string,
  app: MetaAppConfig | null = savedFacebookApp(),
): Promise<FacebookTokenInfo | null> {
  if (!app) return null;
  const qs = new URLSearchParams({ input_token: token, access_token: `${app.appId}|${app.appSecret}` });
  const res = await fetchWithTimeout(`${FACEBOOK_GRAPH}/debug_token?${qs}`, { redirect: 'error' });
  const text = await res.text();
  let body: DebugTokenBody;
  try {
    body = JSON.parse(text) as DebugTokenBody;
  } catch {
    throw metaApiError('facebook', res.status, text.split(app.appSecret).join('***'));
  }
  if (body.error) {
    throw metaApiError('facebook', res.status, `${body.error.message} (code ${body.error.code})`, body.error.code);
  }
  return parseDebugToken(body);
}
