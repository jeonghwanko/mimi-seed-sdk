import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from './files.js';
import { parseFile } from './schemas.js';
import { clipMessages as M } from './clip-messages.js';

export const FAL_MODEL = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){1,5}$/;

export const clipJobSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('clip'),
  provider: z.literal('fal'),
  model: z.string().regex(FAL_MODEL),
  sceneId: z.string().min(1).max(100),
  prompt: z.string().min(1).max(10_000),
  promptHash: z.string().regex(/^[a-f0-9]{64}$/),
  imageAssetId: z.string().max(200).optional(),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  durationSec: z.number().int().positive().max(60),
  aspectRatio: z.string().max(10),
  status: z.enum(['pending', 'submitted', 'running', 'succeeded', 'failed']),
  providerRequestId: z.string().max(200).optional(),
  statusUrl: z.string().url().optional(),
  responseUrl: z.string().url().optional(),
  generationComplete: z.boolean().optional(),
  outputUrl: z.string().url().optional(),
  assetId: z.string().max(200).optional(),
  error: z.string().max(5_000).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ClipJob = z.infer<typeof clipJobSchema>;

function jobsDir(projectDir: string): string {
  return path.join(path.resolve(projectDir), '.jobs');
}

export function clipJobPath(projectDir: string, jobId: string): string {
  return path.join(jobsDir(projectDir), `clip-${jobId}.json`);
}

export function saveJob(projectDir: string, job: ClipJob): ClipJob {
  mkdirSync(jobsDir(projectDir), { recursive: true });
  writeJsonAtomic(clipJobPath(projectDir, job.id), job);
  return job;
}

export function updateJob(projectDir: string, job: ClipJob, patch: Partial<ClipJob>): ClipJob {
  return saveJob(projectDir, { ...job, ...patch, updatedAt: new Date().toISOString() });
}

export function loadJob(projectDir: string, jobId: string): ClipJob {
  const filePath = clipJobPath(projectDir, jobId);
  if (!existsSync(filePath)) throw new Error(M().jobNotFound(jobId));
  return parseFile(clipJobSchema, readJson(filePath), filePath);
}

export function listJobs(projectDir: string): ClipJob[] {
  const dir = jobsDir(projectDir);
  if (!existsSync(dir)) return [];
  const jobs: ClipJob[] = [];
  for (const name of readdirSync(dir)) {
    if (!/^clip-[0-9a-f-]{36}\.json$/.test(name)) continue;
    const parsed = clipJobSchema.safeParse(readJson(path.join(dir, name)));
    // 손상된 기록은 중복 검사에서만 빠진다 — 상태 조회는 loadJob 이 같은 파일을 엄격하게 읽어 오류를 낸다.
    if (parsed.success) jobs.push(parsed.data);
  }
  return jobs;
}
