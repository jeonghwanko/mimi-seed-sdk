/** onestore 도구 · 파라미터 설명의 영어 — 키는 한국어 원문 (lib/tool-text.ts). 원문을 고치면 키도 고친다. */
export default {
  '원스토어 OAuth client_credentials 로 액세스 토큰을 발급해 자격증명을 확인한다. 시크릿은 반환하지 않는다. client_id·client_secret 은 ONEconsole 라이선스 관리에서 받는다.':
    'Issue an access token with ONE store OAuth client_credentials to verify the saved credentials. The secret is never returned. Get client_id and client_secret from ONEconsole License Management.',
  '저장된 자격증명 중 고를 앱의 client_id (PID 또는 2025-03-20 이전 앱의 패키지명). 생략하면 ~/.mimi-seed/onestore.json':
    'client_id of the app to use (PID, or the package name for apps registered before 2025-03-20). Defaults to ~/.mimi-seed/onestore.json',
  '마켓 구분 코드. 생략하면 저장된 값(기본 MKT_ONE)':
    'Market code. Defaults to the saved value (MKT_ONE)',
  '이미 출시된 앱의 패키지 네임으로 PID, 버전명, 버전코드, 상품명을 조회한다. 인증이 필요 없는 공개 API. 패키지 네임을 생략하면 저장된 packageName 을 쓴다.':
    'Look up the PID, version name, version code, and title of an already-published app by package name. This public API needs no authentication. If packageName is omitted, the saved packageName is used.',
  '조회할 앱의 패키지 네임. 생략하면 저장된 packageName':
    'Package name to look up. Defaults to the saved packageName',
  '단말 모델명 (선택). 넣으면 osVer 도 필수':
    'Device model code (optional). If set, osVer is required',
  '단말 OS 버전 (deviceModelCd 와 함께)':
    'Device OS version (together with deviceModelCd)',
  '단말 SDK 버전 (선택)':
    'Device SDK version (optional)',
  '관리형 인앱 상품의 구매 상세를 조회한다 (getPurchaseDetails). 월정액 토큰으로 호출하면 NoSuchData.':
    'Get details of a managed in-app purchase (getPurchaseDetails). A recurring-product purchaseToken returns NoSuchData.',
  '인앱 상품 ID':
    'In-app product ID',
  '원스토어 구매 토큰':
    'ONE store purchase token',
  '월정액(auto) 상품의 구매 상세를 조회한다 (getRecurringPurchaseDetails). 구독형 토큰으로 호출하면 NoSuchData.':
    'Get details of a recurring (auto) purchase (getRecurringPurchaseDetails). A subscription purchaseToken returns NoSuchData.',
  '구독형 상품의 구독 상세를 조회한다 (getSubscriptionDetail).':
    'Get subscription details (getSubscriptionDetail).',
  '구매 취소 내역을 조회한다 (getVoidedPurchases). startTime·endTime 은 밀리초. 현재 시각 기준 과거 1개월 제한.':
    'List voided purchases (getVoidedPurchases). startTime and endTime are milliseconds, limited to the past month from now.',
  '이전 응답의 continuationKey. 있으면 다음 페이지를 요청한다':
    'continuationKey from the previous response. Pass it to request the next page',
  '검색 시작 시각 (밀리초). 현재 기준 과거 1개월까지':
    'Search start time in milliseconds, at most one month ago',
  '검색 종료 시각 (밀리초). 현재 시각보다 클 수 없다':
    'Search end time in milliseconds. Must not be in the future',
  '최대 조회 건수 (기본 100, 1–100)':
    'Maximum number of results (default 100, range 1–100)',
  '구매확인(acknowledge 또는 consume)이 아직 안 된 구매 목록을 조회한다 (getUnconfirmedPurchases).':
    'List purchases that have not yet been acknowledged or consumed (getUnconfirmedPurchases).',
  '관리형 또는 월정액 구매를 구매확인 한다 (acknowledgePurchase). 3일 안에 확인하지 않으면 원스토어가 자동 취소한다. consume 된 건은 이미 확인으로 본다. confirm: true 필요.':
    'Acknowledge a managed or recurring purchase (acknowledgePurchase). ONE store automatically cancels purchases that are not acknowledged within 3 days. A consumed purchase is already treated as acknowledged. Requires confirm: true.',
  '구매 요청 때 전달한 developerPayload. 값이 다르면 DeveloperPayloadNotMatch':
    'developerPayload sent with the purchase request. A mismatch returns DeveloperPayloadNotMatch',
  '관리형 인앱 상품을 소비 처리한다 (consumePurchase). 재구매를 열려면 소비가 필요하다. confirm: true 필요.':
    'Consume a managed in-app product (consumePurchase). Consumption is required before the product can be purchased again. Requires confirm: true.',
  '월정액 상품의 자동결제를 해지 요청한다 (cancelRecurringPurchase). 구독형 토큰이면 NoSuchData. confirm: true 필요.':
    'Request cancellation of a recurring (auto) product (cancelRecurringPurchase). A subscription token returns NoSuchData. Requires confirm: true.',
  '월정액 상품의 자동결제 해지 요청을 취소한다 (reactiveRecurringPurchase). 구독형 토큰이면 NoSuchData. confirm: true 필요.':
    'Revoke the cancellation request for a recurring (auto) product (reactiveRecurringPurchase). A subscription token returns NoSuchData. Requires confirm: true.',
  '구독형 상품의 자동결제를 해지 요청한다 (cancelSubscription). confirm: true 필요.':
    'Request cancellation of a subscription (cancelSubscription). Requires confirm: true.',
  '구독형 상품의 해지 요청을 취소한다 (reactivateSubscription). 이미 즉시 해지된 건은 되돌릴 수 없다. confirm: true 필요.':
    'Revoke the cancellation request for a subscription (reactivateSubscription). An already immediately-revoked subscription cannot be restored. Requires confirm: true.',
  '구독형 상품의 다음 결제일을 연기한다 (deferSubscription). deferPeriod 는 상용에서 일(1–365), 샌드박스에서 분. confirm: true 필요.':
    'Defer the next subscription billing date (deferSubscription). deferPeriod is days (1–365) in the commercial environment and minutes in sandbox. Requires confirm: true.',
  '연기 기간. 상용: 일(1–365). 샌드박스: 분':
    'Deferral period. Commercial: days (1–365). Sandbox: minutes',
} satisfies Record<string, string>;

