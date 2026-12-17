import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  link: vi.fn(), config: vi.fn(), jenkins: vi.fn(), migrate: vi.fn(), ci: vi.fn(), save: vi.fn(),
  gh: vi.fn(), gl: vi.fn(), poll: vi.fn(), bin: vi.fn(), project: vi.fn(),
}));
vi.mock('../config.js', () => ({ getEffectiveConfig: mocks.config }));
// CI 테스트가 실행 디렉터리나 상위 폴더의 실제 프로젝트 연결에 의존하지 않도록 한다.
vi.mock('../project-link.js', async importOriginal => ({
  ...await importOriginal<typeof import('../project-link.js')>(), findProjectLink: mocks.link,
}));
vi.mock('../jenkins-config.js', () => ({ loadJenkinsConfig: mocks.jenkins, migrateLegacyJenkins: mocks.migrate }));
vi.mock('../ci-providers.js', () => ({ loadCiProviderConfig: mocks.ci, saveCiProviderConfig: mocks.save,
  ghTriggerWorkflow: mocks.gh, glTriggerPipeline: mocks.gl, ghPollRun: mocks.poll, glPollPipeline: mocks.poll }));
vi.mock('../mcp-bin.js', () => ({ runMcpBin: mocks.bin }));
vi.mock('../jenkins-project.js', async importOriginal => ({
  ...await importOriginal<typeof import('../jenkins-project.js')>(), resolveProjectJenkins: mocks.project,
}));
import { cmdDeploy, parseArgs } from '../deploy.js';
import { jenkinsBuildParameters } from '../jenkins-project.js';

