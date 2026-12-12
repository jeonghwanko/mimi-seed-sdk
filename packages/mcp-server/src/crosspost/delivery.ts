import { requireFacebookConfig } from '../facebook/config.js';
import { requireInstagramConfig } from '../instagram/config.js';
import { requireThreadsConfig } from '../threads/config.js';
import * as facebook from '../facebook/api.js';
import * as instagram from '../instagram/api.js';
import * as threads from '../threads/api.js';
import { preflightPlannedVideo, publishPlannedVideo } from '../tiktok-business/posting.js';
import { TikTokApiError } from '../tiktok-business/api.js';
import { ensureTikTokPublishConfig } from '../tiktok-business/auth.js';
import { metaErrorStatus } from '../lib/meta-auth.js';
import type { SocialTarget } from './ledger.js';
import { M } from './messages.js';
import type { PlannedPost, SocialPublishInput } from './types.js';

/**
 * An error raised after the request may already have taken effect (e.g. a lost response). Recorded as `unknown`, never `failed`, so a retry cannot publish the same post twice.
 */
class AmbiguousOutcomeError extends Error {
  constructor(readonly original: unknown) {
    super(original instanceof Error ? original.message : String(original), { cause: original });
  }
}

export function isAmbiguous(error: unknown): boolean {
  return error instanceof AmbiguousOutcomeError;
}

/**
 * Runs one platform's publishing call and classifies a failure by **whether the publishing request had been sent**.
 * Each platform function calls onPublishStart right before the request that makes the post visible (Meta's publish
 * step, TikTok's publish). Before it, any failure — a timeout, a dropped
 * connection, a rejected container — published nothing and is a clean `failed`. After it, only a definite rejection
 * (`definite(error)`) proves nothing was published; anything else (a 5xx, a timeout, a lost response, a write that
 * failed after success) is ambiguous and recorded `unknown`, so it is never resent.
 */
async function tracked<T>(run: (onPublishStart: () => void) => Promise<T>, definite: (error: unknown) => boolean): Promise<T> {
  let started = false;
  try {
    return await run(() => { started = true; });
  } catch (error) {
    if (started && !definite(error)) throw new AmbiguousOutcomeError(error);
    throw error;
  }
}

/** Meta answered the publishing request with a 4xx: it refused it, so nothing was published. */
const metaRejected = (error: unknown) => {
  const status = metaErrorStatus(error);
  return status !== undefined && status >= 400 && status < 500;
};
/** TikTok's known failures are rethrown as-is; its unknown outcomes are wrapped or flagged. */
const tiktokRejected = (error: unknown) => error instanceof TikTokApiError && !error.outcomeUnknown;

/**
 * Check every target before sending to any of them.
 */
export async function preflight(platform: SocialTarget, input: SocialPublishInput): Promise<void> {
  switch (platform) {
    case 'facebook':
      await facebook.getPage(requireFacebookConfig({ profile: input.facebook?.profile }));
      return;
    case 'instagram':
      await instagram.getAccount(requireInstagramConfig({ profile: input.instagram?.profile }));
      return;
    case 'threads':
      await threads.getAccount(requireThreadsConfig({ profile: input.threads?.profile }));
      return;
    case 'youtube': throw new Error(M().retired);
    case 'tiktok':
      await ensureTikTokPublishConfig();
      preflightPlannedVideo(input.tiktok!.planId);
      return;
  }
}

export async function send(platform: SocialTarget, input: SocialPublishInput, post: PlannedPost): Promise<{ id?: string; url?: string }> {
  const text = post.text ?? '';
  const images = input.imageUrls ?? [];
  switch (platform) {
    case 'facebook': {
      const cfg = requireFacebookConfig({ profile: input.facebook?.profile });
      const r = await tracked((onPublishStart) => (images.length > 1
        ? facebook.postMultiPhoto(cfg, images, text, { onPublishStart })
        : facebook.postPhoto(cfg, images[0], text, { onPublishStart })), metaRejected);
      return { id: r.id, url: r.permalink };
    }
    case 'instagram': {
      const cfg = requireInstagramConfig({ profile: input.instagram?.profile });
      const r = await tracked((onPublishStart) => (images.length > 1
        ? instagram.postCarousel(cfg, images, text, { onPublishStart })
        : instagram.postImage(cfg, images[0], text, { onPublishStart })), metaRejected);
      return { id: r.id, url: r.permalink };
    }
    case 'threads': {
      const cfg = requireThreadsConfig({ profile: input.threads?.profile });
      const r = await tracked((onPublishStart) => (input.videoUrl
        ? threads.postVideo(cfg, input.videoUrl, text, undefined, { onPublishStart })
        : images.length > 1
          ? threads.postCarousel(cfg, images, text, { onPublishStart })
          : threads.postText(cfg, text, images[0], { onPublishStart })), metaRejected);
      return { id: r.id, url: r.permalink };
    }
    case 'youtube': throw new Error(M().retired);
    case 'tiktok': {
      const r = await tracked((onPublishStart) => publishPlannedVideo(input.tiktok!.planId, true, { onPublishStart }), tiktokRejected);
      return { id: r.publishId };
    }
  }
}
