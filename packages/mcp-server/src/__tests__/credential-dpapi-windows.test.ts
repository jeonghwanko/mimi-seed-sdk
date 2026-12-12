import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DPAPI_KEY_FILE, osCreateDataKey, osDataKeySource, type DataKeyLookup } from '#core/credential-keystore.js';

// 이 파일에서만 실제 PowerShell 콜드 스타트에 여유를 준다. 명령, 입출력, 종료 결과는 그대로다.
// 제품의 제한과 실패 처리는 credential-dpapi.test.ts에서 매 OS마다 검증한다.
const nativeTimeout = vi.hoisted(() => 60_000);
vi.mock('node:child_process', async (importOriginal) => {
  const child = await importOriginal<typeof import('node:child_process')>();
  return {
    ...child,
    spawnSync(command: string, args: string[], options: import('node:child_process').SpawnSyncOptions) {
      return child.spawnSync(command, args, command === 'powershell.exe' ? { ...options, timeout: nativeTimeout } : options);
    },
  };
});

function dpapiKey(result: DataKeyLookup): Buffer {
  if (result.state === 'unavailable') throw new Error(result.reason);
  if (result.state !== 'ok' || result.backend !== 'Windows DPAPI') throw new Error('Expected a Windows DPAPI key');
  return result.key;
}

describe.runIf(process.platform === 'win32')('Windows DPAPI', () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-dpapi-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('LOCALAPPDATA', home);
    vi.stubEnv('APPDATA', home);
    vi.stubEnv('PSModuleAnalysisCachePath', path.join(home, 'ModuleAnalysisCache'));
    const systemRoot = process.env.SystemRoot;
    if (systemRoot) vi.stubEnv('PSModulePath', path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('Windows: DPAPI 로 보호한 키 파일을 PowerShell 로 열어 같은 키를 얻는다', () => {
    const key = randomBytes(32);
    const protect = [
      'Add-Type -AssemblyName System.Security',
      '$in = [Console]::In.ReadToEnd().Trim()',
      "$out = [System.Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($in), $null, 'CurrentUser')",
      '[Console]::Out.Write([Convert]::ToBase64String($out))',
    ].join('; ');
    const made = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', protect], {
      input: key.toString('base64'), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    if (made.error) throw made.error;
    expect(made.status).toBe(0);
    fs.mkdirSync(path.join(home, '.mimi-seed'), { recursive: true });
    fs.writeFileSync(path.join(home, '.mimi-seed', DPAPI_KEY_FILE), made.stdout);
    expect(dpapiKey(osDataKeySource(home, 'win32')).equals(key)).toBe(true);
  }, 2 * nativeTimeout + 10_000);

  // 두 번째 생성은 EEXIST를 만나 기존 키를 읽어야 한다. 두 번의 생성·조회와 마지막 단독 조회까지 다섯 번 실행한다.
  it('Windows: 이미 키가 있으면 새로 만들지 않고 있는 DPAPI 키를 돌려준다', () => {
    const first = dpapiKey(osCreateDataKey(home, 'win32'));
    const second = dpapiKey(osCreateDataKey(home, 'win32'));
    expect(first.equals(second)).toBe(true);
    expect(dpapiKey(osDataKeySource(home, 'win32')).equals(first)).toBe(true);
    expect(fs.readdirSync(path.join(home, '.mimi-seed')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  }, 5 * nativeTimeout + 10_000);
});
