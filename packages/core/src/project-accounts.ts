import { readJsonFile } from './json-file.js';
import os from 'node:os';
import path from 'node:path';
import { catalog } from './lang.js';
import { lookupProjectManifest, type ProjectManifest } from './project-manifest.js';
import { readCredentialFileSync } from './credential-read.js';

export const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const CHANNEL_ID = /^UC[\w-]{22}$/;
export const PACKAGE_ID = /^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/;
export const PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
export type Service = 'playstore' | 'youtube';
export type ProjectAccounts = {
  playstore?: { profile: string; packageName: string };
  youtube?: { profile: string; channelId: string };
};
export interface Account {
  profile: string;
  email?: string;
  channelId?: string;
  channelTitle?: string;
}
export type Registry = Partial<Record<Service, Record<string, Account>>>;
export interface Identity {
  accountEmail?: string;
  youtubeChannel?: { id: string; title: string };
  scope?: string;
}
const M = catalog({
  invalid: '프로젝트 계정 설정을 읽을 수 없습니다. .mimi-seed.json과 accounts.json을 확인하세요.',
  mismatch: '지정한 패키지, 프로필 또는 채널이 프로젝트 설정과 다릅니다.',
  missing: '로컬 계정 연결이 없거나 로그인 정보가 변경됐습니다. mimi-seed accounts 확인 후 connect를 실행하세요.',
  scope: '저장된 Google 권한이 부족합니다. mimi-seed auth login으로 해당 프로필에 권한을 추가하세요.',
  sa: '이 작업에는 서비스 계정이 필요합니다. 프로젝트의 Google 로그인 대신 다른 계정을 사용하지 않습니다.',
}, {
  invalid: 'Invalid project account settings. Check .mimi-seed.json and accounts.json.',
  mismatch: 'Package, profile or channel does not match this project.',
  missing: 'Local account missing or login changed. Check mimi-seed accounts and run connect.',
  scope: 'Missing Google permission. Use mimi-seed auth login to grant it to this profile.',
  sa: 'This operation requires a service account. The project Google login cannot be replaced with another account.',
});
export const serviceAccountRequired = () => M().sa;
export const registryPath = (home = os.homedir()) => path.join(home, '.mimi-seed', 'accounts.json');
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const valid = (v: unknown, pattern: RegExp): v is string => typeof v === 'string' && pattern.test(v);
function invalid(): never { throw new Error(M().invalid); }

export function readRegistry(home = os.homedir()): Registry {
  const file = registryPath(home);
  const read = readJsonFile(file);
  if (read.state === 'missing') return {};
  if (read.state !== 'ok') return invalid();
  const data = read.value;
  if (!record(data)) return invalid();
  for (const [key, entries] of Object.entries(data)) {
    if (!['playstore', 'youtube'].includes(key) || !record(entries)) return invalid();
    for (const [name, entry] of Object.entries(entries)) {
      if (!valid(name, PROFILE_ID) || !record(entry) || !valid(entry.profile, PROFILE_ID) ||
        Object.keys(entry).some(k => !['profile', 'email', 'channelId', 'channelTitle'].includes(k)) ||
        Object.values(entry).some(v => typeof v !== 'string' || /\p{Cc}/u.test(v)) ||
        (key === 'playstore' ? !valid(entry.email, /^[^\s@]+@[^\s@]+$/) : !valid(entry.channelId, CHANNEL_ID))) return invalid();
    }
  }
  return data;
}

export function projectAccounts(manifest: ProjectManifest): ProjectAccounts {
  const data: unknown = manifest.googleProfiles;
  if (data === undefined) return {};
  if (!record(data)) return invalid();
  for (const [key, item] of Object.entries(data)) {
    if (!record(item) || !valid(item.profile, PROFILE_ID)) return invalid();
    if (key === 'playstore') {
      if (!valid(item.packageName, PACKAGE_ID) || Object.keys(item).length !== 2) return invalid();
      const pkg = manifest.services?.playstore?.packageName;
      if (pkg && pkg !== item.packageName) throw new Error(M().mismatch);
    } else if (key === 'youtube') {
      if (!valid(item.channelId, CHANNEL_ID) || Object.keys(item).length !== 2) return invalid();
    } else return invalid();
  }
  return data;
}

export function activeAccounts(cwd = process.cwd()): ProjectAccounts {
  const result = lookupProjectManifest(cwd);
  if (result.state === 'invalid') return invalid();
  return result.state === 'ok' ? projectAccounts(result.loaded.manifest) : {};
}

export function resolveAccount(service: Service, request: { profile?: string; packageName?: string; channelId?: string } = {},
  bindings = activeAccounts(), home = os.homedir()): Account | undefined {
  const target = bindings[service];
  if (!target) return undefined;
  const entries = readRegistry(home)[service];
  const account = entries && Object.hasOwn(entries, target.profile) ? entries[target.profile] : undefined;
  if (!account) throw new Error(M().missing);
  if ((request.profile !== undefined && request.profile !== account.profile) ||
      ('packageName' in target && request.packageName !== undefined && target.packageName !== request.packageName) ||
      ('channelId' in target && (account.channelId !== target.channelId ||
        (request.channelId !== undefined && request.channelId !== target.channelId)))) throw new Error(M().mismatch);
  return account;
}

export function assertIdentity(service: Service, account: Account, identity: Identity): void {
  if ((account.email && identity.accountEmail !== account.email) ||
    (service === 'youtube' && identity.youtubeChannel?.id !== account.channelId)) throw new Error(M().missing);
  const scopes = identity.scope?.split(/\s+/) ?? [];
  if (!(service === 'playstore' ? scopes.includes(PUBLISHER_SCOPE) :
    YOUTUBE_SCOPES.slice(0, 2).some(s => scopes.includes(s)))) throw new Error(M().scope);
}

// Only allowlisted display fields cross the credential boundary, even for encrypted profiles.
export function localLogin(profile: string, home = os.homedir()): Identity {
  if (!valid(profile, PROFILE_ID)) return invalid();
  const file = path.join(home, '.mimi-seed', 'google-profiles', profile + '.json');
  try {
    const grant = JSON.parse(readCredentialFileSync(file));
    const t = grant?.tokens;
    const usable = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
    if (usable(grant?.credentials?.clientId) && usable(grant?.credentials?.clientSecret) &&
        usable(t?.refresh_token) && typeof t.scope === 'string') {
      const email = valid(t.accountEmail, /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u) ? t.accountEmail : undefined;
      const channel = t.youtubeChannel;
      const youtubeChannel = valid(channel?.id, CHANNEL_ID) && typeof channel.title === 'string'
        ? { id: channel.id, title: channel.title.replace(/\p{Cc}/gu, '').slice(0, 120) } : undefined;
      return { accountEmail: email, youtubeChannel, scope: t.scope };
    }
  } catch { /* Unreadable credentials are never a reason to try another login. */ }
  throw new Error(M().missing);
}

export function inspectAccounts(bindings: ProjectAccounts, home = os.homedir()) {
  return (['playstore', 'youtube'] as const).flatMap(service => {
    const target = bindings[service];
    if (!target) return [];
    const label = [service, target.profile, 'packageName' in target ? target.packageName : target.channelId].join(' / ');
    try {
      const account = resolveAccount(service, {}, bindings, home)!;
      assertIdentity(service, account, localLogin(account.profile, home));
      return [{ service, label, error: '' }];
    } catch (e) { return [{ service, label, error: (e as Error).message }]; }
  });
}
