// App Store Connect — 심사 제출(버전·IAP/구독 상품)·제출 묶음 조회/해제·심사 철회.
// appstore/tools.ts 가 이 모듈을 그대로 re-export 한다 — 호출부는 tools.js 경로를 계속 쓴다.

import { apiPatch, apiPost } from './client.js';
import { getVersionAppAndPlatform } from './versions.js';
import type { AscSingleDocument } from './types.js';
import { attachReviewVersion, removeReviewSubmissionItem, type ReviewSubmissionAttributes } from './review-items.js';
import { findDraftReviewSubmission, findOpenReviewSubmission, findStaleVersionItems, findWaitingSubmission } from './review-discovery.js';
import { encodePathSegment } from '../lib/url-path.js';
import { catalog } from '#core/lang.js';

export { buildSubmitForReviewPreview } from './review-preview.js';
export { addProductToReviewSubmission } from './review-product-submission.js';
export {
  addVersionToReviewSubmission, listReviewSubmissions, removeReviewSubmissionItem, type ReviewSubmissionSummary,
} from './review-items.js';

const M = catalog(
  {
    createNoId: (json: string) => `reviewSubmission 생성 응답에 id가 없어: ${json}`,
    detachFailed: (id: string, versionId: string) =>
      `reviewSubmission ${id}의 버전 ${versionId} 항목을 해제하지 못해 제출을 중단했어.`,
  },
  {
    createNoId: (json: string) => `reviewSubmission creation response has no id: ${json}`,
    detachFailed: (id: string, versionId: string) =>
      `Submission stopped because the version ${versionId} item could not be removed from reviewSubmission ${id}.`,
  },
);

// ─── 심사 제출 (Submit for Review) ───
// 2024년 1월부터 옛 /appStoreVersionSubmissions가 deprecated 됐고,
// 새 모델은 /reviewSubmissions + /reviewSubmissionItems 2단계 + PATCH submitted=true.
// 참고: https://developer.apple.com/documentation/appstoreconnectapi/submit-an-app-for-review

async function createReviewSubmission(appId: string, platform: string): Promise<string> {
  const created = await apiPost<AscSingleDocument>('/reviewSubmissions', {
    data: {
      type: 'reviewSubmissions',
      attributes: { platform },
      relationships: {
        app: { data: { type: 'apps', id: appId } },
      },
    },
  });
  const submissionId = created?.data?.id;
  if (!submissionId) {
    throw new Error(M().createNoId(JSON.stringify(created)));
  }
  return submissionId;
}

function isItemAddRejected(error: unknown): boolean {
  const cause = (error as { cause?: { status?: number; parsedErrors?: Array<{ code?: string }> } })?.cause;
  if (cause?.status !== 409) return false;
  return (cause.parsedErrors ?? []).some((e) => (e.code ?? '').startsWith('STATE_ERROR'));
}

/**
 * 버전을 물고 있는 낡은 묶음(UNRESOLVED_ISSUES)에서 해당 버전 항목을 removed=true 로
 * 풀어준다. 항목이 풀리면 Apple 이 옛 묶음을 COMPLETE 로 정리하고, 종종 새
 * READY_FOR_REVIEW 초안을 자동 생성한다 (실측). 풀어준 항목 수를 반환.
 */
async function releaseVersionFromStaleSubmissions(
  appId: string,
  platform: string,
  versionId: string,
): Promise<number> {
  const ids = await findStaleVersionItems(appId, platform, versionId);
  for (const id of ids) await removeReviewSubmissionItem(id);
  return ids.size;
}

