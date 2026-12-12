import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './files.js';
import { parseFile, renderJobSchema } from './schemas.js';
import type { VideoRenderJob } from './types.js';
import { renderMessages as M } from './render-messages.js';

const QUEUE_GRACE_MS = 60_000;

export function jobPath(projectDir: string, jobId: string): string {
  if (!renderJobSchema.shape.id.safeParse(jobId).success) throw new Error(M().invalidJob(jobId));
  return path.join(path.resolve(projectDir), '.jobs', jobId + '.json');
}

function readJob(projectDir: string, jobId: string): VideoRenderJob {
  const filePath = jobPath(projectDir, jobId);
  if (!existsSync(filePath)) throw new Error(M().jobNotFound(jobId));
  const job = parseFile(renderJobSchema, readJson(filePath), filePath);
  // Windows callers may spell the same directory with different casing. Keep the
  // stored paths canonical and compare the project roots using native path rules.
  const root = job.projectDir;
  if (job.id !== jobId || root !== path.resolve(root) || path.relative(projectDir, root) !== ''
    || job.logPath !== path.join(root, '.jobs', jobId + '.log')
    || path.dirname(job.outputPath) !== path.join(root, 'render')) {
    throw new Error(M().invalidJob(jobId));
  }
  return job;
}

export function updateJob(projectDir: string, jobId: string, patch: Partial<VideoRenderJob>): VideoRenderJob {
  const current = readJob(projectDir, jobId);
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  writeJsonAtomic(jobPath(projectDir, jobId), next);
  return next;
}

export function processAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readTail(filePath: string, maxBytes = 64 * 1024): string {
  const size = statSync(filePath).size;
  const length = Math.min(size, maxBytes);
  const buffer = Buffer.alloc(length);
  const fd = openSync(filePath, 'r');
  try {
    readSync(fd, buffer, 0, length, Math.max(0, size - length));
  } finally {
    closeSync(fd);
  }
  return buffer.toString('utf8');
}

/** A late exit or status check must leave another job's reservation alone. */
export function releaseOutputLock(lockPath: string, jobId: string): void {
  try {
    if (readFileSync(lockPath, 'utf8').trim() === jobId) unlinkSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function acquireOutputLock(lockPath: string, projectDir: string, jobId: string): void {
  const tryCreate = () => {
    const fd = openSync(lockPath, 'wx');
    try {
      writeFileSync(fd, jobId, 'utf8');
    } finally {
      closeSync(fd);
    }
  };
  try {
    tryCreate();
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }

  const owner = readFileSync(lockPath, 'utf8').trim();
  // A competing worker can see the exclusive file just before its owner writes the ID.
  if (!owner && Date.now() - statSync(lockPath).mtimeMs < QUEUE_GRACE_MS) {
    throw new Error(M().renderRunning(lockPath));
  }
  if (owner && existsSync(jobPath(projectDir, owner))) {
    const existing = readJob(projectDir, owner);
    const queued = existing.status === 'queued' && Date.now() - Date.parse(existing.updatedAt) < QUEUE_GRACE_MS;
    if (queued || (existing.status === 'running' && processAlive(existing.pid))) {
      throw new Error(M().renderRunning(lockPath));
    }
  }
  releaseOutputLock(lockPath, owner);
  tryCreate();
}

export function getRenderJob(projectDir: string, jobId: string): VideoRenderJob & { logTail?: string } {
  let job = readJob(projectDir, jobId);
  const queuedStale = job.status === 'queued' && Date.now() - Date.parse(job.updatedAt) >= QUEUE_GRACE_MS;
  const runningDead = job.status === 'running' &&
    Date.now() - Date.parse(job.updatedAt) >= 5_000 &&
    !processAlive(job.pid);
  if (queuedStale || runningDead) {
    job = updateJob(projectDir, jobId, {
      status: 'failed',
      error: queuedStale
        ? M().queuedStale
        : M().runningDead,
    });
    releaseOutputLock(job.outputPath + '.render.lock', jobId);
  }
  let logTail: string | undefined;
  if (job.status === 'failed' && existsSync(job.logPath)) {
    logTail = readTail(job.logPath).split(/\r?\n/).slice(-30).join('\n');
  }
  return { ...job, logTail };
}
