import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { writeCredentialFile } from '#core/atomic-write.js';
import { readCredentialFileSync } from '#core/credential-read.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    outside: (dir: string) => `원스토어 자격증명 경로가 ${dir} 밖을 가리킵니다.`,
    unreadable: (file: string) =>
      `❌ 원스토어 자격증명 파일을 읽을 수 없습니다: ${file}\n   → 파일을 고치거나 지운 뒤 mimi-seed auth onestore 로 다시 등록하세요.`,
    invalidId: (id: string) => `원스토어 clientId 형식이 아닙니다: ${id}`,
    missing: '원스토어 자격증명이 없습니다. mimi-seed auth onestore 로 client_id와 client_secret을 등록하세요. (ONEconsole → 라이선스 관리)',
    invalidFile: (file: string) => `원스토어 자격증명 JSON이 올바르지 않습니다: ${file}`,
  },
  {
    outside: (dir: string) => `The ONE store credential path points outside ${dir}.`,
    unreadable: (file: string) =>
      `❌ The ONE store credential file cannot be read: ${file}\n   → Fix or delete the file, then register it again with mimi-seed auth onestore.`,
    invalidId: (id: string) => `Invalid ONE store clientId: ${id}`,
    missing:
      'ONE store credentials are missing. Run mimi-seed auth onestore to register the client_id and client_secret (ONEconsole → License Management).',
    invalidFile: (file: string) => `The ONE store credential JSON is invalid: ${file}`,
  },
);

const CONFIG_DIR = path.join(os.homedir(), '.mimi-seed');
const DEFAULT_PATH = path.join(CONFIG_DIR, 'onestore.json');
const APPS_DIR = path.join(CONFIG_DIR, 'onestore-apps');

/** 2025-03-20 이전 앱은 패키지명, 이후는 PID. 경로 구분자와 공백은 거부한다. */
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export type OnestoreEnvironment = 'commercial' | 'sandbox';
export type OnestoreMarketCode = 'MKT_ONE' | 'MKT_GLB';

export interface OnestoreCredentials {
  clientId: string;
  clientSecret: string;
  environment: OnestoreEnvironment;
  marketCode: OnestoreMarketCode;
  packageName?: string;
  legacyHost?: boolean;
}

export function isValidClientId(id: string): boolean {
  return CLIENT_ID_PATTERN.test(id);
}

export function assertClientId(id: string): string {
  if (!isValidClientId(id)) throw new Error(M().invalidId(id));
  return id;
}

export function credentialPathForClient(clientId: string): string {
  assertClientId(clientId);
  const dir = path.resolve(APPS_DIR);
  const resolved = path.resolve(dir, `${clientId}.json`);
  if (path.dirname(resolved) !== dir) throw new Error(M().outside(dir));
  return resolved;
}

function safeRead(p: string): string | null {
  try {
    return readCredentialFileSync(p);
  } catch {
    // 못 읽는 파일은 호출자가 다룬다 — 앱별 파일이 있으면 기본 파일로 폴백하지 않는다
    return null;
  }
}

function parseCreds(raw: string, file: string): OnestoreCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(M().invalidFile(file));
  }
  if (!parsed || typeof parsed !== 'object') throw new Error(M().invalidFile(file));
  const o = parsed as Record<string, unknown>;
  const clientId = typeof o.clientId === 'string' ? o.clientId : '';
  const clientSecret = typeof o.clientSecret === 'string' ? o.clientSecret : '';
  if (!isValidClientId(clientId) || !clientSecret.trim()) throw new Error(M().invalidFile(file));
  const environment: OnestoreEnvironment = o.environment === 'sandbox' ? 'sandbox' : 'commercial';
  const marketCode: OnestoreMarketCode = o.marketCode === 'MKT_GLB' ? 'MKT_GLB' : 'MKT_ONE';
  const packageName = typeof o.packageName === 'string' && o.packageName.trim() ? o.packageName.trim() : undefined;
  const legacyHost = o.legacyHost === true;
  return { clientId, clientSecret, environment, marketCode, packageName, legacyHost };
}

