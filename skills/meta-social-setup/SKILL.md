---
name: meta-social-setup
description: Facebook 페이지·Instagram·Threads 게시 연결을 처음부터 끝까지 맞춘다 — 내 Meta 앱의 use case·권한을 Meta DevTools MCP로 확인·추가하고, mimi-seed auth 로 토큰을 받고, social_status 로 검증한다. Use when setting up or repairing Facebook / Instagram / Threads posting for mimi-seed, when a Meta token expired or social_status shows a Meta connection problem, or when the user asks to connect Meta accounts.
---

# meta-social-setup

Facebook 페이지 · Instagram · Threads 게시는 mimi-seed **소셜 서버**(`mcp__mimi-seed-social__*`)가
Graph API를 직접 불러서 한다. Meta에는 게시용 공식 MCP나 CLI가 없다. Meta의 공식 MCP는 Ads, DevTools(앱 관리),
WhatsApp, Wearables뿐이고, CLI는 Ads CLI 하나다. 그래서 일을 이렇게 나눈다.

| 할 일 | 누가 |
|---|---|
| Meta 앱 만들기, use case 추가, 권한 상태·App Review 확인 | **Meta DevTools MCP** (`mcp__meta-devtools__*`, 선택) |
| redirect URI 등록, 앱 secret 확인, 테스터 초대·수락 | **사용자**가 앱 대시보드에서 (DevTools로 못 함) |
| 로그인 → 토큰 받기 → 검증 → 저장 | **`mimi-seed auth facebook / instagram / threads`** (사용자가 터미널에서) |
| 연결 상태, 만료, 갱신 | `social_status`, `instagram_refresh_token`, `threads_refresh_token` |

## 1. 지금 상태 보기

`social_status`를 먼저 부른다. 결과에 따라 갈 곳이 다르다.

- `✅ … 만료일 없음` / `✅ … N일 남음`: 할 일 없음.
- `⚠️ … N일 후 만료 → instagram_refresh_token`(또는 `threads_refresh_token`): 그 도구를 부른다. 다시 연결할 필요는 없다.
  Meta는 발급 후 24시간이 지난 토큰만 갱신한다. "아직 갱신할 수 없습니다"가 오면 기다리면 된다.
- `❌ … 미설정`, `❌ … 만료`, `❌ … 무효(debug_token)`: 아래 2–4단계를 거쳐 다시 연결한다.

## 2. Meta 앱 확인 (DevTools MCP가 있을 때)

DevTools MCP(`https://mcp.facebook.com/devtools`)가 등록돼 있지 않으면 등록을 **권하기만** 한다.
없어도 4단계 마법사가 대시보드에서 할 일을 단계별로 보여 주므로 끝까지 갈 수 있다.

1. `devtools_app_list`로 사용자의 앱을 보여 주고, 게시에 쓸 앱을 고르게 한다.
   - 앱이 없으면 `devtools_app_create`를 쓴다. 첫 호출은 미리보기와 `confirm_token`만 돌려준다.
     사용자가 승인한 뒤에만 같은 인자에 `confirm_token`을 붙여 다시 부른다.
     이름에 Meta 상표(Facebook, Instagram, Insta, Gram 등)는 쓸 수 없다.
2. `devtools_app_use_cases`의 `list_configured`로 붙어 있는 use case를 본다. 필요한 것은 이렇다.
   - Threads → `THREADS_API`
   - Instagram → Instagram 로그인 API use case
   - Facebook 페이지 → 페이지 관리 use case
   빠진 것은 `list_available`에서 정확한 `use_case_key`를 찾아 `devtools_app_use_cases_manage add_use_case`로 붙인다.
   이것도 confirm 2단계를 거친다. 키는 추측하지 말고 `list_available`에서 읽는다.
3. 게시 권한 상태를 `devtools_app_review`의 `privileges`로 하나씩 확인한다. `permission`에 넣을 값은 이렇다.
   - Threads: `threads_content_publish`
   - Instagram: `instagram_business_content_publish`
   - Facebook: `pages_manage_posts`
   사용자 **본인** 계정(앱 역할이나 테스터가 있는 계정)에 올리는 것은 `standard_access`면 충분하다. App Review가 필요 없다.
   `prerequisite`나 `supporting_use_cases`가 나오면 그 안내를 따른다.

DevTools는 Instagram 로그인·Threads의 **redirect URI를 읽지 못한다**(`advanced_settings.oauth_redirect_uris`가 비어 있다).
redirect가 맞는지는 대시보드에서 사용자가 직접 확인해야 한다.

## 3. 대시보드에서 사용자가 할 일

DevTools로 할 수 없는 일이다. 해당 플랫폼 것만 체크리스트로 안내한다.

- **redirect URI 등록**: 마법사가 보여 주는 주소(기본 `https://localhost:8765/callback`)를 **한 글자도 다르지 않게** 넣는다.
  대시보드가 끝에 `/`를 붙여 저장하면 마법사에도 그 모양 그대로 넣는다.
  - Facebook: Facebook 로그인 설정 → 유효한 OAuth 리디렉션 URI
  - Instagram: Instagram 로그인을 통한 API 설정 → 비즈니스 로그인 설정
  - Threads: 사용 사례 설정 → 리디렉션 콜백 URL. 제거·삭제 콜백 URL도 채워야 저장된다.
- **앱 ID와 secret**: Facebook은 Meta 앱 자체의 값이다. Instagram과 Threads는 각 use case 화면에 있는 **별도의** 앱 ID와 secret이다.
- **개발 모드라면**: 앱 역할에 본인 계정을 추가한다. Instagram·Threads 테스터는 초대를 **수락**해야 한다.
- **Instagram**: 계정이 비즈니스나 크리에이터 계정이어야 한다.

secret은 대화에 붙여 넣게 하지 않는다. 마법사가 터미널에서 가려서 받는다.

## 4. 로그인과 저장 (사용자가 터미널에서)

대화형 명령이라 대신 실행할 수 없다. 사용자에게 실행을 안내한다.

```bash
mimi-seed auth facebook     # 페이지 선택 → 만료일 없는 Page 토큰
mimi-seed auth instagram
mimi-seed auth threads
mimi-seed auth meta         # 셋 다 차례로
```

- 브랜드나 계정별로 나눠 쓰려면 `--profile <id>`를 붙인다. 앱 값을 다시 넣으려면 `--reset-app`을 붙인다.
- 이미 가진 토큰을 넣을 때만 `--manual-token`을 쓴다. 마법사는 Facebook User 토큰을 Page 토큰으로 바꿔 저장한다.
- 마법사는 검증에 성공해야만 저장한다. 실패하면 기존 연결은 그대로 남는다.

## 5. 확인

`social_status`를 다시 부른다. Facebook은 내 앱이 저장돼 있으면 Meta(`debug_token`)에 실제 유효성을 묻는다.
게시까지 시험하려면 미리보기 → 사용자 승인 → `confirm: true` 순서를 지킨다(`docs/agent-guide.md`의 게시 규칙).

## 6. 다른 사람 계정에 올리려면 (Live 모드)

본인 계정 게시에는 필요 없다. 앱을 Live로 바꿔 다른 사용자에게 열 때만 확인한다.

- `devtools_app_review requirements`: `can_submit`, 개인정보 처리방침, 비즈니스 인증
- `devtools_app_review status`: 심사 진행 상태

심사 제출 자체는 대시보드에서 사용자가 한다.
