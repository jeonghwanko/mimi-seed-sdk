---
name: playstore-publish
description: mimi-seed MCP로 Google Play 스토어 등록정보·이미지·릴리스 노트를 업로드하고 트랙 출시/승격을 처리한다. Use when publishing Android Play Store metadata, images, or releasing/promoting a track via the mimi-seed MCP.
---

# playstore-publish

mimi-seed MCP 서버(`@yoonion/mimi-seed-mcp`)의 Google Play 도구로 스토어 등록정보(제목/설명), 이미지(아이콘/스크린샷), 릴리스 노트를 업로드하고 트랙 출시·승격을 수행한다. 프로젝트 중립 스킬이며, 각 프로젝트의 `CLAUDE.md`/`AGENTS.md`에 있는 패키지명과 Android 스크린샷 매니페스트를 참조한다.

## 사전 조건

1. MCP에 `mimi-seed`가 등록되어 있어야 한다.
2. Google 인증이 있어야 한다. **서비스 계정은 선택이다** — 로그인 토큰이 `androidpublisher` 스코프를
   갖고 있어서 로컬 작업은 OAuth 만으로 된다 (`requirePlayStoreAuth` 가 SA → OAuth 로 폴백).
   SA 는 브라우저가 없는 환경(CI·서버)에서만 필요하다.

   미인증이면 사용자에게 **터미널에서** 아래를 실행하라고 안내한다 (대화형이라 네가 대신 실행할 수 없다):
   ```bash
   mimi-seed setup             # 안 된 계정만 순서대로 연결
   mimi-seed auth login        # Google OAuth 만
   mimi-seed auth playstore    # 서비스 계정 (CI/헤드리스용)
   ```
   SA 를 쓴다면 그 GCP 프로젝트에 **Android Publisher API 가 활성화**되어 있어야 한다 — 아니면 모든 호출이
   403 이고, 겉보기엔 권한 문제와 똑같지만 아니다. Play Console 권한 부여 후 **~5분 전파**도 필요하다.
   발급 절차: [`docs/credentials.md`](../../docs/credentials.md) 의 "Play service account" 섹션

## 도구 로딩

스키마가 지연 로딩되면 현재 단계에 필요한 도구만 찾는다.

| 요청 | 시작 도구 |
|---|---|
| 트랙·릴리스 조회 또는 노트 변경 | `playstore_list_tracks` |
| 리스팅 또는 이미지 조회 | `playstore_get_listing` 또는 `playstore_list_images` |
| 출시 준비도 확인 | `playstore_check_submission_risks` |
| 상품 조회 | `playstore_list_products` |
| 미답변 리뷰 | `playstore_list_reviews` |
| 크래시·ANR 비율 추이 | `playstore_get_statistics` |
| 어떤 크래시·ANR이 터졌나 (원인별 묶음 · 스택 트레이스 · 이상 징후) | `playstore_list_vitals_issues` · `playstore_list_vitals_reports` · `playstore_list_vitals_anomalies` |

쓰기 도구는 사용자가 요청한 작업에 필요할 때 로드한다.

## 출시 흐름

1. `playstore_list_tracks` — 현재 트랙별 버전/상태(production/beta/alpha/internal) 확인.
2. `playstore_check_submission_risks`에 확인한 트랙과 버전 코드를 전달한다. 블로커나 점검 미완료가 있으면 보고하고 출시를 멈춘다.
3. 사용자가 요청한 변경만 적용한다. 릴리스 노트는 대상 트랙, 버전 코드, 로캘, 문안을 보여주고 승인받은 뒤 `playstore_update_release_notes`로 반영한다. 다른 트랙도 요청받았다면 각 트랙의 적용 대상을 확인한다.
   - 리스팅은 `playstore_update_listing`, 개발자 연락처·기본 언어는 `playstore_update_details`를 사용한다. 둘 다
     공개 중인 스토어 화면에 변경을 커밋하므로(Play 검토 뒤 또는 바로 반영) 아래 4번과 같은 preview → 승인 → `confirm: true` 절차를 거친다.
   - 이미지는 아래 표의 규격을 확인한 뒤 `playstore_upload_image`를 사용한다.
4. 출시/승격은 **preview → 사용자 승인 → confirm** 순서:
   - 같은 트랙 출시: `playstore_submit_release`
   - 트랙 간 승격: `playstore_promote_release` (fromTrack→toTrack, versionCode)
   - 먼저 `confirm` 없이 호출하면 서버가 아무것도 바꾸지 않고 dry-run preview 를 돌려준다. 그 내용을 사용자에게
     보여 명시 승인을 받은 뒤 같은 인자 + `confirm: true` 로 재호출한다 (`status="draft"` 포함 모든 status).
   - `playstore_replace_images` / `playstore_delete_all_images` / `playstore_reply_review` /
     `playstore_update_listing` / `playstore_update_details` 도 같은 확인 절차를 거친다.

## 인앱 상품 · 구독

