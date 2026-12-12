import { pageIsIncomplete } from './read-response.js';
import { apiGet, apiPatch, apiPost } from './client.js';
import type { AscListDocument, AscRef, AscSingleDocument, AscToOne } from './types.js';
import { encodePathSegment } from '../lib/url-path.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    itemsNoData: (id: string) => `reviewSubmission ${id} 항목 조회 응답에 data 배열이 없어. 작업을 중단했어.`,
    itemsPaged: (id: string) => `reviewSubmission ${id} 항목이 여러 페이지야. 전체 항목을 확인할 수 없어 작업을 중단했어.`,
    notRemoved: (id: string) => `심사 항목 ${id}이(가) 해제되지 않았어. 묶음 상태를 확인해줘.`,
  },
  {
    itemsNoData: (id: string) => `The reviewSubmission ${id} items response has no data array. Operation stopped.`,
    itemsPaged: (id: string) => `The reviewSubmission ${id} items span multiple pages. Operation stopped because not every item could be checked.`,
    notRemoved: (id: string) => `Review item ${id} was not removed. Check the submission state.`,
  },
);

export type ReviewSubmissionAttributes = { state?: string; submittedDate?: string | null };
export type ReviewSubmissionList = AscListDocument<ReviewSubmissionAttributes, { appStoreVersionForReview?: AscToOne }>;
type ReviewSubmissionItems = AscListDocument<
  { state?: string },
  Record<string, AscToOne | undefined>,
  AscRef & { attributes?: {
    versionString?: string;
    appVersionState?: string;
    productId?: string;
    name?: string;
    referenceName?: string;
    state?: string;
  } }
>;

export async function getReviewSubmissionItems(submissionId: string) {
  const data = await apiGet<ReviewSubmissionItems>(`/reviewSubmissions/${encodePathSegment(submissionId)}/items`, {
    include: 'appStoreVersion,inAppPurchaseVersion,subscriptionVersion,subscriptionGroupVersion',
    limit: '50',
  });
  if (!Array.isArray(data?.data)) {
    throw new Error(M().itemsNoData(submissionId));
  }
  if (pageIsIncomplete(data, data.data.length)) {
    throw new Error(M().itemsPaged(submissionId));
  }
  return { items: data.data, included: data.included ?? [] };
}

// ─── 심사 제출 묶음 조회 / 항목 해제 ───
//
// 2026-07-24 실측: 재제출이 "appStoreVersions ... is not in valid state" 로 막힐 때,
// 버전 자체는 PREPARE_FOR_SUBMISSION 으로 멀쩡해 보여서 오진하기 쉽다. 진범은
// 거절된 옛 묶음(UNRESOLVED_ISSUES)이 그 버전을 REJECTED 항목으로 물고 있는 것 —
// 이 상태는 묶음 내부(items)를 봐야만 보인다. 그래서 조회/해제를 도구로 노출한다.

export interface ReviewSubmissionSummary {
  id: string;
  state?: string;
  submittedDate: string | null;
  items: Array<{
    id: string;
    state?: string;
    targetType?: string;
    targetId?: string;
    versionString?: string;
    appVersionState?: string;
    /** IAP/구독/구독그룹 항목의 식별자 — productId 또는 referenceName. */
    label?: string;
    /** 대상 리소스 자체의 상태 (상품이면 READY_TO_SUBMIT / WAITING_FOR_REVIEW 등). */
    targetState?: string;
  }>;
}