describe('배포 안전 경계', () => {
  let home: string;
  beforeEach(() => {
    vi.resetAllMocks();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'jenkins-home-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.useFakeTimers();
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, options?: RequestInit) => {
      if (String(input).endsWith('/api/deploy/runs')) {
        const body = JSON.parse(String(options?.body));
        return Response.json({ jobId: body.runId, appId: body.appId, platform: body.platform,
          status: body.action === 'ready' ? 'ready' : body.action });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }));
    mocks.config.mockResolvedValue({ webBase: 'https://example.com', token: 'example-token' });
    mocks.jenkins.mockReturnValue({ url: 'https://ci.example.com', username: 'test', token: 'example-token' });
    mocks.project.mockReturnValue({ job: 'team/mobile', source: '.mimi-seed.json' });
    mocks.ci.mockReturnValue({ provider: 'github', owner: 'example', repo: 'app' });
  });
  afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each(['jenkins', 'github', 'gitlab'])('dry-run은 %s 빌드·인증·설정·서버를 호출하지 않는다', async ci => {
    await cmdDeploy(['--dry-run', '--ci', ci, '--app', 'example-app', '--version-code', '900']);
    expect(fetch).not.toHaveBeenCalled();
    for (const fn of [mocks.config, mocks.migrate, mocks.save, mocks.gh, mocks.gl, mocks.bin]) expect(fn).not.toHaveBeenCalled();
  });
  it('skip-build dry-run도 원격 배포 요청을 보내지 않는다', async () => {
    await cmdDeploy(['--dry-run', '--skip-build']);
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.config).not.toHaveBeenCalled();
  });
  it.each(['setup-jenkins', 'setup-github', 'setup-gitlab'])('dry-run과 %s 혼합은 쓰기 전에 거절한다', async setup => {
    await expect(cmdDeploy(['--dry-run', setup])).rejects.toThrow('dry-run');
    expect(mocks.bin).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each([['--yes'], ['--app', 'example-app']])('명시적 앱과 승인 없이는 빌드하지 않는다: %j', async (...args) => {
    await expect(cmdDeploy(args)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('강제 CI 제공자가 저장된 제공자와 다르면 run 생성 전에 거절한다', async () => {
    await expect(cmdDeploy(['--yes', '--app', 'example-app', '--version-code', '900',
      '--ci', 'gitlab'])).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.gl).not.toHaveBeenCalled();
  });
  it('저장된 CI 제공자가 알 수 없는 값이면 run 생성 전에 거절한다', async () => {
    mocks.jenkins.mockReturnValue(null);
    mocks.ci.mockReturnValue({ provider: 'unknown', owner: 'example', repo: 'app' });
    await expect(cmdDeploy(['--yes', '--app', 'example-app', '--version-code', '900']))
      .rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    ['--platform', 'both'], ['--ci', 'other'], ['--version-code', 'NaN'], ['--version-code', '0'],
    ['--version-code', '-1'], ['--version-code', '1.5'], ['--version-code', '2100000001'],
    ['--app'], ['--dryrun'], ['--ref', '--yes'],
  ])('잘못된 인자를 부작용 전에 거절한다: %j', (...args) => {
    expect(() => parseArgs(args)).toThrow();
  });

  function mockBuild(result: string | null = 'SUCCESS', number = 41) {
    const ci = [
      new Response('', { status: 201, headers: { Location: 'https://ci.example.com/queue/item/12/' } }),
      Response.json({ building: false, result }),
    ];
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, options?: RequestInit) => {
      if (String(input).endsWith('/api/deploy/runs')) {
        const body = JSON.parse(String(options?.body));
        return Response.json({ jobId: body.runId, appId: body.appId, platform: body.platform,
          status: body.action === 'ready' ? 'ready' : body.action });
      }
      if (String(input).endsWith('/api/deploy')) return new Response('data: {"phase":"done","status":"done","message":"ok"}\n');
      if (String(input).endsWith('/queue/item/12/api/json')) return Response.json({ executable: { number } });
      const next = ci.shift();
      if (!next) throw new Error(`Unexpected fetch: ${String(input)}`);
      return next;
    });
  }
  it.each(['android', 'ios'])('콘솔 없이 프로젝트 Jenkins 잡에 %s 빌드만 요청한다', async platform => {
    mockBuild();
    const run = cmdDeploy(['--yes', '--platform', platform, '--version-code', '900']);
    await vi.advanceTimersByTimeAsync(20_000);
    await run;
    expect(mocks.config).not.toHaveBeenCalled();
    expect(mocks.migrate).not.toHaveBeenCalled();
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls.every(call => String(call[0]).startsWith('https://ci.example.com/'))).toBe(true);
    const params = new URLSearchParams(calls[0][1]?.body as string);
    expect(params.has('MIMI_APP_ID')).toBe(false);
    expect(params.get('VERSION_CODE')).toBe('900');
    expect(params.get('IOS_UPLOAD_TO_TESTFLIGHT')).toBe(String(platform === 'ios'));
    expect(params.get('ANDROID_PUBLISH_TO_GOOGLEPLAY')).toBe(String(platform === 'android'));
    expect(params.get('ANNOUNCE_UPDATE_TO_USERS')).toBe('false');
  });

  it('원격 연결 실패 시 로컬 배포로 바꾸지 않는다', async () => {
    mocks.config.mockResolvedValue(null);
    await expect(cmdDeploy(['--remote', '--app', 'example-app', '--yes', '--version-code', '900'])).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('로컬 자료 점검과 승인은 지정된 버전만 사용하고 콘솔·CI에 연결하지 않는다', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'example-assets-'));
    const original = process.cwd();
    try {
      process.chdir(root);
      fs.mkdirSync('docs');
      fs.writeFileSync('docs/releases.json', JSON.stringify({ versions: { '1.2.0': {
        ios: 'Sample', stores: { ios: { appId: '123456789', versionCode: 42, locale: 'ko' } },
      } } }));
      const args = ['--release', '1.2.0', '--platform', 'ios', '--skip-build'];
      await cmdDeploy([...args, '--dry-run']);
      expect(mocks.bin).not.toHaveBeenCalled();
      mocks.bin.mockResolvedValue(0);
      await cmdDeploy(args);
      expect(mocks.bin).toHaveBeenCalledWith('mimi-seed-release-assets', ['ios', '1.2.0', '42']);
      const approval = ['--apply-assets', 'a'.repeat(64), '--yes'];
      await cmdDeploy([...args, ...approval]);
      expect(mocks.bin).toHaveBeenCalledWith('mimi-seed-release-assets', ['ios', '1.2.0', '42', ...approval]);
      await expect(cmdDeploy([...args, '--version-code', '43'])).rejects.toThrow(/versionCode/);
      expect(mocks.bin).toHaveBeenCalledTimes(2);
      for (const fn of [mocks.config, mocks.jenkins, mocks.ci, fetch]) expect(fn).not.toHaveBeenCalled();
    } finally {
      process.chdir(original);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('전역 잡으로 자동 배포하지 않는다', async () => {
    mocks.project.mockReturnValue({ job: 'example', source: 'jenkins.json' });
    await expect(cmdDeploy(['--yes', '--version-code', '900'])).rejects.toThrow(/--local/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('로컬 Jenkins 설정은 콘솔 계정을 조회하지 않는다', async () => {
    mocks.bin.mockResolvedValue(0);
    await cmdDeploy(['setup-jenkins']);
    expect(mocks.bin).toHaveBeenCalledWith('mimi-seed-jenkins-auth');
    expect(mocks.config).not.toHaveBeenCalled();
  });

  it.each([
    ['--local', '--app', 'app'], ['--local', '--remote'], ['--local', '--resume', 'id'],
    ['--local', '--skip-build'], ['--release', '1.0', '--prepare-only'],
    ['--release', '1.0', '--skip-build', '--apply-assets', 'a'.repeat(64)],
    ['--release', '1.0', '--yes', '--apply-assets', 'a'.repeat(64)],
  ])('로컬·원격 혼용 또는 잘못된 승인을 거절한다 %j', (...args) => {
    expect(() => parseArgs(args)).toThrow();
  });

  function recordedActions() {
    return vi.mocked(fetch).mock.calls
      .filter(call => String(call[0]).endsWith('/api/deploy/runs'))
      .map(call => JSON.parse(String(call[1]?.body)).action);
  }
  it('Jenkins 폴더 경로·플랫폼·브랜치와 실제 versionCode를 독립 전달한다', async () => {
    mockBuild();
    const run = cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'jenkins', '--platform', 'ios', '--ref', 'release/mobile', '--version-code', '900']);
    await vi.advanceTimersByTimeAsync(20_000);
    await run;
    const calls = vi.mocked(fetch).mock.calls;
    const trigger = calls.find(call => String(call[0]).endsWith('/buildWithParameters'))!;
    expect(trigger[0]).toBe('https://ci.example.com/job/team/job/mobile/buildWithParameters');
    const params = new URLSearchParams(trigger[1]?.body as string);
    expect(params.get('BUILD_TARGET')).toBe('ios');
    expect(params.get('SRC_GIT_COMMIT')).toBe('release/mobile');
    expect(params.get('ANDROID_PUBLISH_TO_GOOGLEPLAY')).toBe('false');
    expect(params.get('IOS_UPLOAD_TO_TESTFLIGHT')).toBe('true');
    expect(params.get('VERSION_CODE')).toBe('900');
    const submit = calls.find(call => String(call[0]).endsWith('/api/deploy'))!;
    expect(JSON.parse(submit[1]?.body as string)).toMatchObject({ versionCode: 900, buildNumber: 41 });
  });
  it.each([
    ['FAILURE', true], ['ABORTED', true], [null, false], ['UNKNOWN', false],
  ] as const)('Jenkins 결과 %s는 확정 실패만 기록하고 재실행·제출하지 않는다', async (result, failed) => {
    mockBuild(result);
    const rejected = expect(cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'jenkins',
      '--version-code', '900'])).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(20_000);
    await rejected;
    expect(recordedActions()).toEqual(['start', 'building', 'building', ...(failed ? ['failed'] : [])]);
    const urls = vi.mocked(fetch).mock.calls.map(call => String(call[0]));
    expect(urls.filter(url => url.endsWith('/buildWithParameters'))).toHaveLength(1);
    expect(urls.some(url => url.endsWith('/api/deploy'))).toBe(false);
  });
  it('유효하지 않은 Jenkins 실행 번호는 배포 기록에 저장하지 않는다', async () => {
    mockBuild('SUCCESS', -1);
    const rejected = expect(cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'jenkins',
      '--version-code', '900'])).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(recordedActions()).toEqual(['start', 'building']);
    expect(vi.mocked(fetch).mock.calls.filter(call => String(call[0]).endsWith('/buildWithParameters'))).toHaveLength(1);
  });
  it('Jenkins 실행 번호를 스토어 버전으로 대체하지 않고 중단한다', async () => {
    mockBuild();
    await expect(cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'jenkins'])).rejects.toThrow(/versionCode/);
    expect(vi.mocked(fetch).mock.calls.some(call => String(call[0]).endsWith('/api/deploy'))).toBe(false);
  });
  it('skip-build는 CI 식별자를 만들어내지 않는다', async () => {
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, options?: RequestInit) => {
      if (String(input).endsWith('/api/deploy/runs')) {
        const body = JSON.parse(String(options?.body));
        return Response.json({ jobId: body.runId, appId: body.appId, platform: body.platform,
          status: body.action === 'ready' ? 'ready' : body.action });
      }
      return new Response('data: {"phase":"done","status":"done","message":"ok"}\n');
    });
    await cmdDeploy(['--yes', '--app', 'example-app', '--skip-build', '--version-code', '900']);
    const submit = vi.mocked(fetch).mock.calls.find(call => String(call[0]).endsWith('/api/deploy'))!;
    const body = JSON.parse(submit[1]?.body as string);
    expect(body.versionCode).toBe(900);
    expect(body).not.toHaveProperty('buildNumber');
  });
  it('GitHub 실행을 특정하지 못하면 재실행·폴링·제출하지 않는다', async () => {
    mocks.gh.mockResolvedValue(null);
    await expect(cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'github',
      '--workflow', 'deploy.yml', '--version-code', '900'])).rejects.toThrow();
    expect(recordedActions()).toEqual(['start', 'building']);
    expect(mocks.gh).toHaveBeenCalledTimes(1);
    expect(mocks.poll).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.some(call => String(call[0]).endsWith('/api/deploy'))).toBe(false);
  });
  it.each([
    ['failure', true], ['cancelled', true], ['timeout', false], ['unknown', false],
  ] as const)('GitHub %s 결과는 확정 실패만 failed 기록으로 전환한다', async (result, failed) => {
    mocks.jenkins.mockReturnValue(null);
    mocks.gh.mockResolvedValue({ runId: 12, url: 'https://ci.example.com/run/12' });
    mocks.poll.mockResolvedValue(result);
    await expect(cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'github',
      '--workflow', 'deploy.yml', '--version-code', '900'])).rejects.toThrow();
    expect(recordedActions()).toEqual(failed ? ['start', 'building', 'failed'] : ['start', 'building']);
    expect(mocks.gh).toHaveBeenCalledTimes(1);
    expect(mocks.poll).toHaveBeenCalledTimes(1);
    expect(mocks.gl).not.toHaveBeenCalled();
  });
  it('GitLab 준비 완료 시 파이프라인 번호를 Jenkins 빌드 번호나 스토어 버전으로 쓰지 않는다', async () => {
    mocks.ci.mockReturnValue({ provider: 'gitlab', owner: 'example', repo: 'app' });
    mocks.gl.mockResolvedValue({ pipelineId: 12, url: 'https://ci.example.com/pipeline/12' });
    mocks.poll.mockResolvedValue('success');
    await cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'gitlab', '--prepare-only',
      '--ref', 'release/mobile', '--version-code', '900']);
    expect(mocks.gl).toHaveBeenCalledWith(expect.anything(), 'release/mobile',
      { PLATFORM: 'android', MIMI_APP_ID: 'example-app', VERSION_CODE: '900' });
    expect(recordedActions()).toEqual(['start', 'building', 'ready']);
    const ready = JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body));
    expect(ready.versionCode).toBe(900);
    expect(ready).not.toHaveProperty('buildNumber');
  });
});

