// The one rule (decide()). A **post** is a platform + the account it resolves to + exactly what that platform
// receives (targetKey). An **account** is a platform + the account it resolves to (accountKey). While a send to an
// account has no known outcome, that account is *pending* (ledger.ts) — whatever content the send carried.
//
//     post record      | account pending | approval                         | decision
//     -----------------+-----------------+----------------------------------+------------------------------------
//     posted           | any             | none                             | skip, report already_posted
//     posted           | no              | repost names this record's `at`  | send again (a deliberate repost)
//     any (to send)    | yes             | none for this pending `at`       | block: a send to this account may
//                      |                 |                                  | be live, even for different content
//     sending/unknown  | —               | none for this record's `at`      | block (an older record, no marker)
//     none / failed    | no              | —                                | send
//     (otherwise)      |                 | resendUnknown names the `at`     | send: a person checked it is not live
//
//   An approval (repost / resendUnknown / markPosted) names the exact record it overrides by its `at`, shown in the
//   plan. An `at` is read against this call's post on that platform (its record) and that post's account (its marker)
//   only — after changing the content, preview again and use the `at` the new plan shows. Once used, that record
//   changes (a new `at`), so the same arguments on a retry cannot repost again or resend a newer unknown outcome
//   nobody checked. resendUnknown naming a repost's own marker (same post, already `posted`) approves resending that
//   repost. A post that is only skipped never needs the account, its marker, or its lock.
//
//   Changing a platform's content (text, images, a re-rendered video, the title) makes a different post with its own
//   record, so it is sent — unless that account is pending. Another Page or account is another post and account.

import { accountKey, rejectRetired, targetKey } from './identity.js';
import {
  acquireAccountLock, isAccountLocked, readPending, readRecord, replacePendingIfOurs, writeRecord,
  type PendingRecord, type PostRecord, type SocialTarget,
} from './ledger.js';
import { errorText, M } from './messages.js';
import type { Approval, MarkOutcome, PublishOutcome, SocialPublishInput } from './types.js';

export type Decision =
  | { kind: 'send'; note?: string }
  | { kind: 'skip'; outcome: PublishOutcome }
  | { kind: 'block'; problem: string };

export interface DecideOptions {
  resendUnknown: readonly Approval[];
  repost: readonly Approval[];
  markPosted: readonly Approval[];
}

const approves = (list: readonly Approval[], platform: SocialTarget, at: string) =>
  list.some((a) => a.platform === platform && a.at === at);

/** The single rule — the table at the top of this file. Same answer in the plan, under the lock, and before each send. */
export function decide(
  platform: SocialTarget,
  record: PostRecord | null,
  pending: PendingRecord | null,
  { resendUnknown, repost }: DecideOptions,
  /** This post's key: a marker naming it on a `posted` record is a repost of it, which resendUnknown may resend. */
  key?: string,
): Decision {
  // A person checked that this post's own repost (its marker) is not live: resending it is that repost, approved.
  const resendsRepost = record?.state === 'posted' && pending !== null && key !== undefined && pending.postKey === key
    && approves(resendUnknown, platform, pending.at);
  // A skip sends nothing, so nothing else (another call's pending send, a lock) can stand in its way.
  const reposting = record?.state === 'posted' && (approves(repost, platform, record.at) || resendsRepost);
  if (record?.state === 'posted' && !reposting) {
    return { kind: 'skip', outcome: { platform, status: 'already_posted', id: record.id, url: record.url, at: record.at } };
  }
  if (pending && !approves(resendUnknown, platform, pending.at)) {
    return { kind: 'block', problem: platform === 'tiktok' ? M().accountPendingTikTok(pending.at) : M().accountPending(platform, pending.at) };
  }
  if (reposting && record) return { kind: 'send', note: resendsRepost && pending ? M().resendingUnknown(pending.at) : M().reposting(record.at) };
  if (record?.state === 'sending' || record?.state === 'unknown') {
    if (approves(resendUnknown, platform, record.at)) return { kind: 'send', note: M().resendingUnknown(record.at) };
    // The marker for this record is already approved above; an older record without a marker needs its own approval.
    if (!pending || pending.at !== record.at) {
      return { kind: 'block', problem: platform === 'tiktok' ? M().previousUnknownTikTok(record.at) : M().previousUnknown(platform, record.at) };
    }
  }
  if (pending) return { kind: 'send', note: M().resendingUnknown(pending.at) };
  return { kind: 'send' };
}

