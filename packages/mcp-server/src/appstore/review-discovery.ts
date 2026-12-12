import { pageIsIncomplete } from './read-response.js';
import { apiGet } from './client.js';
import { getReviewSubmissionItems, type ReviewSubmissionList } from './review-items.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    listPaged: 'reviewSubmission 목록이 여러 페이지야. 기존 버전 묶음을 모두 확인할 수 없어 작업을 중단했어.',
    listNoData: 'reviewSubmission 목록 응답에 data 배열이 없어. 작업을 중단했어.',
    cannotResubmit: (id: string, state: string, versionId: string) =>
      `reviewSubmission ${id} 상태 ${state}에서 버전 ${versionId}을(를) 재제출할 수 없어. 먼저 묶음 상태를 확인해줘.`,
    unrelatedItems: (versionId: string) =>
      `버전 ${versionId}과(와) 무관한 reviewSubmission 항목이 있어 자동 제출을 중단했어. 기존 묶음을 확인해줘.`,
    draftsPaged: '심사 초안 목록이 여러 페이지야. 안전한 빈 초안을 확인할 수 없어 제출을 중단했어.',
    draftsNoData: '심사 초안 목록 응답에 data 배열이 없어. 제출을 중단했어.',
    noTarget: (versionId: string) => `버전 ${versionId}에 연결된 WAITING_FOR_REVIEW 묶음을 하나로 확정할 수 없어. 철회 전에 appstore_list_review_submissions로 확인해줘.`,
  },
  {
    listPaged: 'The reviewSubmission list spans multiple pages. Operation stopped because not every existing version submission could be checked.',
    listNoData: 'The reviewSubmission list response has no data array. Operation stopped.',
    cannotResubmit: (id: string, state: string, versionId: string) =>
      `Cannot resubmit version ${versionId} from reviewSubmission ${id} in state ${state}. Check the submission state first.`,
    unrelatedItems: (versionId: string) =>
      `Automatic submission stopped because a reviewSubmission has items unrelated to version ${versionId}. Check the existing submission.`,
    draftsPaged: 'The review draft list spans multiple pages. Submission stopped because a safe empty draft could not be confirmed.',
    draftsNoData: 'The review draft list response has no data array. Submission stopped.',
    noTarget: (versionId: string) => `Could not identify a single WAITING_FOR_REVIEW submission for version ${versionId}. Check appstore_list_review_submissions before canceling.`,
  },
);

/** 변경 대상을 고를 때는 응답 누락이나 일부 페이지만 보고 빈 목록으로 판단하지 않는다. */
async function readCandidates(appId: string, platform: string, states: string) {
  const data = await apiGet<ReviewSubmissionList>('/reviewSubmissions', {
    'filter[app]': appId,
    'filter[platform]': platform,
    'filter[state]': states,
    limit: '50',
  });
  const drafts = states === 'READY_FOR_REVIEW';
  if (!Array.isArray(data?.data)) throw new Error(drafts ? M().draftsNoData : M().listNoData);
  if (pageIsIncomplete(data, data.data.length)) throw new Error(drafts ? M().draftsPaged : M().listPaged);
  return data.data;
}

type ReviewItem = Awaited<ReturnType<typeof getReviewSubmissionItems>>['items'][number];

function attachedVersion(item: ReviewItem) {
  if (item.attributes?.state === 'REMOVED') return undefined;
  return item.relationships?.appStoreVersion?.data?.id;
}

type ReviewCandidate = { id: string; versionAttached: boolean; state?: string };

