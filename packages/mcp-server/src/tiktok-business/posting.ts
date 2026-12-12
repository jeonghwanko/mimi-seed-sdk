import { TikTokApiError, publishVideo } from './api.js';
import { ensureTikTokPublishConfig } from './auth.js';
import { assertPublishable, loadPostPlan } from './post-plan.js';
import { assertCaption, assertThumbnailOffset, assertVideoFacts, countMentions, fpsValue } from './post-validation.js';
import { acquirePublishLock, existingBlockingAudit, releasePublishLock, saveAudit } from './posting-store.js';
import { shouldReleasePublishLock, statusState } from './publish-status.js';
import type { TikTokPublishAudit } from './types.js';
import { postingMessages as M } from './posting-messages.js';

export { loadPostPlan, planVideoPost, preflightPlannedVideo } from './post-plan.js';
export { listPublishAudits } from './posting-store.js';
export { checkPublishStatus } from './publish-status.js';
export type { AuditState, PlanVideoPostInput, TikTokPostPlan, TikTokPublishAudit } from './types.js';

function safeUrl(value: string): string {
  const url = new URL(value);
  return `${url.origin}${url.pathname}`;
}

export interface PublishPlannedVideoHooks {
  /** Called right before the publish request. A failure before it sent nothing. */
  onPublishStart?: () => void;
}

export async function publishPlannedVideo(planId: string, confirmPublish: boolean, hooks: PublishPlannedVideoHooks = {}) {
  if (!confirmPublish) throw new Error(M().confirmRequired);
  const plan = loadPostPlan(planId);
  const config = await ensureTikTokPublishConfig();
  assertPublishable(plan, config.openId);

  const now = new Date().toISOString();
  const baseAudit: TikTokPublishAudit = {
    planId,
    contentHash: plan.contentHash,
    openId: plan.openId,
    state: 'unknown',
    createdAt: now,
    updatedAt: now,
    caption: plan.request.post_info.caption,
    videoUrl: safeUrl(plan.request.video_url),
  };

  acquirePublishLock(plan.openId, plan.contentHash);
  try {
    saveAudit(baseAudit);
  } catch (error) {
    releasePublishLock(plan.openId, plan.contentHash);
    throw error;
  }

  let result;
  let started = false;
  try {
    hooks.onPublishStart?.();
    started = true;
    result = await publishVideo(config, plan.request);
  } catch (error) {
    const knownFailure = !started || (error instanceof TikTokApiError && !error.outcomeUnknown);
    const audit: TikTokPublishAudit = {
      ...baseAudit,
      state: knownFailure ? 'failed' : 'unknown',
      updatedAt: new Date().toISOString(),
      requestId: error instanceof TikTokApiError ? error.requestId : undefined,
      error: error instanceof Error ? error.message : String(error),
    };
    saveAudit(audit);
    if (knownFailure) {
      releasePublishLock(plan.openId, plan.contentHash);
    } else {
      throw new Error(M().outcomeUnknown(audit.error ?? ''), { cause: error });
    }
    throw error;
  }

  const publishId = result?.share_id ?? result?.publish_id;
  if (typeof publishId !== 'string' || !publishId.trim()) {
    const error = M().noShareId;
    saveAudit({
      ...baseAudit,
      updatedAt: new Date().toISOString(),
      error,
    });
    throw new TikTokApiError(M().noRetry(error), undefined, undefined, true);
  }

  const audit: TikTokPublishAudit = {
    ...baseAudit,
    publishId,
    state: 'pending',
    updatedAt: new Date().toISOString(),
  };
  try {
    saveAudit(audit);
  } catch (error) {
    throw new Error(M().auditFailed, {
      cause: error,
    });
  }
  return { publishId, state: 'pending', planId, audit };
}

export const __testing = {
  assertCaption,
  assertThumbnailOffset,
  assertVideoFacts,
  acquirePublishLock,
  countMentions,
  existingBlockingAudit,
  fpsValue,
  releasePublishLock,
  safeUrl,
  shouldReleasePublishLock,
  statusState,
};
