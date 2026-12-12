import { loadFacebookConfig } from '../facebook/config.js';
import { loadInstagramConfig } from '../instagram/config.js';
import { loadThreadsConfig } from '../threads/config.js';
import { connectFacebook, type ConnectResult } from '../facebook/setup.js';
import { connectInstagram, refreshInstagramToken } from '../instagram/setup.js';
import { connectThreads, refreshThreadsToken } from '../threads/setup.js';
import type { MetaLoginPlatform } from './meta-app-config.js';
import { resolveSocialConfigTarget, type SocialConfigOptions } from './profile-store.js';
import { loginInBrowser } from './setup-browser.js';
import { indent, platformLabels, setupMessages } from './setup-messages.js';
import type { SetupIO } from './setup-terminal.js';

interface SetupFlags {
  profile?: string;
  manualToken: boolean;
  resetApp: boolean;
}

interface ExistingAccount {
  detail: string;
  refresh?: () => Promise<ConnectResult>;
}

function existingAccount(platform: MetaLoginPlatform, options: SocialConfigOptions): ExistingAccount | null {
  if (platform === 'facebook') {
    const page = loadFacebookConfig(options);
    return page && { detail: page.pageName ?? page.pageId };
  }
  if (platform === 'instagram') {
    const account = loadInstagramConfig(options);
    if (!account) return null;
    return {
      detail: account.username ?? account.userId,
      // Facebook Login tokens cannot use Instagram Login's refresh endpoint.
      refresh: account.accessToken.startsWith('IGAA') ? () => refreshInstagramToken(account, options) : undefined,
    };
  }
  const account = loadThreadsConfig(options);
  return account && {
    detail: account.username ?? account.userId,
    refresh: () => refreshThreadsToken(account.accessToken, options),
  };
}

async function needsLogin(platform: MetaLoginPlatform, options: SocialConfigOptions, io: SetupIO) {
  const existing = existingAccount(platform, options);
  if (!existing) return true;
  const m = setupMessages();
  io.log(m.already(platformLabels[platform], existing.detail));
  if (!existing.refresh) return (await io.ask(m.reconnect)).toLowerCase() === 'y';

  const action = (await io.ask(m.thExistingAction)).toLowerCase();
  if (action === 'n') return false;
  if (action === 'r') return true;
  io.log(platform === 'instagram' ? m.igRefreshing : m.thRefreshing);
  const refreshed = await existing.refresh();
  io.log('');
  io.log(indent(refreshed.text));
  if (refreshed.ok) return false;
  io.log(m.thRefreshFallback);
  return true;
}

async function manualLogin(platform: MetaLoginPlatform, options: SocialConfigOptions, io: SetupIO) {
  const m = setupMessages();
  const instructions = {
    facebook: [m.fbManual],
    instagram: [m.igHowTo, m.igIgaa, m.igEaa, m.igNote],
    threads: [m.thHowTo, m.thStep1, m.thStep2, m.thStep3, m.thNote],
  };
  for (const line of instructions[platform]) io.log(line);
  io.log('');
  const tokenPrompt = { facebook: m.fbAskToken, instagram: m.igAskToken, threads: m.thAskToken };
  const idPrompt = { facebook: m.fbAskPageId, instagram: m.igAskUserId, threads: m.thAskUserId };
  const token = await io.ask(tokenPrompt[platform], 'hidden');
  if (!token) {
    io.log(m.skipped);
    return true;
  }
  const id = (await io.ask(idPrompt[platform], 'optional')) || undefined;
  io.log(m.verifying);
  let result: ConnectResult;
  if (platform === 'facebook') {
    result = await connectFacebook(token, id, options);
    if (!result.ok && result.needsPageChoice) {
      io.log('');
      io.log(indent(result.text));
      const pageId = await io.ask(m.fbPickPage);
      if (!pageId) {
        io.log(m.skipped);
        return true;
      }
      io.log(m.verifying);
      result = await connectFacebook(token, pageId, options);
    }
  } else {
    const connect = platform === 'instagram' ? connectInstagram : connectThreads;
    result = await connect(token, id, true, options);
  }
  io.log('');
  io.log(indent(result.text));
  if (!result.ok) io.log(m.notSaved);
  return result.ok;
}

export async function setupAccount(platform: MetaLoginPlatform, flags: SetupFlags, io: SetupIO): Promise<boolean> {
  const m = setupMessages();
  io.log('');
  io.log({ facebook: m.fbHeader, instagram: m.igHeader, threads: m.thHeader }[platform]);
  const target = resolveSocialConfigTarget(platform, { profile: flags.profile });
  if (target.profile) io.log(m.profile(target.profile));
  const options = { profile: target.profile ?? undefined };
  if (!await needsLogin(platform, options, io)) return true;
  if (!flags.manualToken) {
    const result = await loginInBrowser(platform, options, flags.resetApp, io);
    if (result !== null) return result;
  }
  return manualLogin(platform, options, io);
}
