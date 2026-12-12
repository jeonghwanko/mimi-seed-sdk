import { requireFacebookConfig } from '../facebook/config.js';
import { requireInstagramConfig } from '../instagram/config.js';
import { requireThreadsConfig } from '../threads/config.js';
import { preflightPlannedVideo } from '../tiktok-business/posting.js';
import { resolveDecision } from './decisions.js';
import { accountKey, rejectRetired, targetKey } from './identity.js';
import { inProgressMessage, readRecord, type SocialTarget } from './ledger.js';
import { errorText, M } from './messages.js';
import type { PlannedPost, PublishPlan, SocialPublishInput } from './types.js';

const TEXT_LIMIT: Record<'facebook' | 'instagram' | 'threads', number> = { facebook: 63_206, instagram: 2_200, threads: 500 };
const IMAGE_LIMIT: Record<'facebook' | 'instagram' | 'threads', number> = { facebook: 10, instagram: 10, threads: 20 };

function metaTextProblems(platform: 'facebook' | 'instagram' | 'threads', text: string): string[] {
  const max = TEXT_LIMIT[platform];
  return text.length > max ? [M().textTooLong(platform, max, text.length)] : [];
}

function planMeta(platform: 'facebook' | 'instagram' | 'threads', input: SocialPublishInput): PlannedPost {
  const options = input[platform];
  const text = options?.text ?? input.text;
  const images = input.imageUrls ?? [];
  const problems = metaTextProblems(platform, text);
  try {
    const load = { facebook: requireFacebookConfig, instagram: requireInstagramConfig, threads: requireThreadsConfig }[platform];
    load({ profile: options?.profile });
  } catch (error) {
    problems.push(M().notConnected(errorText(error)));
  }
  if (images.length > IMAGE_LIMIT[platform]) problems.push(M().tooManyImages(IMAGE_LIMIT[platform], images.length));

  if (platform === 'threads') {
    if (input.videoUrl && images.length > 0) problems.push(M().imageAndVideo);
    if (!input.videoUrl && images.length === 0 && !text.trim()) problems.push(M().textRequired);
    const action = input.videoUrl ? 'threads video'
      : images.length > 1 ? `threads carousel (${images.length} images)`
        : images.length === 1 ? 'threads image' : 'threads text';
    return { platform, action, text, media: input.videoUrl ? [input.videoUrl] : images, problems };
  }
  if (images.length === 0) problems.push(M().needsImages(platform, IMAGE_LIMIT[platform]));
  const action = images.length > 1 ? `${platform} ${platform === 'facebook' ? 'multi-photo' : 'carousel'} (${images.length} images)` : `${platform} photo`;
  return { platform, action, text, media: images, problems };
}

function planTikTok(input: SocialPublishInput): PlannedPost {
  const problems: string[] = [];
  let caption: string | undefined;
  if (!input.tiktok?.planId) {
    problems.push(M().tiktokPlan);
  } else {
    try {
      // Every local check publishPlannedVideo makes (plan, account, duplicate audit), so TikTok cannot fail after
      // the other platforms have posted.
      caption = preflightPlannedVideo(input.tiktok.planId).request.post_info.caption;
    } catch (error) {
      problems.push(M().tiktokPlanInvalid(errorText(error)));
    }
  }
  return { platform: 'tiktok', action: `tiktok planned video — ${M().tiktokCaption}`, text: caption, problems };
}

/** No network: config files, the TikTok plan file, and the post and account records are all local. */
export function planPublish(input: SocialPublishInput): PublishPlan {
  rejectRetired(input);
  const seen = new Set<SocialTarget>();
  const posts = input.targets.map((platform): PlannedPost => {
    if (platform === 'youtube') throw new Error(M().retired);
    const post = platform === 'tiktok' ? planTikTok(input) : planMeta(platform, input);
    const duplicate = seen.has(platform);
    seen.add(platform);
    const key = targetKey(platform, input);
    // Null: not connected, already reported by the platform's own plan check.
    if (key !== null) {
      const record = readRecord(platform, key);
      if (record) post.record = record;
      const resolved = resolveDecision(platform, key, record, input);
      if (resolved.view.pending) post.pending = resolved.view.pending;
      const { decision } = resolved;
      const markNote = resolved.view.marked ? M().markedPosted(resolved.view.marked) : null;
      if (decision.kind === 'skip') {
        // It will not be sent, so its current state (an expired token or TikTok plan, a pending send of other
        // content, another call's lock) must not block the others.
        // TikTok's own duplicate guard refuses a published plan, so a repost there needs a new plan instead.
        const at = resolved.view.record!.at;
        post.action = platform === 'tiktok' ? M().alreadyPostedTikTok(at) : M().alreadyPostedHint(platform, at);
        post.problems = [];
      } else if (resolved.locked) {
        // A live lock is not a crash: another call is publishing to this account right now.
        post.problems.push(inProgressMessage());
      } else if (decision.kind === 'block') {
        // An unresolved account is already explained by the platform's own check; only say it if nothing else did.
        if (!resolved.unresolved || post.problems.length === 0) post.problems.push(decision.problem);
      } else if (decision.note) {
        post.action = `${post.action} — ${decision.note}`;
      }
      if (markNote) post.action = `${post.action} — ${markNote}`;
      // A mark is written under the account's lock: without the account it would be shown here but never saved.
      if (resolved.view.marked && accountKey(platform, input) === null) post.problems.push(M().markNeedsAccount(platform));
    }
    if (duplicate) post.problems.push(M().duplicateTarget(platform));
    return post;
  });
  return { ok: posts.every((p) => p.problems.length === 0), posts };
}
