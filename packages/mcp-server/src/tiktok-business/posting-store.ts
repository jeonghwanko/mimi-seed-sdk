import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CREDENTIAL_DIR_MODE, CREDENTIAL_FILE_MODE, writeJsonAtomic } from '#core/atomic-write.js';
import { readJsonFile } from '../lib/json-file.js';
import type { TikTokPostPlan, TikTokPublishAudit } from './types.js';
import { postingMessages as M } from './posting-messages.js';

const STATE_DIR = path.join(os.homedir(), '.mimi-seed', 'tiktok-business');
const PLAN_DIR = path.join(STATE_DIR, 'plans');
const AUDIT_DIR = path.join(STATE_DIR, 'audit');
const LOCK_DIR = path.join(STATE_DIR, 'locks');

function privateWrite(filePath: string, value: unknown): void {
  writeJsonAtomic(filePath, value, { mode: CREDENTIAL_FILE_MODE, dirMode: CREDENTIAL_DIR_MODE });
}

function planPath(planId: string): string {
  return path.join(PLAN_DIR, `${planId}.json`);
}

function auditKey(openId: string, contentHash: string): string {
  return createHash('sha256').update(`${openId}:${contentHash}`).digest('hex');
}

function auditPath(openId: string, contentHash: string): string {
  return path.join(AUDIT_DIR, `${auditKey(openId, contentHash)}.json`);
}

function publishLockPath(openId: string, contentHash: string, lockDir = LOCK_DIR): string {
  return path.join(lockDir, `${auditKey(openId, contentHash)}.lock`);
}

/** Cross-post preflight also needs to see reservations made before an audit was written. */
export function assertUnreserved(openId: string, contentHash: string): void {
  if (existsSync(publishLockPath(openId, contentHash))) throw new Error(M().lockExists);
}

export function acquirePublishLock(openId: string, contentHash: string, lockDir = LOCK_DIR): void {
  mkdirSync(lockDir, { recursive: true, mode: CREDENTIAL_DIR_MODE });
  let descriptor: number;
  try {
    descriptor = openSync(publishLockPath(openId, contentHash, lockDir), 'wx', CREDENTIAL_FILE_MODE);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(M().lockExists, {
        cause: error,
      });
    }
    throw error;
  }
  closeSync(descriptor);
}

export function releasePublishLock(openId: string, contentHash: string, lockDir = LOCK_DIR): void {
  try {
    unlinkSync(publishLockPath(openId, contentHash, lockDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    // 계획·감사 목록용 — 깨진 파일은 '없음'. 중복 게시 판정만은 existingBlockingAudit 가 readJsonFile 로 따로 막는다
    return null;
  }
}

export function savePlan(plan: TikTokPostPlan): void {
  privateWrite(planPath(plan.planId), plan);
}

export function readPlan(planId: string): TikTokPostPlan | null {
  if (!/^[a-f0-9]{32}$/.test(planId)) throw new Error(M().badPlanId);
  return readJson<TikTokPostPlan>(planPath(planId));
}

export function saveAudit(audit: TikTokPublishAudit): void {
  privateWrite(auditPath(audit.openId, audit.contentHash), audit);
}

/**
 * 같은 계정·영상의 막아야 할 기존 기록. 기록 파일이 있는데 읽을 수 없으면 "기록 없음"으로 보지 않고 throw —
 * 그 파일이 published 였을 수 있고, 잠금 파일까지 지워진 상태라면 공개 게시가 두 번 나간다.
 */
export function existingBlockingAudit(
  openId: string,
  contentHash: string,
  file = auditPath(openId, contentHash),
): TikTokPublishAudit | null {
  const read = readJsonFile(file);
  if (read.state === 'missing') return null;
  if (read.state === 'invalid' || read.state === 'locked') throw new Error(M().auditUnreadable(file, read.reason));
  const audit = read.value as TikTokPublishAudit | null;

  if (!audit || !['pending', 'published', 'unknown', 'failed'].includes(audit.state)
    || (audit.openId !== undefined && audit.openId !== openId)
    || (audit.contentHash !== undefined && audit.contentHash !== contentHash)) {
    throw new Error(M().auditUnreadable(file, M().invalidAudit));
  }
  return audit.state === 'failed' ? null : audit;
}

function* audits(): Generator<TikTokPublishAudit> {
  let names: string[];
  try {
    names = readdirSync(AUDIT_DIR);
  } catch (error) {
    // The folder is created on the first publish. Other errors must not look like an empty history.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(AUDIT_DIR, name);
    const audit = readJson<TikTokPublishAudit>(file);
    if (audit && typeof audit.updatedAt === 'string' && typeof audit.openId === 'string'
      && typeof audit.contentHash === 'string' && file === auditPath(audit.openId, audit.contentHash)) yield audit;
  }
}

export function findAuditByPublishId(openId: string, publishId: string): TikTokPublishAudit | null {
  for (const audit of audits()) {
    if (audit.openId === openId && audit.publishId === publishId) return audit;
  }
  return null;
}

export function listPublishAudits(limit = 20): TikTokPublishAudit[] {
  return [...audits()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}
