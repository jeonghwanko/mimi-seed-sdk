import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { z } from 'zod';
import { androidPackageName } from '../lib/package-name.js';
import { jsonResult } from '../lib/mcp-response.js';
import * as tools from '../onestore/tools.js';

const clientId = z
  .string()
  .optional()
  .describe(
    '저장된 자격증명 중 고를 앱의 client_id (PID 또는 2025-03-20 이전 앱의 패키지명). 생략하면 ~/.mimi-seed/onestore.json',
  );

const marketCode = z
  .enum(['MKT_ONE', 'MKT_GLB'])
  .optional()
  .describe('마켓 구분 코드. 생략하면 저장된 값(기본 MKT_ONE)');

const productId = z.string().describe('인앱 상품 ID');
const purchaseToken = z.string().describe('원스토어 구매 토큰');
const developerPayload = z
  .string()
  .optional()
  .describe('구매 요청 때 전달한 developerPayload. 값이 다르면 DeveloperPayloadNotMatch');

const continuationKey = z
  .string()
  .optional()
  .describe('이전 응답의 continuationKey. 있으면 다음 페이지를 요청한다');
const startTime = z.string().optional().describe('검색 시작 시각 (밀리초). 현재 기준 과거 1개월까지');
const endTime = z.string().optional().describe('검색 종료 시각 (밀리초). 현재 시각보다 클 수 없다');
const maxResults = z.number().int().optional().describe('최대 조회 건수 (기본 100, 1–100)');

const productTokenShape = { productId, purchaseToken, clientId, marketCode };

export function registerOnestoreTools(r: ToolRegistrar): void {
  r.tool(
    'onestore_verify_credentials',
    '원스토어 OAuth client_credentials 로 액세스 토큰을 발급해 자격증명을 확인한다. 시크릿은 반환하지 않는다. client_id·client_secret 은 ONEconsole 라이선스 관리에서 받는다.',
    { clientId, marketCode },
    async (args) =>
      jsonResult(
        await tools.verifyCredentials({
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_get_app_version',
    '이미 출시된 앱의 패키지 네임으로 PID, 버전명, 버전코드, 상품명을 조회한다. 인증이 필요 없는 공개 API. 패키지 네임을 생략하면 저장된 packageName 을 쓴다.',
    {
      packageName: androidPackageName.optional().describe('조회할 앱의 패키지 네임. 생략하면 저장된 packageName'),
      deviceModelCd: z.string().optional().describe('단말 모델명 (선택). 넣으면 osVer 도 필수'),
      osVer: z.string().optional().describe('단말 OS 버전 (deviceModelCd 와 함께)'),
      sdkVersion: z.string().optional().describe('단말 SDK 버전 (선택)'),
      clientId,
    },
    async (args) =>
      jsonResult(
        await tools.getAppVersion({
          packageName: args.packageName,
          deviceModelCd: args.deviceModelCd,
          osVer: args.osVer,
          sdkVersion: args.sdkVersion,
          clientId: args.clientId,
        }),
      ),
  );

  r.tool(
    'onestore_get_purchase',
    '관리형 인앱 상품의 구매 상세를 조회한다 (getPurchaseDetails). 월정액 토큰으로 호출하면 NoSuchData.',
    productTokenShape,
    async (args) =>
      jsonResult(
        await tools.getPurchase({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_get_recurring_purchase',
    '월정액(auto) 상품의 구매 상세를 조회한다 (getRecurringPurchaseDetails). 구독형 토큰으로 호출하면 NoSuchData.',
    productTokenShape,
    async (args) =>
      jsonResult(
        await tools.getRecurringPurchase({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_get_subscription',
    '구독형 상품의 구독 상세를 조회한다 (getSubscriptionDetail).',
    productTokenShape,
    async (args) =>
      jsonResult(
        await tools.getSubscription({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_list_voided_purchases',
    '구매 취소 내역을 조회한다 (getVoidedPurchases). startTime·endTime 은 밀리초. 현재 시각 기준 과거 1개월 제한.',
    { clientId, marketCode, continuationKey, startTime, endTime, maxResults },
    async (args) => jsonResult(await tools.listVoidedPurchases(args)),
  );

  r.tool(
    'onestore_list_unconfirmed_purchases',
    '구매확인(acknowledge 또는 consume)이 아직 안 된 구매 목록을 조회한다 (getUnconfirmedPurchases).',
    { clientId, marketCode, continuationKey, startTime, endTime, maxResults },
    async (args) => jsonResult(await tools.listUnconfirmedPurchases(args)),
  );

  r.tool(
    'onestore_acknowledge_purchase',
    '관리형 또는 월정액 구매를 구매확인 한다 (acknowledgePurchase). 3일 안에 확인하지 않으면 원스토어가 자동 취소한다. consume 된 건은 이미 확인으로 본다. confirm: true 필요.',
    { ...productTokenShape, developerPayload },
    async (args) =>
      jsonResult(
        await tools.acknowledgePurchase({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
          developerPayload: args.developerPayload,
        }),
      ),
  );

  r.tool(
    'onestore_consume_purchase',
    '관리형 인앱 상품을 소비 처리한다 (consumePurchase). 재구매를 열려면 소비가 필요하다. confirm: true 필요.',
    { ...productTokenShape, developerPayload },
    async (args) =>
      jsonResult(
        await tools.consumePurchase({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
          developerPayload: args.developerPayload,
        }),
      ),
  );

  r.tool(
    'onestore_cancel_recurring',
    '월정액 상품의 자동결제를 해지 요청한다 (cancelRecurringPurchase). 구독형 토큰이면 NoSuchData. confirm: true 필요.',
    productTokenShape,
    async (args) =>
      jsonResult(
        await tools.cancelRecurring({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_reactivate_recurring',
    '월정액 상품의 자동결제 해지 요청을 취소한다 (reactiveRecurringPurchase). 구독형 토큰이면 NoSuchData. confirm: true 필요.',
    productTokenShape,
    async (args) =>
      jsonResult(
        await tools.reactivateRecurring({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_cancel_subscription',
    '구독형 상품의 자동결제를 해지 요청한다 (cancelSubscription). confirm: true 필요.',
    productTokenShape,
    async (args) =>
      jsonResult(
        await tools.cancelSubscription({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_reactivate_subscription',
    '구독형 상품의 해지 요청을 취소한다 (reactivateSubscription). 이미 즉시 해지된 건은 되돌릴 수 없다. confirm: true 필요.',
    productTokenShape,
    async (args) =>
      jsonResult(
        await tools.reactivateSubscription({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );

  r.tool(
    'onestore_defer_subscription',
    '구독형 상품의 다음 결제일을 연기한다 (deferSubscription). deferPeriod 는 상용에서 일(1–365), 샌드박스에서 분. confirm: true 필요.',
    {
      ...productTokenShape,
      deferPeriod: z.number().int().describe('연기 기간. 상용: 일(1–365). 샌드박스: 분'),
    },
    async (args) =>
      jsonResult(
        await tools.deferSubscription({
          productId: args.productId,
          purchaseToken: args.purchaseToken,
          deferPeriod: args.deferPeriod,
          clientId: args.clientId,
          marketCode: args.marketCode,
        }),
      ),
  );
}
