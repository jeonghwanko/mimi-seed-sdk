import type { PendingRecord, PostRecord, SocialTarget } from './ledger.js';

export interface SocialPublishInput {
  targets: SocialTarget[];
  text: string;
  imageUrls?: string[];
  videoUrl?: string;
  videoFilePath?: string;
  facebook?: { profile?: string; text?: string };
  instagram?: { profile?: string; text?: string };
  threads?: { profile?: string; text?: string };
  youtube?: {
    profile?: string;
    expectedChannelId: string;
    title?: string;
    description?: string;
    tags?: string[];
    privacyStatus?: 'private' | 'unlisted' | 'public';
    madeForKids?: boolean;
    containsSyntheticMedia?: boolean;
  };
  tiktok?: { planId: string };
  /**
   * Unknown outcomes a person has checked are not live, each named by the platform and the `at` the plan showed for
   * it: send again. A newer unknown outcome (a different `at`) stays blocked.
   */
  resendUnknown?: Approval[];
  /** Posts to make again on purpose though that content already went out, each named by the posted record's `at`. */
  repost?: Approval[];
  /**
   * Unknown outcomes a person checked and found **live**, each named by the `at` the plan showed: they are recorded as
   * posted (nothing is sent for them) and their account is no longer blocked.
   */
  markPosted?: Approval[];
}

/** An approval for one specific record: the platform and the `at` the plan showed for that record. */
export interface Approval {
  platform: SocialTarget;
  at: string;
}

export interface PlannedPost {
  platform: SocialTarget;
  /** What would be called, e.g. "threads carousel (3 images)". */
  action: string;
  text?: string;
  media?: string[];
  /** Why this target cannot be posted. Any problem in any target blocks the whole publish. */
  problems: string[];
  /** What an earlier call recorded for this exact post, if anything. */
  record?: PostRecord;
  /** An unresolved send to this account (its `at` is what resendUnknown must name). */
  pending?: PendingRecord;
}

export interface PublishPlan {
  ok: boolean;
  posts: PlannedPost[];
}

export type PublishOutcome =
  | { platform: SocialTarget; status: 'posted'; id?: string; url?: string; warning?: string }
  | { platform: SocialTarget; status: 'already_posted'; id?: string; url?: string; at: string }
  | { platform: SocialTarget; status: 'unknown_outcome'; error?: string; at: string }
  | { platform: SocialTarget; status: 'failed'; error: string };

export interface MarkOutcome {
  platform: SocialTarget;
  /** The pending `at` recorded as posted; absent when nothing on the account matched. */
  marked?: string;
  error?: string;
}
