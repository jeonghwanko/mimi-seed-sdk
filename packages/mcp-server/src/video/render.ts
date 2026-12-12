import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { assertFfmpegPath, ffprobeFor, verifyExecutable } from './ffmpeg.js';
import { writeJsonAtomic } from './files.js';
import { loadProject, loadTimeline } from './project.js';
import { acquireOutputLock, jobPath, processAlive, readTail, releaseOutputLock, updateJob } from './render-jobs.js';
import { buildFfmpegPlan } from './render-plan.js';
import type { VideoRenderJob } from './types.js';
import { renderMessages as M } from './render-messages.js';

export { assertFfmpegPath, runFfmpeg, validateVideo } from './ffmpeg.js';
export { buildFfmpegPlan, MUSIC_UNDER_NARRATION, type FfmpegPlan } from './render-plan.js';
export { getRenderJob } from './render-jobs.js';

export interface StartRenderInput {
  projectDir: string;
  outputFileName?: string;
  ffmpegPath?: string;
  overwriteOutput?: boolean;
}

function launchRender(ffmpeg: string, args: string[], job: VideoRenderJob) {
  // Pass a descriptor so log open errors are synchronous and the child owns its copy until exit.
  const fd = openSync(job.logPath, 'a');
  try {
    return spawn(ffmpeg, args, {
      cwd: job.projectDir,
      windowsHide: true,
      stdio: ['ignore', 'ignore', fd],
    });
  } finally {
    closeSync(fd);
  }
}

function finishRender(job: VideoRenderJob, patch: Partial<VideoRenderJob>): void {
  try {
    updateJob(job.projectDir, job.id, patch);
  } finally {
    releaseOutputLock(`${job.outputPath}.render.lock`, job.id);
  }
}

export async function startRender(input: StartRenderInput): Promise<VideoRenderJob> {
  const projectDir = path.resolve(input.projectDir);
  loadProject(projectDir);
  loadTimeline(projectDir);
  const ffmpeg = (input.ffmpegPath !== undefined ? assertFfmpegPath(input.ffmpegPath) : undefined)
    ?? process.env.MIMI_SEED_FFMPEG_PATH ?? 'ffmpeg';
  await verifyExecutable(ffmpeg);

  const safeOutputName = (input.outputFileName ?? 'output.mp4')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'output.mp4';
  const finalName = safeOutputName.toLowerCase().endsWith('.mp4') ? safeOutputName : `${safeOutputName}.mp4`;
  const outputPath = path.join(projectDir, 'render', finalName);
  if (existsSync(outputPath) && !input.overwriteOutput) {
    throw new Error(M().outputExists(outputPath));
  }
  const id = randomUUID();
  const logPath = path.join(projectDir, '.jobs', `${id}.log`);
  const lockPath = `${outputPath}.render.lock`;
  mkdirSync(path.dirname(logPath), { recursive: true });
  mkdirSync(path.dirname(outputPath), { recursive: true });
  const now = new Date().toISOString();
  const job: VideoRenderJob = {
    id,
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    projectDir,
    outputPath,
    logPath,
  };
  writeJsonAtomic(jobPath(projectDir, id), job);
  try {
    acquireOutputLock(lockPath, projectDir, id);
  } catch (error) {
    updateJob(projectDir, id, { status: 'failed', error: (error as Error).message });
    throw error;
  }

  let child;
  try {
    const plan = buildFfmpegPlan(projectDir, outputPath, id, input.overwriteOutput);
    child = launchRender(ffmpeg, plan.args, job);
  } catch (error) {
    finishRender(job, { status: 'failed', error: (error as Error).message });
    throw error;
  }

  let settled = false;
  const finalize = (patch: Partial<VideoRenderJob>) => {
    if (settled) return;
    settled = true;
    // A removed project or damaged job file must not crash the stdio server from an event callback.
    try {
      finishRender(job, patch);
    } catch {
      console.error(M().finalizeFailed(id));
    }
  };
  child.once('error', (error) => {
    finalize({ status: 'failed', error: error.message });
  });
  child.once('close', (code) => {
    finalize({
      status: code === 0 ? 'completed' : 'failed',
      exitCode: code,
      error: code === 0 ? undefined : M().ffmpegExit(code),
    });
  });
  return updateJob(projectDir, id, { status: 'running', pid: child.pid });
}

export const __testing = { ffprobeFor, processAlive, acquireOutputLock, readTail };
