import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cliActivity, cmdTelemetry, offerTelemetry, telemetryNotice, usageRun } from '../telemetry.js';
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-usage-test-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.stubEnv('MIMI_SEED_TELEMETRY', undefined);
  for (const name of ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'JENKINS_URL', 'BUILD_BUILDID', 'CIRCLECI', 'BUILDKITE', 'BITBUCKET_BUILD_NUMBER', 'TF_BUILD', 'TEAMCITY_VERSION', 'TRAVIS', 'CODEBUILD_BUILD_ID', 'DRONE', 'VERCEL', 'NETLIFY', 'MIMI_SEED_AUTOMATED']) vi.stubEnv(name, undefined);
  vi.stubEnv('MIMI_SEED_WEB_BASE', undefined);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }); });
describe('optional usage privacy', () => {
  it('default and explicit off make no network or identity writes', async () => {
    await usageRun('check', home)('completed');
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(home, '.mimi-seed'))).toBe(false);
    vi.stubEnv('MIMI_SEED_TELEMETRY', '1');
    await usageRun('check', home)('completed');
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(home, '.mimi-seed'))).toBe(false);
    vi.stubEnv('MIMI_SEED_TELEMETRY', undefined);
    cmdTelemetry(['on']);
    await usageRun('check', home)('completed');
    expect(fetch).toHaveBeenCalledWith('https://mimi-seed.oddbout.com/api/sdk-usage', expect.anything());
    vi.mocked(fetch).mockClear();
    cmdTelemetry(['off']);
    await usageRun('check', home)('completed');
    expect(fetch).not.toHaveBeenCalled();
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://console.example.test');
    vi.stubEnv('MIMI_SEED_TELEMETRY', '0');
    await usageRun('check', home)('completed');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('projects are salted, payload excludes report secrets, and network failure is harmless', async () => {
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://console.example.test');
    cmdTelemetry(['on']);
    await usageRun('check', path.join(home, 'private-project'))('completed', {
      projectPath: '/private/source', checkedAt: '', platforms: ['android'],
      identifiers: { androidPackageNames: ['com.example.secret'], iosBundleIds: [] },
      counts: { blocker: 1, warning: 0, info: 0 }, coverage: { checked: [], unresolved: [], requiresStoreConnection: [] },
      findings: [{ code: 'target_sdk_outdated', severity: 'blocker', title: 'private title', detail: 'private secret', file: '/private/file' }],
    });
    const calls = vi.mocked(fetch).mock.calls;
    const payload = JSON.parse(calls[0][1]!.body as string);
    expect(payload.projectId).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.codes).toEqual(['target_sdk_outdated']);
    expect(JSON.stringify(payload)).not.toMatch(/private|com\.example/);
    vi.mocked(fetch).mockRejectedValue(new Error('network down'));
    await expect(usageRun('check', home)('failed')).resolves.toBeUndefined();
    expect(calls[0][1]!.redirect).toBe('error');
    vi.mocked(fetch).mockClear();
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://other.example.test');
    await usageRun('check', home)('completed');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects an invalid explicit address without falling back to the public collector', () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'http://invalid.example.test');
    cmdTelemetry(['on']);
    expect(process.exitCode).toBe(1);
    expect(String(stderr.mock.calls[0]?.[0])).toMatch(/MIMI_SEED_WEB_BASE/);
    expect(fs.existsSync(path.join(home, '.mimi-seed', 'telemetry.json'))).toBe(false);
    expect(telemetryNotice()).toBe('');
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://console.example.test');
    expect(telemetryNotice()).not.toBe('');
    process.exitCode = undefined;
  });
  it('a one-off MIMI_SEED_TELEMETRY=1 against another console does not overwrite the saved consent', async () => {
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://a.example.test');
    cmdTelemetry(['on']);
    const file = path.join(home, '.mimi-seed', 'telemetry.json');
    const saved = fs.readFileSync(file, 'utf8');
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://b.example.test');
    vi.stubEnv('MIMI_SEED_TELEMETRY', '1');
    await usageRun('check', home)('completed');
    expect(fetch).toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
    vi.stubEnv('MIMI_SEED_WEB_BASE', 'https://a.example.test');
    vi.stubEnv('MIMI_SEED_TELEMETRY', undefined);
    expect(telemetryNotice()).toBe('');
    vi.stubEnv('MIMI_SEED_TELEMETRY', '1');
    cmdTelemetry(['off']);
    vi.mocked(fetch).mockClear();
    await usageRun('setup', home)('completed');
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('setup asks once on a terminal and a blank answer declines without creating an ID', async () => {
  const ask = vi.fn().mockResolvedValue('');
  vi.stubEnv('CI', 'true');
  const tty = [process.stdin, process.stdout].map(stream => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
  try {
    for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
    await offerTelemetry(ask);
    expect(ask).not.toHaveBeenCalled();
    vi.stubEnv('CI', undefined);
    await offerTelemetry(ask);
    await offerTelemetry(ask);
    expect(ask).toHaveBeenCalledOnce();
    expect(JSON.parse(fs.readFileSync(path.join(home, '.mimi-seed', 'telemetry.json'), 'utf8'))).toEqual({ enabled: false });
    expect(cliActivity('init')).toBeUndefined();
  } finally {
    [process.stdin, process.stdout].forEach((stream, i) => {
      const descriptor = tty[i];
      if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
      else Reflect.deleteProperty(stream, 'isTTY');
    });
  }
});

it('requires fresh consent, shares the check identity and cancels in-flight events after reset', async () => {
  const file = path.join(home, '.mimi-seed', 'telemetry.json');
  cmdTelemetry(['on']);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete saved.scope;
  fs.writeFileSync(file, JSON.stringify(saved));
  expect(cliActivity('init')).toBeUndefined();
  cmdTelemetry(['on']);
  expect(cliActivity('telemetry')).toBeUndefined();
  await usageRun('check', home)('completed');
  await cliActivity('doctor')?.();
  const payloads = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(payloads[1]).toEqual({ schema: 2, installationId: payloads[0].installationId, runId: expect.any(String), command: 'doctor', ci: false });
  const finish = cliActivity('init');
  cmdTelemetry(['off']);
  cmdTelemetry(['on']);
  await finish?.();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('never transmits malformed stored identifiers, repairs them only on explicit consent', async () => {
  const file = path.join(home, '.mimi-seed', 'telemetry.json');
  cmdTelemetry(['on']);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const patch of [{ installationId: 'private-text' }, { salt: '' }, { enabled: 'true' }, { scope: 'unknown' }]) {
    const corrupt = JSON.stringify({ ...saved, ...patch });
    fs.writeFileSync(file, corrupt);
    await usageRun('check', home)('completed');
    expect(cliActivity('doctor')).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, 'utf8')).toBe(corrupt);
  }
  cmdTelemetry(['on']);
  vi.stubEnv('MIMI_SEED_AUTOMATED', '1');
  await cliActivity('doctor')?.();
  const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
  expect(body.installationId).not.toBe(saved.installationId);
  expect(body.ci).toBe(true);
});
