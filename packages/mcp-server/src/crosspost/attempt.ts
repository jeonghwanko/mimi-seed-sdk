import { randomUUID } from 'node:crypto';
import { decide, effectivePending, laterThan, type DecideOptions, type Decision } from './decisions.js';
import { isAmbiguous, send } from './delivery.js';
import {
  readPending, readRecord, replacePendingIfOurs, writePending, writeRecord,
  type AccountLock, type PendingRecord, type PostRecord, type SocialTarget,
} from './ledger.js';
import { errorText, M } from './messages.js';
import type { PlannedPost, PublishOutcome, SocialPublishInput } from './types.js';

/**
 * Replaces (or, for null, clears) this send's own account marker — compare-and-set, so a marker another call wrote
 * meanwhile is never erased. Returns a note to report instead of throwing (callers keep their own error), or null.
 */
function settlePending(platform: SocialTarget, account: string, ours: { postKey: string; at: string; attempt?: string }, next: PendingRecord | null): string | null {
  try {
    return replacePendingIfOurs(platform, account, ours, next) ? null : M().pendingTakenOver;
  } catch (error) {
    return M().pendingNotCleared(errorText(error));
  }
}

interface AttemptResult {
  outcome: PublishOutcome;
  /** Stop the remaining sends if their outcomes could no longer be recorded. */
  ledgerBroken?: string;
}

/** Recheck the lock and the ledger immediately before sending. Keep the marker until the outcome is durable. */
export async function publishOne(
  post: PlannedPost,
  input: SocialPublishInput,
  key: string,
  account: string,
  lock: AccountLock,
  opts: DecideOptions,
): Promise<AttemptResult> {
  const { platform } = post;
  let now: Decision;
  let current: PostRecord | null;
  let replacedMarkerAt: string | undefined;
  try {
    lock.confirmHeld();
    current = readRecord(platform, key);
    // The raw marker (even one effectivePending ignores) is overwritten below: the new one must not reuse its `at`.
    replacedMarkerAt = readPending(platform, account)?.at;
    now = decide(platform, current, effectivePending(platform, account), opts, key);
  } catch (error) {
    return { outcome: { platform, status: 'failed', error: errorText(error) } };
  }
  if (now.kind === 'skip') return { outcome: now.outcome };
  if (now.kind === 'block') return { outcome: { platform, status: 'failed', error: now.problem } };

  // A repost must never downgrade the `posted` record: that content is live, and a later plain call has to keep
  // skipping it even if this repost fails. The attempt is tracked on the account marker alone.
  const reposting = current?.state === 'posted';
  const startedAt = laterThan([current?.at, replacedMarkerAt]);
  const attempt = randomUUID();
  const ours = { postKey: key, at: startedAt, attempt };
  try {
    writePending(platform, account, { ...ours, state: 'sending' });
    try {
      if (!reposting) writeRecord(platform, key, { state: 'sending', at: startedAt });
    } catch (recordError) {
      // Nothing was sent: do not leave the account looking pending. Report the record error, not a cleanup one.
      settlePending(platform, account, ours, null);
      throw recordError;
    }
  } catch (error) {
    // Not sent. Stop here instead of throwing, so the results of platforms already posted are not lost.
    const ledgerBroken = errorText(error);
    return { outcome: { platform, status: 'failed', error: M().notSentNoLedger(ledgerBroken) }, ledgerBroken };
  }

  let ledgerBroken: string | undefined;
  let sent: { id?: string; url?: string };
  try {
    sent = await send(platform, input, post);
  } catch (error) {
    const ambiguous = isAmbiguous(error);
    // Record and marker share the send's start time, whatever is written when: that is the one `at` a person
    // approves with resendUnknown, even if one of the two writes below fails.
    const at = ambiguous ? startedAt : laterThan([startedAt]);
    let reported = errorText(error);
    try {
      // Unknown keeps the account pending (blocks even edited content); a clean failure releases it.
      if (ambiguous) {
        const note = settlePending(platform, account, ours, { postKey: key, state: 'unknown', at, attempt });
        if (!reposting) writeRecord(platform, key, { state: 'unknown', at, error: reported });
        if (note) reported = `${reported} ${note}`;
      } else {
        // A repost keeps its `posted` record as is, but names this attempt on it: nothing went out, so its marker
        // must not block the account as unknown if clearing it fails.
        writeRecord(platform, key, reposting && current
          ? { ...current, settledAttempt: attempt }
          : { state: 'failed', at, error: reported, settledAttempt: attempt });
        const note = settlePending(platform, account, ours, null);
        if (note) reported = `${reported} ${note}`;
      }
    } catch (writeError) {
      // Both records stay `sending`, which decide() treats like unknown: safe, at worst it needs a manual check.
      ledgerBroken = errorText(writeError);
      // A clean refusal sent nothing, but the account will read as unknown: say how to clear it.
      if (!ambiguous) reported = `${reported} ${M().failedUnrecorded(platform, startedAt, ledgerBroken)}`;
    }
    const outcome: PublishOutcome = ambiguous
      ? { platform, status: 'unknown_outcome', error: reported, at }
      : { platform, status: 'failed', error: reported };
    return { outcome, ledgerBroken };
  }

  // Posted. A failure to write that down must never turn into `failed` (which would be resent): the records keep
  // `sending`, so the next call reports the account as pending instead of posting again.
  let warning: string | null;
  try {
    writeRecord(platform, key, { state: 'posted', at: laterThan([startedAt]), ...sent, settledAttempt: attempt });
    // Posted and recorded. A marker that could not be cleared would block this account: say so in the result.
    warning = settlePending(platform, account, ours, null);
  } catch (writeError) {
    // Live but unrecorded: the marker stays, so the account reads as pending until a person confirms the post.
    ledgerBroken = errorText(writeError);
    warning = M().postedUnrecorded(platform, startedAt, ledgerBroken);
  }
  return { outcome: { platform, status: 'posted', ...sent, ...(warning ? { warning } : {}) }, ledgerBroken };
}