export async function listReviewSubmissions(args: {
  appId: string;
  platform?: string;
  limit?: number;
}): Promise<{ appId: string; platform: string; submissions: ReviewSubmissionSummary[] }> {
  const platform = args.platform ?? 'IOS';
  const limit = Math.min(Math.max(args.limit ?? 5, 1), 20);
  const data = await apiGet<ReviewSubmissionList>('/reviewSubmissions', {
    'filter[app]': args.appId,
    'filter[platform]': platform,
    'limit': String(limit),
  });
  const submissions = data?.data ?? [];

  const result: ReviewSubmissionSummary[] = [];
  for (const sub of submissions) {
    // 버전만 include 하면 IAP·구독·구독그룹 항목이 전부 "?" 로 남아, 정작 중요한
    // "이 묶음에 상품이 들어갔나"를 이 도구로 판별할 수 없었다 (2026-07-25 실측).
    const itemsData = await getReviewSubmissionItems(sub.id);
    const included = new Map(itemsData.included.map((inc) => [`${inc.type}:${inc.id}`, inc]));
    const items = itemsData.items.map((item) => {
      const target = Object.entries(item.relationships ?? {}).find(
        ([key, rel]) => key !== 'reviewSubmission' && rel?.data?.id,
      )?.[1]?.data;
      const inc = target?.type && target.id ? included.get(`${target.type}:${target.id}`) : undefined;
      const a = inc?.attributes;
      return {
        id: item.id,
        state: item.attributes?.state,
        targetType: target?.type,
        targetId: target?.id,
        versionString: a?.versionString,
        appVersionState: a?.appVersionState,
        label: a?.productId ?? a?.referenceName ?? a?.name,
        targetState: a?.state,
      };
    });
    result.push({
      id: sub.id,
      state: sub.attributes?.state,
      submittedDate: sub.attributes?.submittedDate ?? null,
      items,
    });
  }
  return { appId: args.appId, platform, submissions: result };
}

/** 묶음에서 항목 제거 (removed=true PATCH). ASC 웹 "재제출" 이 내부적으로 하는 그 동작. */
export async function removeReviewSubmissionItem(itemId: string): Promise<{
  itemId: string;
  state?: string;
  removed: boolean;
}> {
  const patched = await apiPatch<AscSingleDocument<{ state?: string; removed?: boolean }>>(`/reviewSubmissionItems/${encodePathSegment(itemId)}`, {
    data: { type: 'reviewSubmissionItems', id: itemId, attributes: { removed: true } },
  });
  if (patched?.data?.attributes?.removed === false) throw new Error(M().notRemoved(itemId));
  return {
    itemId,
    state: patched?.data?.attributes?.state,
    removed: patched?.data?.attributes?.removed ?? true,
  };
}

/** 자동 제출과 수동 항목 추가에서 같은 관계로 버전을 연결한다. */
export async function attachReviewVersion(submissionId: string, versionId: string) {
  const created = await apiPost<AscSingleDocument>('/reviewSubmissionItems', {
    data: {
      type: 'reviewSubmissionItems',
      relationships: {
        reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
        appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
      },
    },
  });
  return created?.data?.id;
}

/**
 * 이미 존재하는 묶음에 앱 버전을 항목으로 끼워 넣는다.
 *
 * 앱 첫 심사에서 반드시 필요하다. 웹에서 상품을 담으면 **상품만 든 묶음**이 새로 생기는데,
 * 그대로 제출하면 Apple 이 막는다:
 *   409 ENTITY_ERROR.RELATIONSHIP.REQUIRED
 *   "must have an approved appStoreVersions ... or an appStoreVersions must be included
 *    in this review submission"
 * 즉 상품 묶음에는 앱 버전이 함께 있어야 한다. reviewSubmissionItems 는 상품 관계는
 * 거부하지만 **appStoreVersion 관계는 받는다** — 그래서 버전만 이쪽으로 옮기면 된다.
 *
 * 버전이 다른 묶음에 이미 물려 있으면 그 묶음을 먼저 정리해야 한다:
 *   - 미제출(READY_FOR_REVIEW) 묶음이면 appstore_remove_review_submission_item
 *   - 제출된(WAITING_FOR_REVIEW) 묶음이면 항목 제거가 막히므로 appstore_cancel_review 로 묶음째 취소
 */
export async function addVersionToReviewSubmission(args: {
  submissionId: string;
  versionId: string;
}): Promise<{ itemId?: string; submissionId: string; versionId: string; itemCount: number }> {
  const { submissionId, versionId } = args;
  const itemId = await attachReviewVersion(submissionId, versionId);

  // 제출 전에 몇 개가 들어있는지 보여준다 — 첫 심사에서 "상품이 빠졌는지"를 눈으로 확인해야 한다.
  const items = await apiGet<ReviewSubmissionItems>(`/reviewSubmissions/${encodePathSegment(submissionId)}/items`, { limit: '50' }).catch(
    () => null,
  );
  return {
    itemId,
    submissionId,
    versionId,
    itemCount: (items?.data ?? []).length,
  };
}
