import { connectInstagramInBrowser, InstagramLoginError } from '../instagram/browser-login.js';
import { connectThreadsInBrowser, ThreadsLoginError } from '../threads/browser-login.js';
import { socialBrokerBase } from './broker-base.js';
import {
  isValidAppId, isValidAppSecret, isValidRedirectUri, isLoopbackRedirect, loadMetaApp, saveMetaApp,
  type MetaAppConfig, type MetaLoginPlatform,
} from './meta-app-config.js';
import { connectWithMetaApp, MetaDirectLoginError } from './meta-direct-login.js';
import type { SocialConfigOptions } from './profile-store.js';
import { indent, platformLabels, setupMessages } from './setup-messages.js';
import type { SetupIO } from './setup-terminal.js';

async function loginWithBroker(platform: 'instagram' | 'threads', options: SocialConfigOptions, io: SetupIO) {
  const m = setupMessages();
  const instagram = platform === 'instagram';
  io.log(instagram ? m.igBrowser : m.thBrowser);
  const connect = instagram ? connectInstagramInBrowser : connectThreadsInBrowser;
  try {
    const result = await connect({
      ...options,
      onUrl: (url) => { io.log(m.thUrl); io.log(url); io.log(m.thResume); },
    });
    io.log(indent(result.text));
    return result.ok;
  } catch (error) {
    const code = error instanceof InstagramLoginError || error instanceof ThreadsLoginError ? error.code : 'unavailable';
    io.error(instagram ? m.igLoginFailed(code) : m.thLoginFailed(code));
    if (code === 'unavailable' || code === 'configuration') io.error(m.thUnavailable);
    return false;
  }
}

/** 앱 ID 칸에 붙여 넣은 토큰 (IGAA… / EAA… / TH… 또는 긴 영숫자) — 예전 사용법 그대로 토큰 입력으로 보낸다. */
const looksLikeToken = (value: string) => /^(IGAA|EAA|TH)[A-Za-z0-9]/.test(value) || /^[A-Za-z0-9_-]{40,}$/.test(value);

/** Suggested redirect: HTTPS (Meta's dashboards accept it) on a port nothing listens on — the user pastes the URL back. */
const DEFAULT_REDIRECT_URI = 'https://localhost:8765/callback';

/** Only an explicit manual fallback returns null. A failed browser login stops here. */
export async function loginInBrowser(
  platform: MetaLoginPlatform, options: SocialConfigOptions, resetApp: boolean, io: SetupIO,
): Promise<boolean | null> {
  if (platform !== 'facebook' && socialBrokerBase()) return loginWithBroker(platform, options, io);
  if (!io.interactive) return null;
  const m = setupMessages();
  const label = platformLabels[platform];
  io.log(m.appHeader(label));
  let app: MetaAppConfig | null = null;
  if (!resetApp) {
    try {
      app = loadMetaApp(platform);
    } catch (error) {
      // 손상된 meta-apps.json 때문에 명령 전체가 죽지 않게 — 토큰 입력으로 계속한다 (파일은 건드리지 않는다).
      io.error(m.appLoadFailed(error instanceof Error ? error.message : String(error)));
      return null;
    }
  }
  const isNew = !app;
  if (app) {
    io.log(m.appSaved(label, app.appId));
  } else {
    const steps = platform === 'facebook' ? m.fbAppSteps : platform === 'instagram' ? m.igAppSteps : m.thAppSteps;
    for (const line of steps) io.log(line);
    io.log(m.redirectSuggest(DEFAULT_REDIRECT_URI));
    io.log('');
    // Older workflows paste a token at this prompt. Hide it before identifying the input.
    const appId = await io.ask(m.askAppId(label), 'hidden');
    if (!appId) return null;
    if (looksLikeToken(appId)) { io.log(m.tokenAtAppId); return null; }
    if (!isValidAppId(appId)) { io.error(m.badAppId); return false; }
    const appSecret = await io.ask(m.askAppSecret(label), 'hidden');
    if (!isValidAppSecret(appSecret)) { io.error(m.badAppSecret); return false; }
    const redirectUri = (await io.ask(m.askRedirect(DEFAULT_REDIRECT_URI))) || DEFAULT_REDIRECT_URI;
    if (!isValidRedirectUri(redirectUri)) { io.error(m.badRedirect); return false; }
    app = { appId, appSecret, redirectUri };
  }

  const loopback = isLoopbackRedirect(app.redirectUri);
  io.log(loopback ? m.loopbackWait : m.pasteHow);
  try {
    const result = await connectWithMetaApp(platform, {
      ...options,
      app,
      onUrl: (url) => { io.log(m.thUrl); io.log(url); },
      readRedirect: loopback ? undefined : () => io.ask(m.pastePrompt, 'hidden'),
      choosePage: async (pageList) => {
        io.log('');
        io.log(indent(pageList));
        return (await io.ask(m.fbPickPage)) || undefined;
      },
    });
    io.log(indent(result.text));
    if (!result.ok) return false;
    // Save the app only once it has produced a verified login, so a typo is never persisted. The account is
    // already saved at this point, so a failed app save is reported, not turned into a failed login.
    if (isNew) {
      try {
        saveMetaApp(platform, app);
      } catch (error) {
        io.error(m.appSaveFailed(error instanceof Error ? error.message : String(error)));
      }
    }
    return true;
  } catch (error) {
    if (error instanceof MetaDirectLoginError) {
      io.error(m.directFailed(error.code));
      // validation 의 detail 은 연결 검증 결과 원문(MCP 도구와 같은 문구)이라 'Meta 응답' 접두 없이 그대로 보인다.
      if (error.detail) io.error(error.code === 'validation' ? indent(error.detail) : m.directReason(error.detail));
      return false;
    }
    throw error;
  }
}
