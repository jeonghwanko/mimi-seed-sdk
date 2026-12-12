import { EventEmitter, once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { getRenderJob, startRender } from '../video/render.js';
import { jobPath } from '../video/render-jobs.js';
import { createRenderFixture } from './video-fixture.js';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(), spawn,
}));
vi.mock('../video/ffmpeg.js', async (original) => ({
  ...await original<typeof import('../video/ffmpeg.js')>(), verifyExecutable: vi.fn(),
}));

describe('비동기 렌더 작업', () => {
  it.each([false, true])('덮어쓰기 승인값을 FFmpeg에 전달한다 (overwriteOutput=%s)', async (overwriteOutput) => {
    const projectDir = createRenderFixture();
    const child = Object.assign(new EventEmitter(), { pid: process.pid });
    spawn.mockReturnValueOnce(child);
    const job = await startRender({ projectDir, overwriteOutput });
    expect(job.status).toBe('running');
    expect(spawn.mock.lastCall?.[1].slice(0, 2)).toEqual(['-nostdin', overwriteOutput ? '-y' : '-n']);
    const lock = job.outputPath + '.render.lock';
    expect(readFileSync(lock, 'utf8')).toBe(job.id);
    await expect(startRender({ projectDir, overwriteOutput: true })).rejects.toThrow(/이미 실행/);
    expect(readFileSync(lock, 'utf8')).toBe(job.id);
    child.emit('close', 0);
    expect(getRenderJob(projectDir, job.id)).toMatchObject({ status: 'completed', exitCode: 0 });
    expect(existsSync(lock)).toBe(false);
  });

  it('기존 결과 파일은 승인 없이 바꾸지 않는다', async () => {
    const projectDir = createRenderFixture();
    const output = path.join(projectDir, 'render', 'output.mp4');
    writeFileSync(output, 'original');
    await expect(startRender({ projectDir })).rejects.toThrow(/overwriteOutput/);
    expect(readFileSync(output, 'utf8')).toBe('original');
  });

  it('늦게 도착한 오류와 종료 이벤트는 새 작업의 잠금을 지우거나 실패 상태를 바꾸지 않는다', async () => {
    const projectDir = createRenderFixture();
    const child = new EventEmitter();
    spawn.mockReturnValueOnce(child);
    const job = await startRender({ projectDir });
    const lock = job.outputPath + '.render.lock';
    const owner = '00000000-0000-4000-8000-000000000022';
    writeFileSync(lock, owner);
    child.emit('error', new Error('launch failed'));
    child.emit('close', 0);
    expect(getRenderJob(projectDir, job.id)).toMatchObject({ status: 'failed', error: 'launch failed' });
    expect(readFileSync(lock, 'utf8')).toBe(owner);
  });

  it('프로세스를 시작하지 못하면 예약을 해제한다', async () => {
    const projectDir = createRenderFixture();
    spawn.mockImplementationOnce(() => { throw new Error('spawn failed'); });
    await expect(startRender({ projectDir })).rejects.toThrow('spawn failed');
    expect(existsSync(path.join(projectDir, 'render', 'output.mp4.render.lock'))).toBe(false);
  });

  it('다른 작업이 막 생성한 빈 잠금 파일은 오래된 잠금으로 처리하지 않는다', async () => {
    const projectDir = createRenderFixture();
    const lock = path.join(projectDir, 'render', 'output.mp4.render.lock');
    writeFileSync(lock, '');
    await expect(startRender({ projectDir })).rejects.toThrow(/이미 실행/);
    expect(readFileSync(lock, 'utf8')).toBe('');
  });

  it('중단된 대기 작업은 실패로 기록하고 다음 렌더를 허용한다', async () => {
    const projectDir = createRenderFixture();
    const id = '00000000-0000-4000-8000-000000000011';
    const outputPath = path.join(projectDir, 'render', 'output.mp4');
    const lock = outputPath + '.render.lock';
    const then = new Date(0).toISOString();
    writeFileSync(lock, id);
    writeFileSync(jobPath(projectDir, id), JSON.stringify({
      id, projectDir, outputPath, logPath: path.join(projectDir, '.jobs', id + '.log'),
      status: 'queued', createdAt: then, updatedAt: then,
    }));
    expect(getRenderJob(projectDir, id).status).toBe('failed');
    expect(existsSync(lock)).toBe(false);
    const child = new EventEmitter();
    spawn.mockReturnValueOnce(child);
    const next = await startRender({ projectDir });
    expect(readFileSync(lock, 'utf8')).toBe(next.id);
    child.emit('close', 0);
  });

  it.runIf(process.platform === 'win32')('Windows에서 프로젝트 경로 대소문자가 달라도 작업을 조회한다', async () => {
    const projectDir = createRenderFixture();
    const child = new EventEmitter();
    spawn.mockReturnValueOnce(child);
    const job = await startRender({ projectDir });
    child.emit('close', 0);
    expect(getRenderJob(projectDir.toUpperCase(), job.id).status).toBe('completed');
  });

  it.each(['id', 'projectDir', 'outputPath', 'logPath'])('작업 파일의 %s 불일치를 거부하고 종료 콜백에서도 서버를 중단하지 않는다', async (field) => {
    const projectDir = createRenderFixture();
    const child = new EventEmitter();
    spawn.mockReturnValueOnce(child);
    const job = await startRender({ projectDir });
    const record = jobPath(projectDir, job.id);
    const other = field === 'id' ? '00000000-0000-4000-8000-000000000033' : path.join(projectDir, 'project.json');
    writeFileSync(record, JSON.stringify({ ...job, status: 'failed', [field]: other }));
    expect(() => getRenderJob(projectDir, job.id)).toThrow(/저장 경로/);
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      child.emit('close', 1);
      expect(warn).toHaveBeenCalledOnce();
      expect(existsSync(job.outputPath + '.render.lock')).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('실제 자식 프로세스의 표준 오류를 기록하고 실패 시 마지막 30줄만 돌려준다', async () => {
    const projectDir = createRenderFixture();
    const real = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    spawn.mockImplementationOnce((_command, _args, options) =>
      real.spawn(process.execPath, ['-e', 'for (let i=0;i<40;i++) console.error(i); process.exitCode=7'], options));
    const job = await startRender({ projectDir });
    await once(spawn.mock.results.at(-1)!.value, 'close');
    const failed = getRenderJob(projectDir, job.id);
    expect(failed).toMatchObject({ status: 'failed', exitCode: 7 });
    expect(failed.logTail?.split('\n')).toHaveLength(30);
    expect(failed.logTail).toContain('39');
    expect(existsSync(job.outputPath + '.render.lock')).toBe(false);
  });
});
