// social_publish entry point. plan.ts previews locally, decisions.ts applies the same duplicate rules
// at every stage, and attempt.ts records each send before the next target can start.
import { publishOne } from './attempt.js';
import { decide, decisionOptions, effectivePending, persistMarks, resolveDecision } from './decisions.js';
import { preflight } from './delivery.js';
import { rejectRetired, targetKey } from './identity.js';
import { acquireAccountLock, inProgressMessage, readRecord, type AccountLock, type SocialTarget } from './ledger.js';
import { errorText, M } from './messages.js';
import type { PublishOutcome, PublishPlan, SocialPublishInput } from './types.js';

export { decide, recordMarksOnly } from './decisions.js';
export { accountKey, targetKey } from './identity.js';
export { planPublish } from './plan.js';
export type { Approval, MarkOutcome, PlannedPost, PublishOutcome, PublishPlan, SocialPublishInput } from './types.js';

export const SOCIAL_TARGETS = ['facebook', 'instagram', 'threads', 'youtube', 'tiktok'] as const satisfies readonly SocialTarget[];

/**
 * Publish to every target in order. Call only with an approved plan whose `ok` is true.
 *   1. Lock every account that a post will be sent to (posts that are only skipped need no lock), then re-apply
 *      decide() to the records under the locks.
 *   2. Preflight every post that will be sent; if one fails, nothing is sent.
 *   3. Before each publishing call, confirm the lock is still ours and decide() once more (a long earlier upload, or
 *      a suspend, may have let another call in); mark the account pending; send; record the outcome.
 */
export async function executePublish(input: SocialPublishInput, plan: PublishPlan): Promise<PublishOutcome[]> {
  rejectRetired(input);
  if (plan.posts.some(post => post.platform === 'youtube')) throw new Error(M().retired);
  if (!plan.ok) throw new Error(M().planBlocked);
  const opts = decisionOptions(input);
  const locks: AccountLock[] = [];
  try {
    persistMarks(input);
    const decisions = plan.posts.map((post) => {
      const { platform } = post;
      const key = targetKey(platform, input, null);
      if (key === null) throw new Error(M().planBlocked); // the plan already blocks these
      const { decision: preliminary, account, locked } = resolveDecision(platform, key, readRecord(platform, key), input);
      // Blocked because a send to this account is still running: say so, rather than "outcome unknown".
      if (preliminary.kind === 'block' && locked) throw new Error(inProgressMessage());
      let lock: AccountLock | null = null;
      if (preliminary.kind === 'send' && account !== null) {
        lock = acquireAccountLock(platform, account);
        locks.push(lock);
      }
      // Re-read under the lock: a concurrent call may have changed the records since the plan was made.
      const decision = lock && account !== null
        ? decide(platform, readRecord(platform, key), effectivePending(platform, account), opts, key)
        : preliminary;
      return { post, key, account: account ?? '', lock, decision };
    });
    const blocked = decisions.find((d) => d.decision.kind === 'block');
    if (blocked && blocked.decision.kind === 'block') throw new Error(blocked.decision.problem);

    // Preflight every post that will be sent, before sending to any.
    for (const { post, decision } of decisions) {
      if (decision.kind !== 'send') continue;
      try {
        await preflight(post.platform, input);
      } catch (error) {
        const reason = M().preflightFailed(post.platform, errorText(error));
        return decisions.map(({ post: p, decision: d }) => (d.kind === 'skip'
          ? d.outcome
          : { platform: p.platform, status: 'failed' as const, error: p.platform === post.platform ? reason : M().notSentPreflight(post.platform) }));
      }
    }

    const outcomes: PublishOutcome[] = [];
    let ledgerBroken: string | undefined;
    for (const { post, key, account, lock, decision } of decisions) {
      const { platform } = post;
      if (decision.kind === 'skip' || !lock) {
        if (decision.kind === 'skip') outcomes.push(decision.outcome);
        continue;
      }
      if (ledgerBroken !== undefined) {
        // Nothing can be recorded, so nothing more is sent: a resend could not be told apart from a first send.
        outcomes.push({ platform, status: 'failed', error: M().notSentNoLedger(ledgerBroken) });
        continue;
      }
      const result = await publishOne(post, input, key, account, lock, opts);
      outcomes.push(result.outcome);
      ledgerBroken = result.ledgerBroken;
    }
    return outcomes;
  } finally {
    for (const lock of locks.reverse()) lock.release();
  }
}