export const decisionOptions = (input: SocialPublishInput): DecideOptions =>
  ({ resendUnknown: input.resendUnknown ?? [], repost: input.repost ?? [], markPosted: input.markPosted ?? [] });

/**
 * decide() with the account only when it matters: a post that is only skipped needs neither the account, its
 * pending marker, nor its lock (a published TikTok plan, a disconnected account, another call's send).
 */
export function resolveDecision(platform: SocialTarget, key: string, record: PostRecord | null, input: SocialPublishInput) {
  const opts = decisionOptions(input);
  const own = applyMarks(platform, key, record, null, opts);
  const skipOnly = decide(platform, own.record, null, opts, key);
  // resendUnknown may name this post's own repost marker (decide's resendsRepost): then the account must be read.
  const mayResendRepost = own.record?.state === 'posted' && opts.resendUnknown.some((a) => a.platform === platform);
  if (skipOnly.kind === 'skip' && !mayResendRepost) return { decision: skipOnly, account: null, view: own, locked: false, unresolved: false };
  const account = accountKey(platform, input);
  if (account === null && skipOnly.kind === 'skip') return { decision: skipOnly, account: null, view: own, locked: false, unresolved: false };
  if (account === null) {
    // The platform's own plan check normally says why (no youtube options, TikTok not connected); this is the fallback.
    const decision: Decision = { kind: 'block', problem: M().accountUnresolved(platform) };
    return { decision, account, view: own, locked: false, unresolved: true };
  }
  const view = applyMarks(platform, key, record, effectivePending(platform, account), opts);
  return { decision: decide(platform, view.record, view.pending, opts, key), account, view, locked: isAccountLocked(platform, account), unresolved: false };
}

/**
 * The account's pending marker, unless the send it names did finish: when that send's own outcome was recorded
 * (`posted`, cleanly `failed`, or marked posted — the record's settledAttempt is the marker's attempt), the marker
 * only failed to be cleared and must not block the account as "outcome unknown". Matched by attempt id, not by time:
 * a repost's marker can carry the same millisecond as — or, after a clock step, an earlier one than — the `posted`
 * record it reposts, and must still block until its own outcome is known.
 */
export function effectivePending(platform: SocialTarget, account: string): PendingRecord | null {
  const pending = readPending(platform, account);
  if (!pending) return null;
  const itsPost = readRecord(platform, pending.postKey);
  // A marker from an earlier build has no attempt: fall back to a record strictly newer than it (marks and sends
  // always write a later `at`). Ties and a stepped-back clock keep it blocking — the safe side.
  const settled = (itsPost?.state === 'posted' || itsPost?.state === 'failed')
    && (pending.attempt !== undefined ? itsPost.settledAttempt === pending.attempt : itsPost.at > pending.at);
  return settled ? null : pending;
}

/**
 * `base` (default: now), but always after every `previous`. An approval names a record or marker by its `at`, so
 * whatever a send writes must carry an `at` the record and marker it replaces did not — even within one millisecond
 * or after the clock stepped back — or an approval for the old one (repost, resendUnknown) would still match the new.
 */
export function laterThan(previous: readonly (string | undefined)[], base = Date.now()): string {
  const floors = previous.map((at) => (at === undefined ? Number.NaN : Date.parse(at) + 1)).filter((ms) => !Number.isNaN(ms));
  // The readers reject an unparsable `at`; an unparsable base still must not throw (new Date(NaN).toISOString()).
  return new Date(Math.max(Number.isNaN(base) ? Date.now() : base, ...floors)).toISOString();
}

/**
 * The `at` a marked-posted record gets: just past the `at` that was marked, and past an earlier `posted` record (a
 * repost's). A mark is an outcome like any other: it must leave no record with the `at` an approval in the same call
 * named — `markPosted: [P]` with `repost: [P]` would otherwise mark P and then repost it.
 */
function markedAt(at: string, itsPost: PostRecord | null): string {
  return laterThan([at, itsPost?.state === 'posted' ? itsPost.at : undefined], Date.parse(at));
}