/**
 * 앱별 파일 → 기본 onestore.json. 앱별 파일이 있는데 못 읽으면 다른 앱 비밀로 폴백하지 않는다.
 */
export function getOnestoreCredentials(clientId?: string): OnestoreCredentials | null {
  if (clientId) {
    assertClientId(clientId);
    const perApp = credentialPathForClient(clientId);
    if (fs.existsSync(perApp)) {
      const json = safeRead(perApp);
      if (json?.trim()) return parseCreds(json, perApp);
      throw new Error(M().unreadable(perApp));
    }
    if (fs.existsSync(DEFAULT_PATH)) {
      const json = safeRead(DEFAULT_PATH);
      if (!json?.trim()) throw new Error(M().unreadable(DEFAULT_PATH));
      const parsed = parseCreds(json, DEFAULT_PATH);
      if (parsed.clientId === clientId) return parsed;
    }
    return null;
  }
  if (fs.existsSync(DEFAULT_PATH)) {
    const json = safeRead(DEFAULT_PATH);
    if (json?.trim()) return parseCreds(json, DEFAULT_PATH);
    throw new Error(M().unreadable(DEFAULT_PATH));
  }
  return null;
}

export function requireOnestoreCredentials(clientId?: string): OnestoreCredentials {
  const creds = getOnestoreCredentials(clientId);
  if (!creds) throw new Error(M().missing);
  return creds;
}

export function saveOnestoreCredentials(creds: OnestoreCredentials, opts?: { perClient?: boolean }): string {
  assertClientId(creds.clientId);
  if (!creds.clientSecret.trim()) throw new Error(M().invalidFile('in-memory'));
  const body = `${JSON.stringify({
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    environment: creds.environment,
    marketCode: creds.marketCode,
    ...(creds.packageName ? { packageName: creds.packageName } : {}),
    ...(creds.legacyHost ? { legacyHost: true } : {}),
  }, null, 2)}\n`;
  let target: string;
  if (opts?.perClient) {
    target = credentialPathForClient(creds.clientId);
  } else if (fs.existsSync(DEFAULT_PATH)) {
    try {
      const existing = parseCreds(readCredentialFileSync(DEFAULT_PATH), DEFAULT_PATH);
      target = existing.clientId === creds.clientId ? DEFAULT_PATH : credentialPathForClient(creds.clientId);
    } catch {
      // 기본 파일이 깨져 있으면 다른 앱 비밀을 덮어쓰지 않고 앱별 파일로 저장한다
      target = credentialPathForClient(creds.clientId);
    }
  } else {
    target = DEFAULT_PATH;
  }
  writeCredentialFile(target, body);
  return target;
}

export interface OnestoreCredentialFile {
  clientId: string;
  path: string;
  default: boolean;
  readable: boolean;
}

export function listOnestoreCredentialFiles(): OnestoreCredentialFile[] {
  const out: OnestoreCredentialFile[] = [];
  if (fs.existsSync(DEFAULT_PATH)) {
    try {
      const c = parseCreds(readCredentialFileSync(DEFAULT_PATH), DEFAULT_PATH);
      out.push({ clientId: c.clientId, path: DEFAULT_PATH, default: true, readable: true });
    } catch {
      out.push({ clientId: '(default)', path: DEFAULT_PATH, default: true, readable: false });
    }
  }
  let files: string[] = [];
  try {
    files = fs.readdirSync(APPS_DIR).filter((f) => f.endsWith('.json')).sort();
  } catch {
    // 디렉터리가 없으면 앱별 자격이 없는 것
  }
  for (const file of files) {
    const filePath = path.join(APPS_DIR, file);
    try {
      const c = parseCreds(readCredentialFileSync(filePath), filePath);
      out.push({ clientId: c.clientId, path: filePath, default: false, readable: true });
    } catch {
      out.push({ clientId: file.slice(0, -5), path: filePath, default: false, readable: false });
    }
  }
  return out;
}

export function defaultCredentialPath(): string {
  return DEFAULT_PATH;
}