export async function findOpenReviewSubmission(
  appId: string, platform: string, versionId: string,
): Promise<ReviewCandidate | null> {
  // ASC API는 filter[state]=CREATED를 더 이상 허용하지 않음 (READY_FOR_REVIEW, WAITING_FOR_REVIEW 등만 허용).
  // CREATED 상태 submission은 별도로 조회 불가 → 이미 진행 중인 submission만 재사용.
  // 없으면 submitVersionForReview가 새로 생성.
  const submissions = await readCandidates(appId, platform, 'READY_FOR_REVIEW,WAITING_FOR_REVIEW,COMPLETING,UNRESOLVED_ISSUES');
  let reusable: ReviewCandidate | null = null;
  let staleSubmission: ReviewCandidate | null = null;
  let hasUnrelatedItems = false;
  for (const sub of submissions) {
    const { items } = await getReviewSubmissionItems(sub.id);
    const linked = sub.relationships?.appStoreVersionForReview?.data?.id;
    const versionAttached = linked ? linked === versionId : items.some((item) => attachedVersion(item) === versionId);
    if (versionAttached) {
      if (sub.attributes?.state === 'UNRESOLVED_ISSUES') {
        staleSubmission = { id: sub.id, versionAttached: true, state: 'UNRESOLVED_ISSUES' };
        continue;
      }
      if (sub.attributes?.state === 'COMPLETING') {
        throw new Error(M().cannotResubmit(sub.id, sub.attributes.state, versionId));
      }
      return { id: sub.id, versionAttached: true, state: sub.attributes?.state };
    }
    if (items.length > 0 || linked) {
      hasUnrelatedItems = true;
      continue;
    }
    if (sub.attributes?.state && sub.attributes.state !== 'READY_FOR_REVIEW') continue;
    if (!reusable || (sub.attributes?.state === 'READY_FOR_REVIEW' && reusable.state !== 'READY_FOR_REVIEW')) {
      reusable = { id: sub.id, versionAttached: false, state: sub.attributes?.state };
    }
  }
  if (staleSubmission) return staleSubmission;
  if (!reusable && hasUnrelatedItems) {
    throw new Error(M().unrelatedItems(versionId));
  }
  return reusable;
}

/**
 * **아직 제출 안 된** 묶음만 찾는다.
 *
 * findOpenReviewSubmission 을 그대로 쓰면 안 된다 — 그건 WAITING_FOR_REVIEW 까지
 * 잡아오는데, 그건 이미 Apple 큐에 들어간 묶음이다. 콘솔의 "제출 초안" 은
 * READY_FOR_REVIEW 로 보인다. 그게 재사용 대상이다.
 */
export async function findDraftReviewSubmission(appId: string, platform: string): Promise<string | null> {
  const drafts = await readCandidates(appId, platform, 'READY_FOR_REVIEW');
  for (const draft of drafts) {
    if (draft.attributes?.state && draft.attributes.state !== 'READY_FOR_REVIEW') continue;
    const { items } = await getReviewSubmissionItems(draft.id);
    if (items.length === 0 && !draft.relationships?.appStoreVersionForReview?.data?.id) return draft.id;
  }
  return null;
}

/** 모든 묶음을 읽은 뒤에만 해제 대상으로 넘긴다. 중간에 읽기가 실패하면 변경하지 않는다. */
export async function findStaleVersionItems(appId: string, platform: string, versionId: string) {
  const stale = await readCandidates(appId, platform, 'UNRESOLVED_ISSUES');
  const ids = new Set<string>();
  for (const sub of stale) {
    if (sub.attributes?.state && sub.attributes.state !== 'UNRESOLVED_ISSUES') continue;
    const linked = sub.relationships?.appStoreVersionForReview?.data?.id;
    if (linked && linked !== versionId) continue;
    const { items } = await getReviewSubmissionItems(sub.id);
    for (const item of items) {
      if (attachedVersion(item) === versionId) ids.add(item.id);
    }
  }
  return ids;
}

/** 같은 앱과 플랫폼의 다른 버전이나 상품 전용 묶음을 철회하지 않는다. */
export async function findWaitingSubmission(appId: string, platform: string, versionId: string) {
  const queue = await readCandidates(appId, platform, 'WAITING_FOR_REVIEW');
  let target: string | undefined;
  for (const sub of queue) {
    if (sub.attributes?.state !== 'WAITING_FOR_REVIEW') continue;
    const linked = sub.relationships?.appStoreVersionForReview?.data?.id;
    if (linked) {
      if (linked !== versionId) continue;
    } else {
      const { items } = await getReviewSubmissionItems(sub.id);
      if (!items.some((item) => attachedVersion(item) === versionId)) continue;
    }
    if (target) throw new Error(M().noTarget(versionId));
    target = sub.id;
  }
  if (!target) throw new Error(M().noTarget(versionId));
  return target;
}