describe('배포가 git에서 빌드 번호를 올린다', () => {
  let root: string;
  let repo: string;
  let remote: string;
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  const versionFile = () => path.join(repo, 'build-version.json');
  const output = () => vi.mocked(process.stdout.write).mock.calls.map(call => String(call[0])).join('');

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-deploy-bump-'));
    vi.spyOn(os, 'homedir').mockReturnValue(root);
    const globalConfig = path.join(root, 'gitconfig');
    fs.writeFileSync(globalConfig, '[user]\n\tname = Example\n\temail = dev@example.com\n[init]\n\tdefaultBranch = main\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalConfig);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    remote = path.join(root, 'remote.git');
    repo = path.join(root, 'repo');
    run(root, 'init', '-q', '--bare', remote);
    run(root, 'clone', '-q', remote, repo);
    run(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    fs.writeFileSync(path.join(repo, '.mimi-seed.json'), JSON.stringify({
      release: { versionCode: { file: 'build-version.json', android: 'androidVersionCode' } },
    }));
    fs.writeFileSync(versionFile(), '{\n  "androidVersionCode": 41\n}\n');
    run(repo, 'add', '-A');
    run(repo, 'commit', '-q', '-m', 'chore: init');
    run(repo, 'push', '-q', '-u', 'origin', 'main');
    vi.spyOn(process, 'cwd').mockReturnValue(repo);
    mocks.config.mockResolvedValue({ webBase: 'https://example.com', token: 'example-token' });
    mocks.jenkins.mockReturnValue({ url: 'https://ci.example.com', username: 'test', token: 'example-token' });
    mocks.project.mockReturnValue({ job: 'team/mobile', source: '.mimi-seed.json' });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, options?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/deploy/runs')) {
        const body = JSON.parse(String(options?.body));
        // The record must only exist once the bump is on origin.
        if (body.action === 'start') expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('release(android): androidVersionCode 42');
        return Response.json({ jobId: body.runId, appId: body.appId, platform: body.platform,
          status: body.action === 'ready' ? 'ready' : body.action });
      }
      if (url.endsWith('/buildWithParameters')) return new Response('', { status: 201, headers: { Location: 'https://ci.example.com/queue/item/12/' } });
      if (url.endsWith('/queue/item/12/api/json')) return Response.json({ executable: { number: 41 } });
      if (url.endsWith('/api/json')) {
        const trigger = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/buildWithParameters'))!;
        const sent = new URLSearchParams(String(trigger[1]?.body));
        const parameters = Array.from(sent.entries(), ([name, value]) => ({ name, value }));
        return Response.json({ building: false, result: 'SUCCESS', actions: [{ parameters }] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('uses the same linked app in a versioned preview and submission', async () => {
    mocks.link.mockResolvedValue({ webBase: 'https://example.com', appId: 'example-app' });
    fs.writeFileSync(path.join(repo, '.mimi-seed.json'), JSON.stringify({ release: {
      versionCode: { file: 'build-version.json', android: 'androidVersionCode' },
      appVersion: { android: 'name' },
    } }));
    fs.writeFileSync(versionFile(), JSON.stringify({ name: '1.0.0', androidVersionCode: 41 }));
    run(repo, 'commit', '-qam', 'versioned');
    run(repo, 'push', 'origin', 'main');
    await cmdDeploy(['--dry-run', '--ci', 'jenkins']);
    const plan = JSON.parse(output().slice(output().indexOf('{')));
    expect(plan.appId).toBe('example-app');
    expect(plan.jenkins.parameters.MIMI_APP_ID).toBe(plan.appId);
    expect(plan.planId).toMatch(/^[a-f0-9]{64}$/);
    expect(mocks.config).not.toHaveBeenCalled();
    const task = cmdDeploy(['--ci', 'jenkins', '--plan-id', plan.planId, '--yes', '--prepare-only']);
    await vi.advanceTimersByTimeAsync(20_000);
    await task;
    const trigger = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/buildWithParameters'))!;
    expect(new URLSearchParams(String(trigger[1]?.body)).get('DEPLOY_PLAN_ID')).toBe(plan.planId);
  });
  it('dry-run 계획에 올릴 번호를 보여주고 아무것도 쓰지 않는다', async () => {
    const head = run(repo, 'rev-parse', 'HEAD');
    await cmdDeploy(['--dry-run', '--ci', 'jenkins', '--app', 'example-app']);
    const plan = JSON.parse(output().slice(output().indexOf('{')));
    expect(plan.versionBump).toEqual({ file: 'build-version.json', key: 'androidVersionCode', current: 41, next: 42 });
    expect(plan.versionCode).toBe(42);
    expect(plan.jenkins.parameters.VERSION_CODE).toBe('42');
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.config).not.toHaveBeenCalled();
    expect(run(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(run(repo, 'status', '--porcelain')).toBe('');
  });
  it('콘솔 없이 git에서 번호를 올려 Jenkins에 전달한다', async () => {
    const deploy = cmdDeploy(['--local', '--ci', 'jenkins', '--yes']);
    await vi.advanceTimersByTimeAsync(20_000);
    await deploy;
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('release(android): androidVersionCode 42');
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.every(call => String(call[0]).startsWith('https://ci.example.com/'))).toBe(true);
    expect(new URLSearchParams(calls[0][1]?.body as string).get('VERSION_CODE')).toBe('42');
    expect(mocks.config).not.toHaveBeenCalled();
  });
  it('--version-code 없이 올린 번호를 커밋·push하고 Jenkins와 서버에 같은 번호를 넘긴다', async () => {
    const deploy = cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'jenkins', '--prepare-only']);
    await vi.advanceTimersByTimeAsync(20_000);
    await deploy;
    const calls = vi.mocked(fetch).mock.calls;
    const trigger = calls.find(call => String(call[0]).endsWith('/buildWithParameters'))!;
    expect(new URLSearchParams(trigger[1]?.body as string).get('VERSION_CODE')).toBe('42');
    const records = calls.filter(call => String(call[0]).endsWith('/api/deploy/runs')).map(call => JSON.parse(String(call[1]?.body)));
    expect(records[0]).toMatchObject({ action: 'start', versionCode: 42 });
    expect(records.at(-1)).toMatchObject({ action: 'ready', versionCode: 42 });
    expect(JSON.parse(fs.readFileSync(versionFile(), 'utf8')).androidVersionCode).toBe(42);
  });
  it('git 조건이 맞지 않으면 기록·CI 전에 멈춘다', async () => {
    run(repo, 'switch', '-q', '-c', 'feature');
    await expect(cmdDeploy(['--yes', '--app', 'example-app', '--ci', 'jenkins'])).rejects.toThrow(/feature/);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('승인 없이는 git을 건드리지 않는다', async () => {
    await expect(cmdDeploy(['--app', 'example-app', '--ci', 'jenkins'])).rejects.toThrow();
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('chore: init');
  });
  it('skip-build는 버전을 올리지 않고 --version-code를 계속 요구한다', async () => {
    await expect(cmdDeploy(['--yes', '--app', 'example-app', '--skip-build'])).rejects.toThrow(/versionCode/);
    expect(run(remote, 'log', '-1', '--format=%s', 'main')).toBe('chore: init');
  });
});

describe('Jenkins 빌드 파라미터', () => {
  it('versionCode를 알 때만 VERSION_CODE를 넘긴다', () => {
    expect(jenkinsBuildParameters('ios', 'main', 'example-app', 900)).toMatchObject({ VERSION_CODE: '900', BUILD_TARGET: 'ios' });
    expect(jenkinsBuildParameters('ios', 'main', 'example-app')).not.toHaveProperty('VERSION_CODE');
  });
});