`playstore_list_products`(일회성+구독 통합) 또는 `playstore_list_inapp_products` / `playstore_list_subscriptions`로
현재 상태를 먼저 읽는다. 생성은 `playstore_create_onetime_product` / `playstore_create_subscription`, 가격·설정
변경은 `playstore_update_product`, 상품/구독 등록정보는 `playstore_update_product_listing` /
`playstore_update_subscription_listing`이다.

- 활성화는 `playstore_update_product_state`(DRAFT ↔ 활성)로 하며, **활성 상품은 사용자에게 즉시 노출**되므로
  명시 승인 후에만 바꾼다.
- 상품 ID는 출시 후 재사용·변경이 사실상 불가능하다. 만들기 전에 ID 규칙을 사용자에게 확인한다.

## 리뷰 · 통계

미답변 리뷰는 `playstore_list_reviews`의 미답변 필터와 페이지 크기를 지정해 조회한다.
결과가 비어 있어도 다음 페이지가 있을 수 있다. 더 읽어야 하면 페이지 토큰을 사용하되 이미 사용한 토큰이 다시 나오면 중단하고 확인한 범위를 보고한다. 중복 리뷰 ID는 건너뛴다.
초안은 리뷰 내용으로 직접 작성한다. 사용자가 SDK 생성을 지정하면 `generate_review_reply`를 사용한다.
수정 소식은 확인된 만큼만 쓴다. 리뷰의 `appVersionCode`(리뷰를 쓸 때의 빌드)를 함께 보여주고, 수정이 든 versionCode를 사용자에게 확인받는다.
생성기에 `packageName` · `fixedInVersionCode` · `reviewVersionCode`를 넘기면 도구가 프로덕션 트랙 배포 상태를 직접 확인해 허용 표현을 정한다. 직접 쓸 때는 `release_status`로 확인한다.
배포가 확인돼도 "그 버전에 수정이 포함됐다"까지만 쓰고, 이 사용자의 문제가 해결됐다고 단정하지 않는다. 리뷰어가 이미 수정 버전 이상을 쓰고 있으면 업데이트로 해결된다고 쓰지 않는다.
게시 요청이 들어오면 `playstore_reply_review`로 미리보기를 받고 명시 승인 후 게시한다.
기존 답변이 있는 리뷰에 게시하면 해당 답변이 교체된다.
크래시·ANR 비율 추이는 `playstore_get_statistics`로 읽는다. 무엇이 터졌는지는 `playstore_list_vitals_issues`(원인별 묶음)로 보고, 스택 트레이스는 그 이슈의 `name`을 `playstore_list_vitals_reports`에 넘겨 읽는다. 출시 뒤 회귀는 `playstore_list_vitals_anomalies`로 확인한다.

## 출시 후 긴급 복구

이미 배포된 앱이 치명적으로 망가졌을 때만 쓴다. `playstore_list_recovery_actions`로 현황을 보고,
`playstore_create_recovery_action`으로 DRAFT를 만든 뒤(대상: allUsers 또는 versionCodes/versionRange —
둘은 함께 못 쓴다), 사용자 승인을 받아 `playstore_deploy_recovery_action`으로 배포한다.

- 롤백이 아니다. **고친 빌드를 먼저 올려둬야** 원격 인앱 업데이트가 의미를 가진다.
- 대상은 생성 때 고른 기준 안에서만 넓힐 수 있다 — 범위를 처음에 신중히 잡는다.
- 취소해도 **이미 적용된 기기는 되돌아가지 않는다**. 배포 전에 대상 범위를 반드시 사용자와 확인한다.

## 안전 규칙

- `status=completed`(전체 출시/Google 검토 시작)는 비가역에 가깝다 — 명시 승인 없이는 `draft` 유지.
- **Draft 앱 제약**: 앱이 첫 게시 전이면 `internal` 트랙만 `completed` 가능, alpha/beta/production은 `draft`만 생성됨. 비공개/공개 테스트 출시는 콘텐츠 등급·데이터 안전·타깃 연령 완료가 선행되어야 한다. 이 중 **데이터 안전만 API 로 된다** — `playstore_upload_data_safety`(Console 에서 내보낸 CSV 원문, 기존 제출 전체 덮어씀). 콘텐츠 등급·타깃 연령은 Console 전용이다.
- 이미지 전체 삭제(`playstore_delete_all_images`)는 되돌릴 수 없으니 수량을 먼저 알린다.
- 파일은 절대경로. 이미지 바이트를 컨텍스트에 싣지 않는다.

## imageType 참고

| imageType | 규격 |
| --- | --- |
| `icon` | 512×512 PNG |
| `featureGraphic` | 1024×500 |
| `phoneScreenshots` | 320–3840px (각 변), 최소 2장 |
| `sevenInchScreenshots` / `tenInchScreenshots` | 태블릿 |

업로드 전 실제 PNG 해상도를 확인한다.

## 참고 (온톨로지)

- Play 도구 전체 목록: [`docs/domain/tool-catalog.md`](../../docs/domain/tool-catalog.md)
- 함정(draft-app 트랙 제약, Play↔Console 덮어쓰기, 403≠권한): [`docs/domain/pitfalls.md`](../../docs/domain/pitfalls.md)