/**
 * What the records say once a person's markPosted approvals are applied: a pending send they found live is posted
 * (and no longer blocks its account), and so is an older unknown record they named. executePublish writes exactly
 * this to disk (persistMarks) before deciding, so the plan and the publish agree.
 */
function applyMarks(platform: SocialTarget, key: string, record: PostRecord | null, pending: PendingRecord | null, opts: DecideOptions) {
  let marked: string | null = null;
  let view = { record, pending };
  if (pending && approves(opts.markPosted, platform, pending.at)) {
    marked = pending.at;
    // The marked send becomes this post's latest `posted` record — a repost's too (keeping the original's id/url), so
    // the repost approval that named the older `at` is used up and cannot send the post once more.
    view = {
      record: pending.postKey === key ? { ...(record?.state === 'posted' ? record : {}), state: 'posted', at: markedAt(pending.at, record) } : record,
      pending: null,
    };
  }
  if (view.record && (view.record.state === 'unknown' || view.record.state === 'sending') && approves(opts.markPosted, platform, view.record.at)) {
    marked = view.record.at;
    view = { ...view, record: { ...view.record, state: 'posted', at: markedAt(view.record.at, null) } };
  }
  return { ...view, marked };
}

/**
 * The account half of markPosted, under the lock: the account's pending send the person found live becomes `posted`
 * (a repost's record keeps its id/url and moves past its old `at`), and its marker is cleared (compare-and-set). It
 * needs only the account, not this call's content, so it also works when the content can no longer be planned (a
 * deleted render). Returns the `at` it marked, or null.
 */
function markPendingPosted(platform: SocialTarget, account: string, marks: readonly Approval[]): string | null {
  const pending = readPending(platform, account);
  if (!pending || !approves(marks, platform, pending.at)) return null;
  const itsPost = readRecord(platform, pending.postKey);
  writeRecord(platform, pending.postKey,
    { ...(itsPost?.state === 'posted' ? itsPost : {}), state: 'posted', at: markedAt(pending.at, itsPost), settledAttempt: pending.attempt });
  replacePendingIfOurs(platform, account, pending, null);
  return pending.at;
}

/**
 * Write the person's markPosted approvals (applyMarks) to disk, each under its account's lock: the approved pending
 * send — or older unknown record — becomes `posted`, and that send's marker is cleared (compare-and-set). Nothing is
 * sent for it.
 */
export function persistMarks(input: SocialPublishInput): void {
  const marks = input.markPosted ?? [];
  for (const platform of new Set(marks.map((m) => m.platform))) {
    if (!input.targets.includes(platform)) continue;
    const key = targetKey(platform, input, null);
    const account = accountKey(platform, input);
    if (key === null || account === null) continue; // the plan blocks these (markNeedsAccount, or not connected)
    const lock = acquireAccountLock(platform, account);
    try {
      markPendingPosted(platform, account, marks);
      const record = readRecord(platform, key);
      if (record && (record.state === 'unknown' || record.state === 'sending') && approves(marks, platform, record.at)) {
        writeRecord(platform, key, { ...record, state: 'posted', at: markedAt(record.at, null) });
      }
    } finally {
      lock.release();
    }
  }
}

/**
 * markPosted for a plan that is blocked (nothing will be sent): record the approved pending sends of each target's
 * account anyway. A person confirmed they are live, and that does not depend on the content still being postable —
 * e.g. the rendered video was moved after an upload whose outcome was unknown, which would otherwise leave the
 * channel blocked for good.
 */
export function recordMarksOnly(input: SocialPublishInput): MarkOutcome[] {
  rejectRetired(input);
  const marks = input.markPosted ?? [];
  const outcomes: MarkOutcome[] = [];
  for (const platform of new Set(marks.map((m) => m.platform))) {
    if (!input.targets.includes(platform)) continue;
    const account = accountKey(platform, input);
    if (account === null) {
      outcomes.push({ platform, error: M().markNeedsAccount(platform) });
      continue;
    }
    try {
      const lock = acquireAccountLock(platform, account);
      try {
        const marked = markPendingPosted(platform, account, marks);
        outcomes.push(marked ? { platform, marked } : { platform });
      } finally {
        lock.release();
      }
    } catch (error) {
      outcomes.push({ platform, error: errorText(error) });
    }
  }
  return outcomes;
}
