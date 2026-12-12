import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cmdRestart } from '../mcp-restart.js';
import { MAX_SERVERS } from '../mcp-restart-match.js';
import { listProcesses, terminateProcess } from '../mcp-restart-processes.js';

// Exercise config lookup and target selection without querying or stopping any real processes.
vi.mock('../mcp-restart-processes.js', () => ({
  listProcesses: vi.fn(),
  terminateProcess: vi.fn(),
  processCwd: () => null,
  parseWindowsProcesses: vi.fn(),
  splitWindowsCommandLine: vi.fn(),
  WINDOWS_PROCESS_QUERY: '',
}));

const project = { command: 'npx', args: ['example-server'], env: { SAMPLE: 'example-environment-value' } };
const remote = { type: 'http' };
const firstPid = Math.max(process.pid, process.ppid) + 1;
const server = (pid: number) => ({ pid, argv: ['node', '/example/bin/example-server'] });
let output: string;

function configure(local: Record<string, unknown>, home: Record<string, unknown> = {}) {
  vi.spyOn(fs, 'readFileSync').mockImplementation((file) => {
    const name = path.basename(String(file));
    if (name === '.mcp.json') return JSON.stringify({ mcpServers: local });
    if (name === '.claude.json') return JSON.stringify(home);
    throw new Error('Unexpected file read');
  });
}

beforeEach(() => {
  output = '';
  vi.stubEnv('MIMI_SEED_LANG', 'en');
  vi.stubEnv('CODEX_THREAD_ID', 'example-thread');
  vi.mocked(listProcesses).mockReset().mockReturnValue([]);
  vi.mocked(terminateProcess).mockReset().mockReturnValue(true);
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { output += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('restart 명령', () => {
  it('프로젝트 설정이 null이면 사용자 설정에서 서버를 찾는다', async () => {
    vi.spyOn(fs, 'readFileSync').mockReturnValueOnce('null').mockReturnValueOnce(
      JSON.stringify({ mcpServers: { local: project } }),
    );
    vi.mocked(listProcesses).mockReturnValue([server(firstPid)]);
    await cmdRestart(['local']);
    expect(terminateProcess).toHaveBeenCalledExactlyOnceWith(firstPid);
  });

  it('프로젝트 파일, Claude 프로젝트, 사용자 설정 순으로 선택하고 원격 서버는 건드리지 않는다', async () => {
    configure({ local: project }, {
      projects: { [process.cwd()]: { mcpServers: { local: remote, scoped: remote } } },
      mcpServers: { local: remote, scoped: project, user: remote },
    });
    await cmdRestart(['scoped']);
    await cmdRestart(['user']);
    expect(listProcesses).not.toHaveBeenCalled();

    vi.mocked(listProcesses).mockReturnValue([server(process.pid), server(process.ppid), server(firstPid)]);
    await cmdRestart(['local']);
    expect(terminateProcess).toHaveBeenCalledExactlyOnceWith(firstPid);
    expect(output).toContain('new thread');
  });

  it.each([['node'], ['example-argument']])('기본 서버의 부적절한 식별자 %s 를 거부할 때 설정을 노출하지 않는다', async (arg) => {
    configure({ 'mimi-seed': { ...project, args: [arg] } });
    await expect(cmdRestart([])).rejects.toThrow('exit 1');
    expect(listProcesses).not.toHaveBeenCalled();
    expect(output).not.toContain(project.env.SAMPLE);
    expect(output).not.toContain('example-argument');
  });

  it('상한을 넘기면 전부 거부하고 실행 인자와 환경변수를 출력하지 않는다', async () => {
    configure({ local: project });
    vi.mocked(listProcesses).mockReturnValue(Array.from({ length: MAX_SERVERS + 1 }, (_, i) => server(firstPid + i)));
    await expect(cmdRestart(['local'])).rejects.toThrow('exit 1');
    expect(terminateProcess).not.toHaveBeenCalled();
    expect(output).toContain('too many');
    expect(output).not.toContain(project.env.SAMPLE);
    expect(output).not.toContain(project.args[0]);
  });

  it('이미 종료된 대상은 성공 건수에 넣지 않고 이전 쓰기의 결과 확인을 안내한다', async () => {
    configure({ local: project });
    vi.mocked(listProcesses).mockReturnValue([server(firstPid)]);
    vi.mocked(terminateProcess).mockReturnValue(false);
    await cmdRestart(['local']);
    expect(terminateProcess).toHaveBeenCalledExactlyOnceWith(firstPid);
    expect(output).toContain('No running process found');
    expect(output).toContain('before retrying');
  });
});
