import { getPublishStatus } from './api.js';
import { ensureTikTokPublishConfig } from './auth.js';
import { findAuditByPublishId, releasePublishLock, saveAudit } from './posting-store.js';
import type { AuditState, TikTokPublishAudit } from './types.js';

// Only an explicit rejection can unlock a video. Unknown statuses leave the current state intact.
export function statusState(status: Record<string, unknown>): AuditState | null {
  const value = status?.status ?? status?.publish_status ?? status?.publishStatus;
  if (typeof value !== 'string') return null;
  const name = value.trim().toUpperCase();
  if (['COMPLETE', 'COMPLETED', 'SUCCESS', 'PUBLISHED', 'PUBLISH_COMPLETE', 'PUBLISH_SUCCESS'].includes(name)) {
    return 'published';
  }
  if (['FAIL', 'FAILED', 'REJECT', 'REJECTED', 'PUBLISH_FAILED', 'PUBLISH_FAIL', 'PUBLISH_REJECTED'].includes(name)) {
    return 'failed';
  }
  if (['PENDING', 'PUBLISH_PENDING', 'PROCESSING', 'PROCESSING_UPLOAD', 'PROCESSING_DOWNLOAD', 'PUBLISHING'].includes(name)) {
    return 'pending';
  }
  return null;
}

export function shouldReleasePublishLock(previous: AuditState, next: AuditState): boolean {
  return (previous === 'pending' || previous === 'unknown') && next === 'failed';
}

export async function checkPublishStatus(publishId: string) {
  const config = await ensureTikTokPublishConfig();
  const status = await getPublishStatus(config, publishId);
  const audit = findAuditByPublishId(config.openId, publishId);
  if (audit) {
    const updated = {
      ...audit,
      state: audit.state === 'published' ? audit.state : statusState(status) ?? audit.state,
      updatedAt: new Date().toISOString(),
      providerStatus: status,
    } satisfies TikTokPublishAudit;
    saveAudit(updated);
    if (shouldReleasePublishLock(audit.state, updated.state)) {
      releasePublishLock(audit.openId, audit.contentHash);
    }
    return { publishId, status, audit: updated };
  }
  return { publishId, status, audit: null };
}
