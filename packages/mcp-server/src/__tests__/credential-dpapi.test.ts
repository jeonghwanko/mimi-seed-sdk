import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { osCreateDataKey, osDataKeySource } from '#core/credential-keystore.js';

const child = vi.hoisted(() => ({ spawnSync: vi.fn() }));
vi.mock('node:child_process', () => child);

describe('Windows DPAPI 프로세스 오류', () => {
  let home: string;
  beforeEach(() => {
    child.spawnSync.mockReset();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-dpapi-test-'));
    fs.mkdirSync(path.join(home, '.mimi-seed'));
    fs.writeFileSync(path.join(home, '.mimi-seed', '.data-key.dpapi'), 'example');
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it.each([['생성', osCreateDataKey], ['조회', osDataKeySource]] as const)('%s 실행 시간은 20초로 제한하며 시간 초과 시 재시도하지 않는다', (_, operation) => {
    child.spawnSync.mockReturnValue({ error: { code: 'ETIMEDOUT' }, status: null });
    const result = operation(home, 'win32');
    expect(child.spawnSync.mock.calls.length).toBe(1);
    expect(child.spawnSync.mock.calls[0][2].timeout).toBe(20_000);
    expect(result).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('시간 초과') });
  });

  it.each([
    ['명령 없음', { error: { code: 'ENOENT' }, status: null }],
    ['명령 실패', { status: 1, stderr: 'ETIMEDOUT' }],
    ['잘못된 키', { status: 0, stdout: 'invalid' }],
  ])('%s 오류는 재시도하지 않는다', (_, response) => {
    child.spawnSync.mockReturnValue(response);
    const result = osDataKeySource(home, 'win32');
    expect(result.state).toBe('unavailable');
    expect(child.spawnSync.mock.calls.length).toBe(1);
    if (result.state === 'unavailable') expect(result.reason).not.toContain('시간 초과');
  });
});
