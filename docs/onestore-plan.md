# 원스토어(ONE store) 도메인 개발 계획

조사일: 2026-11-30 (Asia/Seoul). 공식 문서만 근거로 한다. 코드 변경은 이 계획이 정한 **공식 API가 있는 작업만** 구현한다.

## 결론 (실현 가능성)

**부분적으로 가능하다.** 원스토어는 Google Play Android Publisher API와 같은 “스토어 운영 API”(바이너리 업로드, 리스팅 수정, 사용자 리뷰 조회·답글, 인앱 상품 카탈로그 CRUD, 판매·정산 통계)를 **공개하지 않는다.** 그 작업은 [ONEconsole](https://dev.onestore.net) 웹 또는 ONEconsole 앱에서만 할 수 있다.

Mimi Seed에 붙일 수 있는 공식 표면은 다음 두 가지다.

1. **인앱결제 서버 API V7** — OAuth 2.0 `client_credentials`로 구매 조회·확인·소비, 월정액/구독 해지·재개·연기, 취소·미확인 구매 목록.
2. **패키지명 → PID/버전 조회 API** — 인증 없는 공개 GET. 이미 출시된 앱의 PID, 버전, 제목을 확인한다.

따라서 1차 도메인은 **IAP 운영 + 출시된 앱 식별**이다. Play 도메인과 같은 “출시 파이프라인”은 API가 생길 때까지 콘솔 작업으로 남긴다.

## 작업별 API 제공 여부

| 운영 작업 | API | 근거 |
|---|---|---|
| 인증 | **있음.** `POST /v7/oauth/token`, `grant_type=client_credentials`, `client_id` + `client_secret`. Bearer 토큰, 기본 3600초. 만료 또는 잔여 600초 미만이면 재발급. 검증/상용 토큰은 서로 통하지 않음. | [서버 API V7](https://onestore-dev.gitbook.io/dev/tools/billing/v21/serverapi) · [영문](https://onestore-dev.gitbook.io/dev/eng/tools/billing/v21/serverapi) |
| 앱/릴리스 업로드 (APK/AAB) · 검증 요청 · 배포 | **없음.** 바이너리 등록·서명키·단말 설정·검증 요청은 ONEconsole 메뉴. | [바이너리](https://onestore-dev.gitbook.io/dev/docs/apps/product/android/binary) · [검증 요청](https://onestore-dev.gitbook.io/dev/eng/docs/apps/request-for-review) |
| 스토어 리스팅(제목·설명·이미지 등) 수정 | **없음.** 상품관리 콘솔. | [상품등록과 관리](https://onestore-dev.gitbook.io/dev/docs/apps) · [신규 앱 등록](https://onestore-dev.gitbook.io/dev/docs/apps/register-app) |
| 사용자 리뷰 조회 · 공식 답글 | **없음.** “개발자는 ONEconsole Web과 Android App에서 사용자에게 답변을 작성할 수 있습니다.” | [사용자 리뷰 및 평점](https://onestore-dev.gitbook.io/dev/docs/apps/product/app-quality/reivews) · [ONEconsole 앱](https://onestore-dev.gitbook.io/dev/tools/devcenter_app) |
| 인앱 상품 카탈로그 등록/수정/목록 | **없음.** “앱 수익화 > 인앱 상품” 콘솔에서 In-App ID·제목·가격을 저장. 서버 API는 결제된 구매를 조회·상태 변경할 뿐 상품을 만들지 않는다. | [In-App 정보](https://onestore-dev.gitbook.io/dev/docs/apps/product/monetization/inapp) · [서버 API V7 개요](https://onestore-dev.gitbook.io/dev/tools/billing/v21/serverapi) |
| 구매 검증 · 구매확인 · 소비 | **있음.** 아래 V7 엔드포인트. | 같은 문서 |
| 월정액/구독 해지 · 해지 취소 · 구독 연기 | **있음.** 아래 V7 엔드포인트. **완료된 일회성 결제의 환불 API는 없다.** 환불은 개발자센터 고객관리/정산 쪽 콘솔 작업. | [서버 API V7](https://onestore-dev.gitbook.io/dev/tools/billing/v21/serverapi) · [정산 안내(위키)](https://github.com/ONE-store/inapp-sdk/wiki/Payout-Reference) |
| 판매 통계 · 정산/송금 | **없음.** Settlement > 판매현황·정산현황은 콘솔(엑셀 다운로드 포함). | [FAQ: 판매현황](https://onestore-dev.gitbook.io/dev/help/faq/apps) · [정산정보](https://onestore-dev.gitbook.io/dev/eng/docs/member/info/settlement-info) |
| 출시된 앱 PID/버전 조회 | **있음.** 인증 불필요. `GET https://oneapi.onestore.net/api/devcenter/getAppVersion/v1?pkgNm=` | [연동 레퍼런스](https://onestore-dev.gitbook.io/dev/tools/app-links/reference) · [도메인 변경 공지](https://dev.onestore.net/devpoc/support/news/noticeView.omp?noticeId=33444) |
| 결제/구독 알림 (PNS/SNS) | **푸시 수신만.** 원스토어가 개발사 서버 URL로 POST. 설정은 콘솔 In-App정보의 PNS 관리. MCP가 수신 서버가 되지 않으므로 1차에 넣지 않는다. | [PNS](https://onestore-dev.gitbook.io/dev/tools/billing/v21/pns) |

### 인앱결제 서버 API V7 — 구현 대상

호스트: 검증 `https://sbpp.onestore.net`, 상용 `https://iap-apis.onestore.net`. 대한민국 전용 기존 앱은 과거 도메인 `https://apis.onestore.co.kr`를 쓸 수 있다. 글로벌은 헤더 `x-market-code: MKT_GLB` (기본 `MKT_ONE`). 2025-03-20 이후 등록 앱의 경로 `{clientId}`는 패키지명이 아니라 PID와 같다.

| 공식 이름 | 방법 · 경로 | MCP 도구(안) | 분류 |
|---|---|---|---|
| AccessToken 발급 | `POST /v7/oauth/token` | `onestore_verify_credentials` (내부 토큰 발급) | 읽기 |
| getPurchaseDetails | `GET /v7/apps/{clientId}/purchases/inapp/products/{productId}/{purchaseToken}` | `onestore_get_purchase` | 읽기 |
| getRecurringPurchaseDetails | `GET .../purchases/auto/products/{productId}/{purchaseToken}` | `onestore_get_recurring_purchase` | 읽기 |
| getSubscriptionDetail | `GET .../purchases/subscription/products/{productId}/{purchaseToken}` | `onestore_get_subscription` | 읽기 |
| getVoidedPurchases | `GET .../voided-purchases` | `onestore_list_voided_purchases` | 읽기 |
| getUnconfirmedPurchases | `GET .../unconfirmed-purchases` | `onestore_list_unconfirmed_purchases` | 읽기 |
| acknowledgePurchase | `POST .../purchases/all/products/.../acknowledge` | `onestore_acknowledge_purchase` | 쓰기 · 파괴적(`confirm: true`) — 3일 내 미확인 시 자동 취소되므로 상태 변경이 크다 |
| consumePurchase | `POST .../purchases/inapp/products/.../consume` | `onestore_consume_purchase` | 쓰기 · 파괴적 |
| cancelRecurringPurchase | `POST .../purchases/auto/products/.../cancel` | `onestore_cancel_recurring` | 쓰기 · 파괴적 |
| reactiveRecurringPurchase (공식 철자) | `POST .../purchases/auto/products/.../reactivate` | `onestore_reactivate_recurring` | 쓰기 · 파괴적 |
| cancelSubscription | `POST .../purchases/subscription/products/.../cancel` | `onestore_cancel_subscription` | 쓰기 · 파괴적 |
| reactivateSubscription | `POST .../purchases/subscription/products/.../reactivate` | `onestore_reactivate_subscription` | 쓰기 · 파괴적 |
| deferSubscription | `POST .../purchases/subscription/products/.../defer` (`deferPeriod` 필수) | `onestore_defer_subscription` | 쓰기 · 파괴적 |

추가로 공개 조회: `onestore_get_app_version` (인증 없음).

파괴적 도구는 Play와 같이 레지스트라가 `confirm`을 주입한다. `confirm !== true`면 호출하지 않고 dry-run preview만 반환한다.

## 기존 Google Play 도메인과의 대응

Play는 `registers/playstore.ts` + `src/playstore/*` + `auth/playstore-auth.ts` + `auth/playstore-setup-cli.ts` + `~/.mimi-seed/play-service-accounts/` 패턴이다. 원스토어도 같은 층을 따른다. 다만 Play 출시/리스팅/리뷰 도구에 대응하는 API가 없으므로 IAP·식별 도구만 등록한다.

| 층 | Play | 원스토어 |
|---|---|---|
| 자격증명 저장 | `~/.mimi-seed/play-service-account.json` 및 `play-service-accounts/<packageName>.json` | `~/.mimi-seed/onestore.json` 및 `onestore-apps/<clientId>.json` (경로 탈출 방지) |
| writer (유일한 저장 주체) | `mimi-seed-playstore-auth` | `mimi-seed-onestore-auth` |
| CLI | `mimi-seed auth playstore` | `mimi-seed auth onestore` |
| 탐지 | `cli/src/credentials.ts` CredSpec | 같은 레지스트리에 `onestore` 추가 |
| 구현 | `src/playstore/*.ts` | `src/onestore/{client,tools,errors}.ts` |
| 등록 | `registers/playstore.ts` | `registers/onestore.ts` → `server.ts` |
| HTTP | `lib/http.ts`의 `fetchWithTimeout`만 사용 (raw `fetch` 금지) | 동일 |
| 분류 | `tool-manifest.json` | 도메인 `onestore`, toolset 그룹 `store`에 포함 |
| 문서 | `plugin:sync` | docs-spec · credentials · CHANGELOG · 이 계획 문서 |

자격증명 JSON 필드: `clientId`, `clientSecret`, `environment`(`commercial` \| `sandbox`), `marketCode`(`MKT_ONE` \| `MKT_GLB`), 선택 `packageName`, 선택 `legacyHost`(true면 `apis.onestore.co.kr`). 액세스 토큰은 디스크에 남기지 않고 메모리에만 캐시한다(만료 600초 전 재발급).

`.mimi-seed.json`의 `services.onestore`에 `clientId` / `packageName`을 선언하면 `mimi-seed doctor`가 누락을 안내한다.

## 작업량 추정

- 인증 + 클라이언트 + 14개 도구 + confirm 분류 + CLI/doctor/매니페스트: **중규모 (약 2–4일)**.
- Play 수준의 출시·리뷰·정산 자동화: **현재 공식 API 없음 — 구현하지 않음.** 콘솔 안내만 문서화.
- PNS 서명 검증 유틸, 수신 서버: 후속 과제.

## 사용자가 제공해야 하는 것

1. **client_id**와 **client_secret** — ONEconsole → 해당 앱 → **라이선스 관리**. 2025-03-20 이후 앱은 client_id가 PID와 같고, 그 이전 앱은 패키지명과 같을 수 있다.
2. **패키지 네임** (권장) — `onestore_get_app_version`과 문서 안내용.
3. **환경** — 상용(`iap-apis.onestore.net`) 또는 검증(`sbpp.onestore.net`). 토큰은 환경별로 따로다.
4. **마켓 코드** — 국내 `MKT_ONE`(기본) 또는 글로벌 `MKT_GLB`.
5. 대한민국 전용 기존 앱이 과거 도메인을 쓰면 그 여부(`legacyHost`).

앱은 이미 ONEconsole에 등록되어 있어야 한다. 라이선스 값은 개발자센터에서만 발급된다. 이 값을 채팅에 붙여 넣지 말고 `mimi-seed auth onestore`로 로컬 `~/.mimi-seed`에만 저장한다.

실기기/상용 API를 이 작업에서 실제 시크릿으로 호출하지 않는다. 테스트는 전부 mock한다.
