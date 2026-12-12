import { createHash } from 'node:crypto';
import { getVideoSettings } from './api.js';
import { ensureTikTokPublishConfig } from './auth.js';
import { requireTikTokBusinessConfig } from './config.js';
import { assertCaption, assertHttpsUrl, assertSourceFile, inspectVideo } from './post-validation.js';
import { assertUnreserved, existingBlockingAudit, readPlan, savePlan } from './posting-store.js';
import type { PlanVideoPostInput, TikTokPostInfo, TikTokPostPlan, TikTokPublishRequest } from './types.js';
import { postingMessages as M } from './posting-messages.js';

const PLAN_TTL_MS = 30 * 60 * 1000;

function postInfo(input: PlanVideoPostInput): TikTokPostInfo {
  return {
    caption: input.caption?.trim() || undefined,
    is_brand_organic: input.isBrandOrganic ?? false,
    is_branded_content: input.isBrandedContent ?? false,
    disable_comment: input.disableComment ?? false,
    disable_duet: input.disableDuet ?? false,
    disable_stitch: input.disableStitch ?? false,
    thumbnail_offset: input.thumbnailOffsetMs,
    is_ai_generated: input.isAiGenerated ?? true,
  };
}

function planIdFor(openId: string, contentHash: string, request: TikTokPublishRequest): string {
  return createHash('sha256').update(JSON.stringify({ openId, contentHash, request })).digest('hex').slice(0, 32);
}

export async function planVideoPost(input: PlanVideoPostInput): Promise<TikTokPostPlan> {
  assertSourceFile(input.sourceFilePath);
  assertHttpsUrl(input.videoUrl, 'videoUrl');
  if (input.customThumbnailUrl) assertHttpsUrl(input.customThumbnailUrl, 'customThumbnailUrl');
  assertCaption(input.caption ?? '');

  const config = await ensureTikTokPublishConfig();
  const settings = await getVideoSettings(config);
  const { facts, contentHash } = await inspectVideo(input, settings);
  const duplicate = existingBlockingAudit(config.openId, contentHash);
  if (duplicate) {
    throw new Error(M().duplicatePlan(duplicate.state, duplicate.publishId ?? 'unknown'));
  }
  assertUnreserved(config.openId, contentHash);

  const request: TikTokPublishRequest = {
    business_id: config.openId,
    video_url: input.videoUrl,
    ...(input.customThumbnailUrl ? { custom_thumbnail_url: input.customThumbnailUrl } : {}),
    post_info: postInfo(input),
  };
  const planId = planIdFor(config.openId, contentHash, request);
  const now = Date.now();
  const plan: TikTokPostPlan = {
    planId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PLAN_TTL_MS).toISOString(),
    openId: config.openId,
    contentHash,
    sourceFilePath: input.sourceFilePath,
    videoFacts: facts,
    request,
    settings,
    warnings: [...M().warnings],
  };
  savePlan(plan);
  return plan;
}

function assertFresh(plan: TikTokPostPlan): void {
  const expires = Date.parse(plan.expiresAt);
  if (!Number.isFinite(expires) || expires !== Date.parse(plan.createdAt) + PLAN_TTL_MS) {
    throw new Error(M().invalidPlan);
  }
  if (expires <= Date.now()) throw new Error(M().planExpired);
}

export function loadPostPlan(planId: string): TikTokPostPlan {
  const plan = readPlan(planId);
  if (!plan) throw new Error(M().planNotFound(planId));
  if (plan.planId !== planId || plan.request?.business_id !== plan.openId
    || !plan.request?.post_info || !/^[a-f0-9]{64}$/.test(plan.contentHash)
    || planIdFor(plan.openId, plan.contentHash, plan.request) !== planId) {
    throw new Error(M().invalidPlan);
  }
  assertFresh(plan);
  return plan;
}

export function assertPublishable(plan: TikTokPostPlan, openId: string): void {
  // Refreshing credentials may have taken us past the expiry time.
  assertFresh(plan);
  if (openId !== plan.openId) throw new Error(M().accountMismatch);
  const duplicate = existingBlockingAudit(plan.openId, plan.contentHash);
  if (duplicate) throw new Error(M().duplicateBlocked(duplicate.state));
  assertUnreserved(plan.openId, plan.contentHash);
}

/** Cross-post checks every target locally before any platform sends a request. */
export function preflightPlannedVideo(planId: string): TikTokPostPlan {
  const plan = loadPostPlan(planId);
  assertPublishable(plan, requireTikTokBusinessConfig().openId);
  return plan;
}