export async function submitVersionForReview(versionId: string) {
  const { appId, platform } = await getVersionAppAndPlatform(versionId);

  // 1. 열린 reviewSubmission이 있으면 재사용, 없으면 새로 생성
  const existing = await findOpenReviewSubmission(appId, platform, versionId);
  let submissionId = existing?.id;
  let reusedSubmission = Boolean(existing);
  // findOpenReviewSubmission 은 WAITING_FOR_REVIEW 도 잡아온다. 그 상태의 실제 진행도는
  // API 의 state 필드보다 앞서 있을 수 있어(실측: 이미 심사 큐를 탄 옛 제출), 항목 추가
  // 자체를 거부당하는 경우가 있다 — 아래 recoveredFromStaleSubmission 이 그 케이스다.
  let recoveredFromStaleSubmission = false;

  if (existing?.state === 'UNRESOLVED_ISSUES' && existing.versionAttached) {
    const released = await releaseVersionFromStaleSubmissions(appId, platform, versionId);
    if (!released) {
      throw new Error(M().detachFailed(existing.id, versionId));
    }
    recoveredFromStaleSubmission = true;
    reusedSubmission = false;
    submissionId = (await findDraftReviewSubmission(appId, platform)) ?? undefined;
  }

  if (!submissionId) {
    submissionId = await createReviewSubmission(appId, platform);
    reusedSubmission = false;
  }

  // 2. 버전을 reviewSubmissionItems로 attach (이미 붙어있으면 skip)
  const alreadyAttached = reusedSubmission && (existing?.versionAttached ?? false);
  if (!alreadyAttached) {
    try {
      await attachReviewVersion(submissionId, versionId);
    } catch (error) {
      if (!isItemAddRejected(error)) throw error;
      // 2026-07-24 실측 (실앱 2.0.4 재제출): 버전은 PREPARE_FOR_SUBMISSION 인데도
      // attach 가 "appStoreVersions ... is not in valid state" 로 거부되는 케이스의 진범은
      // 거절된 옛 묶음(UNRESOLVED_ISSUES)이 이 버전을 REJECTED 항목으로 물고 있는 것.
      // 항목을 removed=true 로 풀면 옛 묶음이 COMPLETE 로 정리되고 attach 가 뚫린다.
      const released = await releaseVersionFromStaleSubmissions(appId, platform, versionId);
      if (!released && !reusedSubmission) throw error;
      recoveredFromStaleSubmission = true;
      reusedSubmission = false;
      // 항목 해제 뒤 Apple 이 READY_FOR_REVIEW 초안을 자동 생성하기도 한다 (실측) —
      // 초안이 있는데 또 만들면 충돌하므로 재조회 후 없을 때만 생성한다.
      submissionId =
        (await findDraftReviewSubmission(appId, platform)) ??
        (await createReviewSubmission(appId, platform));
      await attachReviewVersion(submissionId, versionId);
    }
  }

  // 3. PATCH submitted=true → state: CREATED → WAITING_FOR_REVIEW
  const submitted = existing?.versionAttached && existing.state === 'WAITING_FOR_REVIEW'
    ? { data: { attributes: { state: existing.state } } }
    : await apiPatch<AscSingleDocument<ReviewSubmissionAttributes>>(`/reviewSubmissions/${encodePathSegment(submissionId)}`, {
      data: {
        type: 'reviewSubmissions',
        id: submissionId,
        attributes: { submitted: true },
      },
    });

  return {
    submissionId,
    appId,
    platform,
    versionId,
    reusedSubmission,
    itemAttached: !alreadyAttached,
    recoveredFromStaleSubmission,
    state: submitted?.data?.attributes?.state ?? 'WAITING_FOR_REVIEW',
  };
}

// ─── 심사 철회 (Cancel Review) ───
// WAITING_FOR_REVIEW 상태의 reviewSubmission에만 적용 가능.
// IN_REVIEW 진입 후에는 Apple API가 거부함 (409).
// PATCH attributes.canceled=true → state CANCELING → COMPLETE, version 은 편집 가능 상태로 복귀.

export async function cancelVersionReview(versionId: string): Promise<{
  submissionId: string;
  previousState: string;
  newState: string;
  versionId: string;
}> {
  const { appId, platform } = await getVersionAppAndPlatform(versionId);
  const submissionId = await findWaitingSubmission(appId, platform, versionId);
  const previousState = 'WAITING_FOR_REVIEW';

  // 취소 속성은 canceled 다. submitted:false 는 Apple 이 거부한다:
  //   409 ENTITY_ERROR.ATTRIBUTE.INVALID "submitted must be set to true if present"
  // 예전 구현이 submitted:false 를 보내서 이 도구는 사실상 항상 실패했고, 그 탓에
  // "큐 진입 후에는 웹에서만 취소 가능" 이라는 잘못된 통설이 굳어 있었다.
  // 실제로는 WAITING_FOR_REVIEW 에서도 canceled:true 가 통한다 (2026-07-25 실측):
  //   200 → state: CANCELING → (수십 초) → COMPLETE, 항목은 REMOVED, 버전은 편집 가능 복귀.
  const patched = await apiPatch<AscSingleDocument<ReviewSubmissionAttributes>>(`/reviewSubmissions/${encodePathSegment(submissionId)}`, {
    data: {
      type: 'reviewSubmissions',
      id: submissionId,
      attributes: { canceled: true },
    },
  });

  // CANCELING 은 비동기다 — 호출 직후엔 아직 COMPLETE 가 아니다.
  const newState: string = patched?.data?.attributes?.state ?? 'CANCELING';
  return { submissionId, previousState, newState, versionId };
}
