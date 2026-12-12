import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { requireFacebookConfig } from '../facebook/config.js';
import { requireInstagramConfig } from '../instagram/config.js';
import { requireThreadsConfig } from '../threads/config.js';
import { loadTikTokBusinessConfig } from '../tiktok-business/config.js';
import type { SocialTarget } from './ledger.js';
import { M } from './messages.js';
import type { SocialPublishInput } from './types.js';

// Keep historical ledger keys readable, but reject retired inputs before any account or file lookup.
export function rejectRetired(input: SocialPublishInput): void {
  if (input.targets.includes('youtube') || input.youtube !== undefined || input.videoFilePath !== undefined ||
      [input.markPosted, input.repost, input.resendUnknown].some(list => list?.some(entry => entry.platform === 'youtube'))) {
    throw new Error(M().retired);
  }
}

/** The Page or account a Meta profile resolves to (project mapping, default file), or null when not connected. */
function metaAccount(platform: 'facebook' | 'instagram' | 'threads', input: SocialPublishInput): string | null {
  const profile = input[platform]?.profile;
  try {
    return platform === 'facebook'
      ? `page:${requireFacebookConfig({ profile }).pageId}`
      : `user:${(platform === 'instagram' ? requireInstagramConfig : requireThreadsConfig)({ profile }).userId}`;
  } catch {
    // Not connected: targetKey/accountKey return null, and the plan blocks the target (connect it or drop it).
    return null;
  }
}

/**
 * The identity of one post: exactly what one platform would receive (the account, text, media, and options). Null
 * when a Meta target's account cannot be resolved (not connected): its identity is unknown, and the plan blocks it.
 */
export function targetKey(
  platform: SocialTarget,
  input: SocialPublishInput,
  /** The video file's identity, captured once per call so the key and the upload check describe the same file. */
  videoFile = input.videoFilePath ? fileIdentity(input.videoFilePath) : null,
): string | null {
  const images = input.imageUrls ?? [];
  const payload = platform === 'youtube'
    ? {
      youtube: input.youtube ?? null,
      title: youtubeTitle(input),
      description: input.youtube?.description ?? input.text,
      // The path alone would treat a re-rendered file as the same video: include its size and modification time.
      videoFile: input.videoFilePath ? { path: input.videoFilePath, ...videoFile } : null,
    }
    : platform === 'tiktok'
      ? { planId: input.tiktok?.planId ?? null }
      : {
        // The account the profile resolves to (project mapping, default file), not just the requested name: the same
        // content for another Page or account is a different post.
        account: metaAccount(platform, input) ?? UNRESOLVED,
        text: input[platform]?.text ?? input.text,
        images,
        videoUrl: platform === 'threads' ? input.videoUrl ?? null : null,
      };
  if ((payload as { account?: unknown }).account === UNRESOLVED) return null;
  return createHash('sha256').update(JSON.stringify({ platform, payload })).digest('hex');
}

const UNRESOLVED = Symbol('unresolved account');

/**
 * The account a target posts to: the resolved Page/user (Meta), the channel (YouTube), the TikTok account the plan
 * belongs to. Null when it cannot be resolved; the plan blocks such a target.
 */
export function accountKey(platform: SocialTarget, input: SocialPublishInput): string | null {
  if (platform === 'youtube') return input.youtube ? `channel:${input.youtube.expectedChannelId}` : null;
  // The connected TikTok account (publishing refuses a plan made for another one). Read from the config, not the plan:
  // a published or expired plan must still resolve, or a retry could never skip it.
  if (platform === 'tiktok') {
    const openId = loadTikTokBusinessConfig()?.openId;
    return input.tiktok && openId ? `openid:${openId}` : null;
  }
  return metaAccount(platform, input);
}

function fileIdentity(file: string): { size: number; mtimeMs: number } | { missing: true } {
  try {
    const stat = fs.statSync(file);
    return { size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) };
  } catch {
    // A missing file is part of the identity too; the plan reports it as a problem separately.
    return { missing: true };
  }
}

function youtubeTitle(input: SocialPublishInput): string {
  return input.youtube?.title ?? input.text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
}
