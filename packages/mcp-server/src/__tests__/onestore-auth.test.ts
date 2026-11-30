import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';
import { isEncryptableCredential, listCredentialFiles } from '#core/credential-store.js';

const home = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const p = await import('node:path');
  return { dir: fs.mkdtempSync(p.join(os.tmpdir(), 'onestore-auth-')) };
});

vi.mock('node:os', async (orig) => {
  const actual = await orig<typeof import('node:os')>();
  return { ...actual, default: { ...actual, homedir: () => home.dir }, homedir: () => home.dir };
});

import {
  assertClientId,
  credentialPathForClient,
  defaultCredentialPath,
  getOnestoreCredentials,
  listOnestoreCredentialFiles,
  requireOnestoreCredentials,
  saveOnestoreCredentials,
} from '../auth/onestore-auth.js';

afterAll(() => rmSync(home.dir, { recursive: true, force: true }));

const secret = randomUUID();

beforeEach(() => {
  rmSync(path.join(home.dir, '.mimi-seed'), { recursive: true, force: true });
});

describe('원스토어 자격증명 저장', () => {
  it('clientId 경로 구분자와 빈 값은 거부한다', () => {
    expect(() => assertClientId('../evil')).toThrow(/clientId/);
    expect(() => assertClientId('a/b')).toThrow(/clientId/);
    expect(() => assertClientId('')).toThrow(/clientId/);
    expect(assertClientId('com.example.app')).toBe('com.example.app');
    expect(assertClientId('PID-123_abc')).toBe('PID-123_abc');
  });

  it('첫 저장은 ~/.mimi-seed/onestore.json 에 0600 으로 쓴다', () => {
    const saved = saveOnestoreCredentials({
      clientId: 'PID-ONE',
      clientSecret: secret,
      environment: 'commercial',
      marketCode: 'MKT_ONE',
      packageName: 'com.example.app',
    });
    expect(saved).toBe(defaultCredentialPath());
    expect(saved.startsWith(home.dir)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(saved).mode & 0o777).toBe(0o600);
    const raw = readFileSync(saved, 'utf8');
    expect(raw).toContain('PID-ONE');
    expect(raw).toContain(secret);
    expect(getOnestoreCredentials()).toMatchObject({
      clientId: 'PID-ONE',
      clientSecret: secret,
      environment: 'commercial',
      marketCode: 'MKT_ONE',
      packageName: 'com.example.app',
    });
  });

  it('다른 clientId 를 추가하면 기본 파일을 덮지 않고 앱별 파일에 저장한다', () => {
    saveOnestoreCredentials({
      clientId: 'PID-ONE',
      clientSecret: secret,
      environment: 'commercial',
      marketCode: 'MKT_ONE',
    });
    const second = saveOnestoreCredentials({
      clientId: 'PID-TWO',
      clientSecret: randomUUID(),
      environment: 'sandbox',
      marketCode: 'MKT_GLB',
    });
    expect(second).toBe(credentialPathForClient('PID-TWO'));
    expect(getOnestoreCredentials()?.clientId).toBe('PID-ONE');
    expect(getOnestoreCredentials('PID-TWO')).toMatchObject({
      clientId: 'PID-TWO',
      environment: 'sandbox',
      marketCode: 'MKT_GLB',
    });
  });

  it('앱별 파일이 깨져 있으면 기본 파일로 폴백하지 않는다', () => {
    saveOnestoreCredentials({
      clientId: 'PID-ONE',
      clientSecret: secret,
      environment: 'commercial',
      marketCode: 'MKT_ONE',
    });
    const perApp = credentialPathForClient('PID-BROKEN');
    mkdirSync(path.dirname(perApp), { recursive: true });
    writeFileSync(perApp, JSON.stringify({ clientId: 'PID-BROKEN', clientSecret: secret }).slice(0, -1));
    expect(() => getOnestoreCredentials('PID-BROKEN')).toThrow(perApp);
    try {
      getOnestoreCredentials('PID-BROKEN');
    } catch (e) {
      expect(String(e)).not.toContain(secret);
    }
    // 다른 앱의 기본 비밀을 가져오면 안 된다
    expect(() => getOnestoreCredentials('PID-BROKEN')).toThrow();
  });

  it('없는 clientId 를 고르면 다른 앱의 기본 자격으로 침묵 폴백하지 않는다', () => {
    saveOnestoreCredentials({
      clientId: 'PID-ONE',
      clientSecret: secret,
      environment: 'commercial',
      marketCode: 'MKT_ONE',
    });
    expect(getOnestoreCredentials('PID-MISSING')).toBeNull();
    expect(() => requireOnestoreCredentials('PID-MISSING')).toThrow(/mimi-seed auth onestore/);
  });

  it('목록은 깨진 파일을 readable: false 로 남기고 시크릿을 싣지 않는다', () => {
    saveOnestoreCredentials({
      clientId: 'PID-ONE',
      clientSecret: secret,
      environment: 'commercial',
      marketCode: 'MKT_ONE',
    });
    const perApp = credentialPathForClient('PID-BROKEN');
    mkdirSync(path.dirname(perApp), { recursive: true });
    writeFileSync(perApp, JSON.stringify({ clientSecret: secret }).slice(0, -1));
    const list = listOnestoreCredentialFiles();
    expect(list.some((c) => c.clientId === 'PID-ONE' && c.readable && c.default)).toBe(true);
    const broken = list.find((c) => c.clientId === 'PID-BROKEN');
    expect(broken).toMatchObject({ readable: false, default: false });
    expect(JSON.stringify(list)).not.toContain(secret);
  });

  it('rejects an app credential file whose client ID does not match its filename', () => {
    const file = credentialPathForClient('PID-TWO');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({
      clientId: 'PID-ONE', clientSecret: secret, environment: 'sandbox', marketCode: 'MKT_ONE',
    }));
    expect(() => getOnestoreCredentials('PID-TWO')).toThrow(file);
    expect(listOnestoreCredentialFiles()).toEqual([{ clientId: 'PID-TWO', path: file, default: false, readable: false }]);
  });

  it.each([{ environment: 'sand-box', marketCode: 'MKT_ONE' }, { environment: 'sandbox', marketCode: 'unknown' }])(
    'rejects invalid environment or market values instead of using production defaults',
    (settings) => {
      const file = defaultCredentialPath();
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ clientId: 'PID-ONE', clientSecret: secret, ...settings }));
      expect(() => getOnestoreCredentials()).toThrow(file);
    },
  );

  it('includes default and per-app OAuth credentials in encryption and migration', () => {
    const creds = { clientId: 'PID-ONE', clientSecret: secret, environment: 'sandbox', marketCode: 'MKT_ONE' } as const;
    const standard = saveOnestoreCredentials(creds);
    const app = saveOnestoreCredentials({ ...creds, clientId: 'PID-TWO' });
    expect(isEncryptableCredential('onestore.json')).toBe(true);
    expect(isEncryptableCredential('onestore-apps/PID-TWO.json')).toBe(true);
    expect(listCredentialFiles(home.dir)).toEqual(expect.arrayContaining([standard, app]));
  });
});

