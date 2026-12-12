import { isValidSocialProfileId } from '#core/project-manifest.js';
import type { MetaLoginPlatform } from './meta-app-config.js';
import { setupAccount } from './setup-account.js';
import { setupMessages } from './setup-messages.js';
import type { SetupIO } from './setup-terminal.js';

const all: MetaLoginPlatform[] = ['facebook', 'instagram', 'threads'];
const targets = new Map<string, MetaLoginPlatform[]>([
  ['facebook', ['facebook']], ['fb', ['facebook']],
  ['instagram', ['instagram']], ['ig', ['instagram']],
  ['threads', ['threads']], ['th', ['threads']],
  ['all', all], ['meta', all],
]);
const choices = new Map<string, MetaLoginPlatform[]>([
  ['f', ['facebook']], ['i', ['instagram']], ['t', ['threads']],
  ['b', ['facebook', 'instagram']], // Legacy "both" choice.
  ['a', all],
]);

function parseArgs(args: string[]) {
  let platforms: MetaLoginPlatform[] | undefined;
  let profile: string | undefined;
  let manualToken = false;
  let resetApp = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--profile') {
      const id = args[++i];
      if (profile !== undefined || !id || !isValidSocialProfileId(id)) return null;
      profile = id;
    } else if (arg === '--manual-token') {
      manualToken = true;
    } else if (arg === '--reset-app') {
      resetApp = true;
    } else {
      if (platforms) return null;
      platforms = targets.get(arg.toLowerCase());
      if (!platforms) return null;
    }
  }
  return { platforms, profile, manualToken, resetApp };
}

export async function runSocialSetup(args: string[], io: SetupIO): Promise<boolean> {
  const m = setupMessages();
  const parsed = parseArgs(args);
  if (!parsed) {
    io.error(m.invalidArgs);
    return false;
  }
  io.log('');
  io.log(m.title);
  const platforms = parsed.platforms ?? choices.get((await io.ask(m.which)).toLowerCase());
  if (!platforms) io.log(m.cancelled);
  let ok = true;
  for (const platform of platforms ?? []) {
    // Still offer the remaining accounts when verification of one account failed.
    if (!await setupAccount(platform, parsed, io)) ok = false;
  }
  io.log('');
  return ok;
}
