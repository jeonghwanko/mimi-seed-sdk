import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardManifest, planIdentity, applyVersionBump, planVersionBump, resolveVersionBump, writeVersion } from '../deploy-version.js';

let root: string;
let remote: string;
let repo: string;
let other: string;

const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
const commitAll = (cwd: string, message: string) => { run(cwd, 'add', '-A'); run(cwd, 'commit', '-q', '-m', message); };
const versionFile = () => path.join(repo, 'build-version.json');
const readVersion = () => JSON.parse(fs.readFileSync(versionFile(), 'utf8')) as Record<string, number>;
const config = () => resolveVersionBump('android', repo)!;
const ORIGINAL = '{\n    "androidVersionCode": 41,\n    "iosBuildNumber": 7,\n    "note": "keep"\n}\n';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-version-test-'));
  // 개발자 전역 git 설정(서명, 훅)이 픽스처를 깨지 않게 격리한다.
  const globalConfig = path.join(root, 'gitconfig');
  fs.writeFileSync(globalConfig, '[user]\n\tname = Example\n\temail = dev@example.com\n[init]\n\tdefaultBranch = main\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  remote = path.join(root, 'remote.git');
  repo = path.join(root, 'repo');
  other = path.join(root, 'other');
  run(root, 'init', '-q', '--bare', remote);
  run(root, 'clone', '-q', remote, repo);
  run(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  fs.writeFileSync(path.join(repo, '.mimi-seed.json'), JSON.stringify({
    release: { versionCode: { file: 'build-version.json', android: 'androidVersionCode', ios: 'iosBuildNumber' } },
  }));
  fs.writeFileSync(versionFile(), ORIGINAL);
  commitAll(repo, 'chore: init');
  run(repo, 'push', '-q', '-u', 'origin', 'main');
  run(root, 'clone', '-q', remote, other);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('release.versionCode 매니페스트', () => {
  const write = (value: unknown) => fs.writeFileSync(path.join(repo, '.mimi-seed.json'), JSON.stringify(value));
  it('플랫폼별 키를 읽고, 키가 없는 플랫폼은 올리지 않는다', () => {
    expect(resolveVersionBump('ios', repo)).toMatchObject({ file: 'build-version.json', key: 'iosBuildNumber' });
    write({ release: { versionCode: { file: 'build-version.json', android: 'androidVersionCode' } } });
    expect(resolveVersionBump('ios', repo)).toBeNull();
    write({ services: {} });
    expect(resolveVersionBump('android', repo)).toBeNull();
  });
  it.each([
    { release: [] }, { release: { versionCode: 'x' } }, { release: { versionCode: { android: 'a' } } },
    { release: { versionCode: { file: '', android: 'a' } } }, { release: { versionCode: { file: 'v.json', android: 3 } } },
    { release: { versionCode: { file: 'v.json', android: 'a', extra: true } } },
    { release: { versionCode: { file: '/etc/v.json', android: 'a' } } },
    { release: { versionCode: { file: '../v.json', android: 'a' } } },
  ])('잘못된 설정은 실패로 막는다: %j', value => {
    write(value);
    expect(() => resolveVersionBump('android', repo)).toThrow();
  });
  it('손상된 매니페스트는 건너뛰지 않는다', () => {
    fs.writeFileSync(path.join(repo, '.mimi-seed.json'), '{');
    expect(() => resolveVersionBump('android', repo)).toThrow();
  });
  it.skipIf(process.platform === 'win32')('저장소 밖을 가리키는 링크를 거절한다', () => {
    fs.writeFileSync(path.join(root, 'outside.json'), '{"androidVersionCode": 1}');
    fs.symlinkSync(path.join(root, 'outside.json'), path.join(repo, 'link.json'));
    write({ release: { versionCode: { file: 'link.json', android: 'androidVersionCode' } } });
    expect(() => resolveVersionBump('android', repo)).toThrow();
  });
  it('rejects misspelled platform keys, noncanonical versions and removal of tracked settings', () => {
    const versionCode = { file: 'build-version.json', ios: 'iosBuildNumber' };
    write({ release: { versionCode, appVersion: { iOS: 'marketing' } } });
    expect(() => resolveVersionBump('ios', repo)).toThrow();
    write({ release: { versionCode, appVersion: { ios: 'marketing' } } });
    fs.writeFileSync(versionFile(), JSON.stringify({ ...readVersion(), marketing: '01.2.3' }));
    expect(() => resolveVersionBump('ios', repo)).toThrow();
    write({ services: { jenkins: { jobIos: 'other' } } });
    expect(() => guardManifest(repo)).toThrow();
    run(repo, 'rm', '-f', '.mimi-seed.json');
    expect(() => guardManifest(repo)).toThrow();
  });
  it('pins release, destination, revision and code before modifying Git', () => {
    const target = { platform: 'ios', ref: 'main', controller: 'https://example.org', job: 'mobile', strict: true };
    const bump = { ...planVersionBump(resolveVersionBump('ios', repo)!), appVersion: '1.2.3', storeId: '123' };
    expect(() => planIdentity(bump, { ...target, release: '1.2.4' })).toThrow();
    expect(() => planIdentity(bump, { ...target, assetsTarget: '124' })).toThrow();
    const plan = planIdentity(bump, target);
    expect(plan.planId).not.toBe(planIdentity(bump, { ...target, job: 'other' }).planId);
    expect(plan.planId).not.toBe(planIdentity({ ...bump, next: 9 }, target).planId);
    const opts = { platform: 'ios' as const, ref: 'main', sourceCommit: plan.sourceCommit, approvedCode: 8 };
    expect(() => applyVersionBump(bump, { ...opts, approvedCode: 9 })).toThrow();
    fs.writeFileSync(path.join(other, 'note'), 'new revision');
    commitAll(other, 'change remote');
    run(other, 'push', 'origin', 'main');
    expect(() => applyVersionBump(bump, opts)).toThrow();
    expect(run(repo, 'rev-parse', 'HEAD')).toBe(plan.sourceCommit);
    expect(readVersion().iosBuildNumber).toBe(7);
  });
  it('pins the app version and rejects an uncommitted release target', () => {
    const manifest = { release: { versionCode: { file: 'build-version.json', ios: 'iosBuildNumber' }, appVersion: { ios: 'iosVersion' } } };
    write(manifest);
    fs.writeFileSync(versionFile(), JSON.stringify({ ...readVersion(), iosVersion: '1.0.2' }));
    commitAll(repo, 'pin version');
    run(repo, 'push', 'origin', 'main');
    const plan = resolveVersionBump('ios', repo)!;
    expect(planVersionBump(plan)).toMatchObject({ appVersion: '1.0.2', next: 8 });
    write({ ...manifest, services: { jenkins: { jobIos: 'local-only' } } });
    expect(() => applyVersionBump(plan, { platform: 'ios', ref: 'main' })).toThrow(/mimi-seed/);
    expect(readVersion().iosBuildNumber).toBe(7);
  });
  it('계획은 현재 값과 다음 값을 보여주고 파일을 바꾸지 않는다', () => {
    expect(planVersionBump(config())).toMatchObject({ current: 41, next: 42 });
    expect(planVersionBump(config(), 50)).toMatchObject({ current: 41, next: 50 });
    expect(() => planVersionBump(config(), 41)).toThrow(/41/);
    expect(fs.readFileSync(versionFile(), 'utf8')).toBe(ORIGINAL);
  });
  it('현재 값이 양의 정수가 아니면 실패한다', () => {
    fs.writeFileSync(versionFile(), '{"androidVersionCode": "41"}');
    expect(() => planVersionBump(config())).toThrow();
  });
});

describe('버전 번호 올리기', () => {
  it('다음 번호를 쓰고 그 파일만 커밋해 push한다 (형식 유지)', () => {
    fs.writeFileSync(path.join(repo, 'scratch.txt'), 'unrelated');
    const result = applyVersionBump(config(), { platform: 'android', ref: 'main' });
    expect(result).toMatchObject({ current: 41, next: 42 });
    expect(fs.readFileSync(versionFile(), 'utf8')).toBe(ORIGINAL.replace('41', '42'));
    expect(run(repo, 'log', '-1', '--format=%s')).toBe('release(android): androidVersionCode 42');
    expect(run(repo, 'show', '--name-only', '--format=', 'HEAD')).toBe('build-version.json');
    expect(run(remote, 'rev-parse', 'main')).toBe(result.commit);
    expect(fs.existsSync(path.join(repo, 'scratch.txt'))).toBe(true);
  });
  it('--version-code로 준 번호를 쓴다', () => {
    const result = applyVersionBump(config(), { platform: 'android', ref: 'main', requested: 100 });
    expect(result.next).toBe(100);
    expect(readVersion().androidVersionCode).toBe(100);
  });
  it('현재 값 이하의 번호는 아무것도 바꾸지 않고 거절한다', () => {
    const head = run(repo, 'rev-parse', 'HEAD');
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main', requested: 41 })).toThrow(/41/);
    expect(run(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(fs.readFileSync(versionFile(), 'utf8')).toBe(ORIGINAL);
  });
  it('does not commit or push when a fast-forward changes the planned version key', () => {
    fs.writeFileSync(path.join(other, '.mimi-seed.json'), JSON.stringify({
      release: { versionCode: { file: 'build-version.json', android: 'iosBuildNumber' } },
    }));
    commitAll(other, 'remap key');
    run(other, 'push', '-q', 'origin', 'main');
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main' })).toThrow();
    expect(readVersion().androidVersionCode).toBe(41);
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('remap key');
  });
  it('rechecks the CI plan after fast-forward and before any version write', () => {
    fs.writeFileSync(path.join(other, 'target'), 'new-job');
    commitAll(other, 'change target');
    run(other, 'push', '-q', 'origin', 'main');
    const validatePlan = vi.fn(() => !fs.existsSync(path.join(repo, 'target')));
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main', validatePlan })).toThrow();
    expect(validatePlan).toHaveBeenCalledOnce();
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('change target');
  });
  it('origin보다 뒤처졌으면 fast-forward 후 origin의 값에서 올린다', () => {
    fs.writeFileSync(path.join(other, 'build-version.json'), ORIGINAL.replace('41', '60'));
    commitAll(other, 'chore: newer');
    run(other, 'push', '-q', 'origin', 'main');
    const result = applyVersionBump(config(), { platform: 'android', ref: 'main' });
    expect(result).toMatchObject({ current: 60, next: 61 });
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('release(android): androidVersionCode 61');
  });
  it('브랜치가 --ref와 다르면 거절한다', () => {
    run(repo, 'switch', '-q', '-c', 'feature');
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main' })).toThrow(/feature/);
    expect(readVersion().androidVersionCode).toBe(41);
  });
  it('버전 파일이 수정돼 있거나 스테이징된 변경이 있으면 거절한다', () => {
    fs.writeFileSync(versionFile(), ORIGINAL.replace('"keep"', '"edited"'));
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main' })).toThrow(/build-version\.json/);
    fs.writeFileSync(versionFile(), ORIGINAL);
    fs.writeFileSync(path.join(repo, 'staged.txt'), 'x');
    run(repo, 'add', 'staged.txt');
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main' })).toThrow();
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('chore: init');
  });
  it('기록이 갈라졌으면 거절한다', () => {
    fs.writeFileSync(path.join(other, 'a.txt'), 'remote');
    commitAll(other, 'chore: remote');
    run(other, 'push', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'local');
    commitAll(repo, 'chore: local');
    const head = run(repo, 'rev-parse', 'HEAD');
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main' })).toThrow();
    expect(run(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(readVersion().androidVersionCode).toBe(41);
  });
  it('push하지 않은 로컬 커밋이 있으면 함께 내보내지 않고 거절한다', () => {
    fs.writeFileSync(path.join(repo, 'b.txt'), 'local');
    commitAll(repo, 'chore: local');
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main' })).toThrow();
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('chore: init');
  });
  it('push가 실패하면 로컬 커밋과 파일을 되돌린다', () => {
    const head = run(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(() => applyVersionBump(config(), { platform: 'android', ref: 'main' })).toThrow(/push/);
    expect(run(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(fs.readFileSync(versionFile(), 'utf8')).toBe(ORIGINAL);
    expect(run(repo, 'status', '--porcelain')).toBe('');
  });
});

describe('버전 파일 쓰기', () => {
  it('압축된 JSON과 줄바꿈 없음도 그대로 둔다', () => {
    expect(writeVersion('{"a":1,"v":9}', 'v', 9, 10)).toBe('{"a":1,"v":10}');
  });
  it('같은 키가 중첩돼 있으면 들여쓰기·끝 줄바꿈을 지켜 다시 쓴다', () => {
    const raw = '{\n\t"nested": { "v": 9 },\n\t"v": 9\n}\n';
    const out = writeVersion(raw, 'v', 9, 10);
    expect(JSON.parse(out)).toEqual({ nested: { v: 9 }, v: 10 });
    expect(out).toBe('{\n\t"nested": {\n\t\t"v": 9\n\t},\n\t"v": 10\n}\n');
  });
});
