import { apiPost } from './client.js';
import type { AppStoreProductType } from './http.js';
import type { AscSingleDocument } from './types.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    firstReviewProduct: (internalId: string, productType: string) =>
      [
        `상품 ${internalId} (${productType}) 은 API 로 심사 제출할 수 없는 상태야 — Apple 응답: "no pending version for submission".`,
        '',
        '**앱 첫 심사** 케이스다. 한 번도 승인된 적 없는 상품은 공개 API 로 심사에 못 넣는다.',
        '앱 버전을 심사 대기로 만들어도 이 벽은 그대로다 (2026-07-25 재확인).',
        '',
        '실제로 통하는 순서 (실앱 2.0.6 실측):',
        '  1. appstore_submit_for_review 로 앱 버전을 먼저 제출한다.',
        '     → 상품은 자동으로 안 딸려간다. 버전 1개짜리 묶음 A 가 생긴다. 이건 정상이다.',
        '  2. 그래야 ASC 웹에 상품의 "심사 추가" UI 가 나타난다. 웹에서 상품을 담으면',
        '     상품들만 든 **새 묶음 B** 가 READY_FOR_REVIEW(미제출)로 생성된다.',
        '  3. B 를 그냥 제출하면 409: "an appStoreVersions must be included in this review submission".',
        '     상품 묶음에는 앱 버전이 반드시 함께 있어야 한다.',
        '  4. appstore_cancel_review 로 묶음 A 를 취소해 버전을 풀어준다.',
        '  5. POST /reviewSubmissionItems 로 B 에 appStoreVersion 을 추가한다.',
        '     (상품 관계는 거부되지만 **버전 관계는 받는다**.)',
        '  6. B 를 submitted=true 로 PATCH → 버전+상품이 한 묶음으로 제출된다.',
        '',
        '이미 승인된 적 있는 상품이라면: 변경분(pending version)이 실제로 있는지 확인.',
      ].join('\n'),
  },
  {
    firstReviewProduct: (internalId: string, productType: string) =>
      [
        `Product ${internalId} (${productType}) cannot be submitted for review through the API — Apple response: "no pending version for submission".`,
        '',
        'This is the **app\'s first review** case. A product that has never been approved cannot be added to review through the public API.',
        'Putting the app version into review does not remove this wall (reconfirmed 2026-07-25).',
        '',
        'The order that actually works (measured on real app 2.0.6):',
        '  1. Submit the app version first with appstore_submit_for_review.',
        '     → Products are not attached automatically. A submission A with only the version is created. This is expected.',
        '  2. Only then does the product\'s "Add for Review" UI appear in the ASC web console. Adding products there',
        '     creates a **new submission B** containing only the products, in READY_FOR_REVIEW (not submitted).',
        '  3. Submitting B as is fails with 409: "an appStoreVersions must be included in this review submission".',
        '     A product submission must include the app version.',
        '  4. Cancel submission A with appstore_cancel_review to release the version.',
        '  5. Add the appStoreVersion to B with POST /reviewSubmissionItems.',
        '     (Product relationships are rejected, but **the version relationship is accepted**.)',
        '  6. PATCH B with submitted=true → the version and products are submitted as one submission.',
        '',
        'If the product has been approved before: check that a change (pending version) actually exists.',
      ].join('\n'),
  },
);

// ─── IAP/구독 상품 심사 제출 ───
//
// ⚠️ 2026-07-24 실측 (실앱 첫 출시): reviewSubmissionItems 는 appStoreVersion 계열
// 관계만 받는다. inAppPurchaseV2 / inAppPurchase / subscription 관계는 전부
// ENTITY_ERROR.RELATIONSHIP.UNKNOWN 으로 거부된다 — 즉 App Store Connect 웹의
// "버전과 함께 제출할 상품 담기" 는 공개 API 에 존재하지 않는다.
//
// 공개 API 가 제공하는 것은 상품 **단독** 제출뿐이다:
//   consumable / non_consumable → POST /v1/inAppPurchaseSubmissions (관계 inAppPurchaseV2)
//   subscription                → POST /v1/subscriptionSubmissions  (관계 subscription)
// 이 엔드포인트는 상품에 pending version 이 있어야 동작한다 — 한 번 승인된 뒤의 변경분
// 제출용. 앱 **첫 심사** 에 상품을 끼워 넣는 것은 ASC 웹 버전 페이지에서만 가능하며,
// 그 경우 Apple 이 409 "no pending version for submission" 을 반환한다 (실측 동일 문구).

function isNoPendingVersionError(error: unknown): boolean {
  const cause = (error as { cause?: { status?: number; parsedErrors?: Array<{ detail?: string }> } })?.cause;
  if (cause?.status !== 409) return false;
  return (cause.parsedErrors ?? []).some((e) =>
    (e.detail ?? '').toLowerCase().includes('no pending version'),
  );
}

export async function addProductToReviewSubmission(args: {
  internalId: string;
  productType: AppStoreProductType;
}): Promise<{
  internalId: string;
  productType: AppStoreProductType;
  endpoint: string;
  submissionId?: string;
}> {
  const { internalId, productType } = args;
  const isSubscription = productType === 'subscription';
  const path = isSubscription ? '/subscriptionSubmissions' : '/inAppPurchaseSubmissions';
  const body = isSubscription
    ? {
        data: {
          type: 'subscriptionSubmissions',
          relationships: { subscription: { data: { type: 'subscriptions', id: internalId } } },
        },
      }
    : {
        data: {
          type: 'inAppPurchaseSubmissions',
          relationships: { inAppPurchaseV2: { data: { type: 'inAppPurchases', id: internalId } } },
        },
      };

  try {
    const created = await apiPost<AscSingleDocument>(path, body);
    return { internalId, productType, endpoint: path, submissionId: created?.data?.id };
  } catch (error) {
    if (!isNoPendingVersionError(error)) throw error;
    const enriched = new Error(
      M().firstReviewProduct(internalId, productType),
    );
    (enriched as Error & { cause?: unknown }).cause = (error as Error & { cause?: unknown }).cause;
    throw enriched;
  }
}
