import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `mimi-seed tools` (tools-cli.ts) — 메뉴는 한 서버의 도구만 보인다. 소셜 도구는 별도 서버라
 * 메인 서버의 MIMI_SEED_TOOLS 에 넣으면 기동이 거부된다 (social-server.ts).
 */
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function run(args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/tools-cli.ts', ...args], {
    cwd: PKG,
    encoding: 'utf8',
    input: '',
    timeout: 60_000,
    env: { ...process.env, MIMI_SEED_LANG: 'en', CI: '1' },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe('mimi-seed tools', () => {
  it('기본은 메인 서버 메뉴 — 소셜 서비스는 고를 수 없다', () => {
    expect(run(['--select', 'threads']).status).toBe(1);
  }, 120_000);

  it('기본 메뉴에서 메인 서버의 서비스는 고를 수 있다', () => {
    expect(run(['--select', 'ga4']).stdout).toContain('ga4_run_report');
  }, 120_000);

  it('--server social 은 소셜 서버의 서비스와 도구를 낸다', () => {
    const r = run(['--server', 'social', '--select', 'threads']);
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { tools: string[] };
    expect(out.tools).toContain('threads_post');
    expect(out.tools).not.toContain('ga4_run_report');
  }, 120_000);

  it('모르는 서버는 사용법을 보이고 실패한다', () => {
    const r = run(['--server', 'nope']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('--server social');
  }, 120_000);
});
