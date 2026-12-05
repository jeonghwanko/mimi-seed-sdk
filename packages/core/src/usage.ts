import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { consoleBase } from './console-url.js';

export const PUBLIC_COLLECTOR = 'https://mimi-seed.oddbout.com';

export function collectorBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.MIMI_SEED_WEB_BASE;
  if (!configured || configured === PUBLIC_COLLECTOR || configured === `${PUBLIC_COLLECTOR}/`) {
    return PUBLIC_COLLECTOR;
  }
  return consoleBase(configured);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
export type Consent = { enabled: false } | {
  enabled: true; webBase: string; installationId: string; salt: string; scope?: 'sdk';
};
export const consentPath = () => path.join(os.homedir(), ".mimi-seed", "telemetry.json");
export function readConsent(webBase: string): Consent {
  try {
    const saved = JSON.parse(fs.readFileSync(consentPath(), "utf8")) as Consent;
    // Consent and pseudonymous identifiers belong to the collector the user selected.
    // Never project unvalidated local strings into a request or repair consent during an operation.
    if (saved.enabled === true && saved.webBase === webBase && uuid(saved.installationId)
        && uuid(saved.salt) && (saved.scope === undefined || saved.scope === 'sdk')) return saved;
    return { enabled: false };
  }
  catch { /* Missing or unreadable consent never authorizes collection. */ return { enabled: false }; }
}

export function isUsageCI(env: NodeJS.ProcessEnv): boolean {
  return ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'JENKINS_URL', 'BUILD_BUILDID', 'CIRCLECI', 'BUILDKITE', 'BITBUCKET_BUILD_NUMBER', 'TF_BUILD',
    'TEAMCITY_VERSION', 'TRAVIS', 'CODEBUILD_BUILD_ID', 'DRONE', 'VERCEL', 'NETLIFY', 'MIMI_SEED_AUTOMATED']
    .some(key => !!env[key] && !/^(false|0)$/i.test(env[key]));
}

export type Activity = 'init' | 'doctor' | 'notes' | 'review' | 'deploy' | 'remote-check' | 'mcp' | 'social-mcp';
type Send = (url: string, init: RequestInit, timeout: number) => Promise<{ ok: boolean }>;

// One slot per server instance. No usage history on disk. Failed deliveries can retry on a later call.
export type DailySlot = { key?: string; retryAfter?: number };

// A saved legacy consent covers only v1 check/setup. Environment overrides never extend it.
export function activityConsent(env: NodeJS.ProcessEnv) {
  const base = collectorBase(env);
  if (!base || (env.MIMI_SEED_TELEMETRY !== undefined && env.MIMI_SEED_TELEMETRY !== '1')) return;
  const saved = readConsent(base);
  if (saved.enabled && saved.scope === 'sdk') return { base, installationId: saved.installationId };
}

// Bind at start and recheck after the operation. No arguments, paths, tool names or results.
export function beginActivity(command: Activity, env: NodeJS.ProcessEnv, send: Send, slot?: DailySlot) {
  const start = activityConsent(env);
  if (!start) return;
  const ci = isUsageCI(env);
  return async () => {
    try {
      const current = activityConsent(env);
      if (!current || current.base !== start.base || current.installationId !== start.installationId) return;
      const body = JSON.stringify({ schema: 2, installationId: start.installationId, runId: randomUUID(), ci, command });
      const now = Date.now();
      const key = [start.base, start.installationId, ci, Math.floor(now / 86_400_000)].join('|');
      if (slot) {
        if (slot.key === key && now < (slot.retryAfter ?? Infinity)) return;
        slot.key = key;
        slot.retryAfter = now + 60_000;
      }
      const response = await send(`${start.base}/api/sdk-usage`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body, redirect: 'error',
      }, 800);
      if (slot?.key === key && response.ok) delete slot.retryAfter;
    } catch { /* Delivery must not affect the command or tool result. */ }
  };
}
