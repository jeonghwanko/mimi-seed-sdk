// The 403 caller line is only useful if it is wired to the auth object the call really used.
// These tests go through a real google-auth-library JWT and the wrapped `playstore` proxy, so an
// args[0]/args[1] convention mismatch shows up here rather than as a silently missing line.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-caller-'));
vi.mock('node:os', async (orig) => {
  const real = await orig<typeof import('node:os')>();
  return { ...real, default: { ...real, homedir: () => home }, homedir: () => home };
});

const denied = Object.assign(new Error('Request failed with status code 403'), {
  code: 403,
  response: { data: { error: { message: 'The caller does not have permission' } } },
});
vi.mock('../playstore/tools.js', () => ({
  getAppDetails: vi.fn(async () => { throw denied; }),
  verifyServiceAccountJson: vi.fn(async () => { throw denied; }),
}));

const { newJWT } = await import('../lib/google-auth-lite.js');
const { describePlayCaller } = await import('../playstore/caller.js');
const { playstore } = await import('../registers/playstore/shared.js');

const SA = 'play-ci@example-project.iam.gserviceaccount.com';
const jwt = () => newJWT({ email: SA, key: 'not-a-real-key', scopes: [] });
const saDir = path.join(home, '.mimi-seed', 'play-service-accounts');

beforeEach(() => fs.rmSync(saDir, { recursive: true, force: true }));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('describePlayCaller with a real JWT', () => {
  it('no per-package SA file -> default source', () => {
    expect(describePlayCaller(jwt(), 'com.example.newapp')).toEqual({ kind: 'service-account', email: SA, source: 'default' });
  });
  it('per-package SA file present -> package source', () => {
    fs.mkdirSync(saDir, { recursive: true });
    fs.writeFileSync(path.join(saDir, 'com.example.app.json'), '{}');
    expect(describePlayCaller(jwt(), 'com.example.app')).toMatchObject({ source: 'package' });
  });
});

describe('wrapped playstore proxy', () => {
  it('a 403 names the SA and the default-SA fallback', async () => {
    const err = await (playstore.getAppDetails as unknown as (a: unknown, p: string) => Promise<unknown>)(jwt(), 'com.example.newapp')
      .catch((e: Error) => e);
    const m = (err as Error).message;
    expect(m).toContain(SA);
    expect(m).toContain('com.example.newapp');
    expect(m).toContain('playstore_register_service_account');
  });
  it('a call whose first argument is not an auth client gets no caller line rather than a wrong one', async () => {
    const err = await (playstore.verifyServiceAccountJson as unknown as (j: string, p: string) => Promise<unknown>)('{}', 'com.example.app')
      .catch((e: Error) => e);
    const m = (err as Error).message;
    expect(m).toContain('The caller does not have permission');
    expect(m).not.toContain('OAuth');
    expect(m).not.toContain(SA);
  });
});
