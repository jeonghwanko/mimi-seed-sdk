# 계정 연결하기

처음 설치부터 배포까지 전체 흐름이 필요하면 [Mimi Seed 사용자 가이드](user-guide/README.ko.md)에서 시작한다.

**이 문서를 처음부터 끝까지 읽지 마라.** 마법사를 돌리면 된다 — 뭐가 빠졌는지 보여주고, 할 수 있는 건 대신
해주고, 막힌 딱 그 항목에서만 여기로 보낸다:

```bash
mimi-seed setup
```

각 단계에서 `?` 를 누르면 그 토큰을 어떻게 구하는지 알려준다. 이 문서는 그 답의 긴 버전이다 — **남의 콘솔에서**
벌어지는 부분, 즉 마법사가 안내는 해줄 수 있어도 대신 해줄 수는 없는 부분.

> 각 파일이 디스크 어디에 저장되고 어떤 코드가 읽는지는 별개 주제다 —
> [`domain/auth-credentials.md`](domain/auth-credentials.md) 참고. 에러는
> [`troubleshooting.ko.md`](troubleshooting.ko.md).

---

<a id="what-you-need"></a>

## 나한테 실제로 필요한 건 뭘까?

대부분 두세 개면 충분하다. 목적을 찾아 거기 적힌 것만 연결하라.

| 하고 싶은 일 | 필요한 자격증명 |
|---|---|
| Firebase · AdMob · GA4 · Search Console 관리 | [Google OAuth](#google-oauth) |
| **Google Play** 에 릴리스 노트·리스팅·스크린샷 올리기 | [Google OAuth](#google-oauth) |
| **CI 에서** Play 릴리스 실행 (브라우저 없음) | [Google OAuth](#google-oauth) + [Play 서비스 계정](#play-service-account) |
| **App Store** 관련 전부 (메타데이터·TestFlight·심사) | [App Store Connect](#app-store-connect) |
| **원스토어** 인앱 구매 조회·구매확인 | [원스토어 IAP](#onestore-iap) |
| 빌드 트리거 | [GitHub / GitLab](#ci-github-gitlab) *또는* [Jenkins](#jenkins) |
| Crashlytics / 애널리틱스 export 조회 | [Google OAuth](#google-oauth), OAuth 가 자꾸 막히면 [BigQuery SA](#bigquery) |
| **Google Drive** 에 파일 올리기·교체 | 기존·공유 폴더는 [Drive 서비스 계정](#drive), mimi-seed 가 만드는 폴더는 [Google OAuth](#google-oauth) |
| 광고 캠페인 리포트 | [Google Ads](#google-ads) |
| 출시 공지 게시 — `mimi-seed auth social`로 한 번에 연결 | [YouTube](#google-oauth) (`youtube` 프로필) · [Facebook](#facebook) · [Instagram](#instagram) · [Threads](#threads) · [TikTok Business](#tiktok-business) |
| AI 릴리스 노트 / 리뷰 답변 | [`ANTHROPIC_API_KEY`](#anthropic-api-key) *(선택 — 없어도 동작한다)* |
| story 기반 영상 리서치·제작 | [`ANTHROPIC_API_KEY`](#anthropic-api-key) + 실제로 쓸 공급자의 [영상 API 키](#video-api-keys) |
| 호스팅 대시보드 / 원격 MCP | [Mimi Seed 계정](#cloud-pat) |

**Google 로그인 하나가 8개 서비스를 연다.** Firebase · AdMob · Play · Google Ads · Search Console · GA4 ·
Cloud IAM · BigQuery 가 모두 같은 OAuth 토큰을 탄다. 여기서 시작하라.

---

<a id="google-oauth"></a>

## Google OAuth

**열리는 것:** `firebase_*`, `admob_*`, `playstore_*`, `googleads_*`, `gsc_*`, `ga4_*`, `iam_*`, `bigquery_*`, `youtube_*`, `drive_*` (`--domains drive` 로 요청; mimi-seed 가 만든 파일·폴더만)

Search Console 분석에는 `mimi-seed auth login --domains gsc_readonly`로 로그인한다. 기존 `gsc` 권한으로도 조회할 수 있고, 사이트맵 제출에는 `gsc` 권한이 필요하다. 이름 있는 Google 로그인 프로필로 GSC 도구에서 사용할 계정을 선택할 수 있다.

**YouTube 게시:** `mimi-seed auth social`(또는 `mimi-seed setup`)은 YouTube를 별도의 `youtube` Google 프로필에 연결한다. 그래서 채널 계정이 Play·Firebase에 쓰는 계정과 달라도 된다. 기본 로그인의 OAuth 클라이언트를 재사용한다. `youtube_*` 도구에는 `profile: "youtube"`를 넘긴다. 직접 하려면 `mimi-seed auth login --profile youtube --domains youtube`.

채널·영상 목록·댓글 조회에는 `mimi-seed auth login --domains youtube_readonly`를 사용한다. YouTube Analytics 리포트는 별도의 `youtube_analytics` 권한을 사용한다. 채널·영상 목록·댓글 조회는 이 권한이나 기존 게시용 `youtube` 권한으로 할 수 있고, 영상 관리 쓰기와 댓글 답글은 `youtube` 권한을 사용한다.

처음 연결할 때는 Google Cloud에서 **데스크톱 앱** 유형 OAuth 클라이언트를 만들고 `MIMI_SEED_GOOGLE_CLIENT_ID`와 `MIMI_SEED_GOOGLE_CLIENT_SECRET`를 CLI 또는 MCP 서버 환경에 설정하세요. 같은 프로필의 재로그인은 저장된 클라이언트를, 새 이름 있는 프로필은 기본 로그인의 클라이언트를 재사용합니다.

직접 만든 클라이언트는 API 호출이 **그 클라이언트의** Google Cloud 프로젝트로 나가므로, 그 프로젝트를 한 번 준비한다:

1. **OAuth 동의 화면** — 사용자 유형 *외부*(Workspace 조직이면 *내부*), 앱이 *테스트* 상태인 동안 *테스트 사용자*에 내 Google 계정을 추가한다.
2. **쓰는 서비스의 API 사용 설정** (*API 및 서비스 → 라이브러리*): Firebase Management, AdMob, Google Play Android Developer, Google Play Developer Reporting, Search Console, Google Analytics Admin + Data, Identity and Access Management, BigQuery, YouTube Data, YouTube Analytics, Google Drive, Google Ads. 꺼진 API 는 첫 호출이 `SERVICE_DISABLED` 로 실패한다 — 켜고 다시 시도한다.
3. **테스트 모드는 일주일이다.** Google 은 *테스트* 상태인 *외부* 앱의 refresh token 을 7일 뒤 만료시켜 매주 다시 로그인해야 한다. 앱을 *프로덕션*으로 게시하면 이 제한이 없어진다 — 본인만 쓴다면 검증 없이 경고를 넘기고 써도 된다.

```bash
mimi-seed auth login
```

브라우저가 열리고, 승인하면, 토큰이 `~/.mimi-seed/tokens.json` 에 저장된다.

> ⚠️ **거의 모두가 부딪히는 단 하나의 벽.** 거부한 적이 없는데 Google 이 *"액세스 차단됨"* / `access_denied` 라고
> 한다면: 이 OAuth 앱이 **테스팅** 모드라 등록된 테스트 사용자만 로그인할 수 있다는 뜻이다. 클라이언트가 속한
> 프로젝트(직접 만들었다면 내 프로젝트)의 *OAuth 동의 화면 → 테스트 사용자* 에 네 Google 계정을 추가한 뒤
> 재시도하라. 그 전엔 몇 번을 다시 해도 절대 안 된다. → [`troubleshooting.ko.md#user-denied`](troubleshooting.ko.md#user-denied)

**확인:** `mimi-seed auth status`

[OAuth 설정 문제 해결](troubleshooting.ko.md#config-fetch-failed)

---

<a id="app-store-connect"></a>

### 프로젝트별 Play Console과 YouTube 연결

프로젝트 루트에서 실행하고 예시 패키지명과 채널 ID를 실제 값으로 교체하세요. 한 Google 계정에 채널이 여러 개면 각 채널을 다른 프로필로 로그인하세요. 로그인할 때 지정한 채널을 선택합니다.

```bash
mimi-seed init --local
mimi-seed auth login --profile work --domains playstore
mimi-seed connect playconsole --profile work --package com.example.app --as releases
mimi-seed auth login --profile channel-a --domains youtube --channel UCaaaaaaaaaaaaaaaaaaaaaa
mimi-seed auth login --profile channel-b --domains youtube --channel UCbbbbbbbbbbbbbbbbbbbbbb
mimi-seed accounts
mimi-seed connect youtube --profile channel-a --as tutorials
mimi-seed status --local
```

```json
{
  "googleProfiles": {
    "playstore": { "profile": "releases", "packageName": "com.example.app" },
    "youtube": { "profile": "tutorials", "channelId": "UCaaaaaaaaaaaaaaaaaaaaaa" }
  }
}
```

다른 프로젝트에서는 그 루트에서 `mimi-seed init --local` 후 `mimi-seed connect youtube --profile channel-b --as news`를 실행하세요. 프로젝트마다 서비스별로 한 연결이 활성화됩니다. 채널 이름과 이메일이 같아도 채널 ID로 구분합니다.

- `connect`는 가장 가까운 상위 `.mimi-seed.json`을 갱신하며 파일이 없으면 현재 폴더에 만듭니다. Git 루트나 홈 디렉터리에서 탐색을 멈추며 하위 폴더의 `init`도 기존 연결을 유지합니다. 매니페스트는 일반 파일로 두세요. 로컬 MCP 서버도 프로젝트 폴더에서 실행하세요. 프로젝트에는 별칭과 대상 ID만 저장합니다. 다른 개발자는 같은 별칭을 자신의 프로필에 연결합니다.
- `~/.mimi-seed/accounts.json`은 별칭과 로그인 프로필, 이메일, 채널 정보를 로컬에 보관합니다. 인증 정보는 기존 Google 프로필 저장소에서 관리합니다. 로컬 파일을 공유하지 마세요.
- `status --local`은 저장된 로그인과 OAuth 범위를 검사합니다. 실제 Play Console 앱 권한은 별도로 필요합니다. `status --remote`는 기존 팀 콘솔을 조회합니다.
- 연결된 서비스는 패키지나 채널, 명시한 로그인 프로필이 다르거나 권한이 부족하면 중단합니다. Play 서비스 계정 전용 작업도 이 OAuth 연결에서는 중단됩니다. 연결하지 않은 서비스는 기존 선택 규칙을 유지합니다. 게시할 때 필요한 채널 ID 확인과 승인은 그대로 적용됩니다.

## App Store Connect

**열리는 것:** `appstore_*` 도구 — 버전·메타데이터·스크린샷·TestFlight 빌드·심사 제출·Analytics·매출 리포트.

**먼저 필요한 것:** **유료** Apple Developer Program 멤버십. 메타데이터·배포만 쓴다면 **App Manager**로 충분하지만,
Analytics 리포트 요청까지 만들려면 **Admin** 키가 필요하다. 매출 리포트는 **Admin**, **Finance**, 또는
**Sales and Reports** 권한이 필요하다.

**발급받기:**

1. App Store Connect → **사용자 및 액세스** → **통합** → **App Store Connect API**
2. API 키 생성 (전체 기능을 쓰려면 액세스: *Admin*)
3. 세 가지를 챙긴다: **Issuer ID**, **Key ID**, **`.p8` 파일**

> ⚠️ **`.p8` 은 딱 한 번만 다운로드된다.** Apple 은 재다운로드를 허용하지 않는다. 잃어버리면 키를 폐기하고 새로
> 발급해야 한다. 다음 분기에도 남아 있을 곳에 보관하라.

**마법사에 넣을 것:** Issuer ID, Key ID, `.p8` 파일의 로컬 경로, 그리고 선택적으로 **Vendor Number**.
Vendor Number는 App Store Connect 상단의 **Reports**를 연 뒤 왼쪽 위 Legal Entity Name 아래에서 확인한다.
숫자만 입력해야 한다. 빈칸으로 두면 기존 저장값을
유지한다. 이미 연결된 상태에서는 API Key 질문에 `v`를 입력해 키를 다시 입력하지 않고 Vendor Number만
갱신할 수 있으며, 재인증해도
별도로 저장한 매출 리포트 키와 Vendor Number를 지우지 않는다.

**확인:** `mimi-seed doctor`, 또는 에이전트에게 `appstore_verify_credentials` 를 시킨다. 기본 검증은 앱 조회
권한을 확인하며, Analytics·매출처럼 역할이 다른 기능은 해당 작업의 첫 읽기 호출로 최종 확인한다.

---

<a id="play-service-account"></a>

## Play 서비스 계정

**열리는 것:** 헤드리스 환경(CI)에서의 `playstore_*`.

**아마 필요 없다.** Google OAuth 로그인이 이미 `androidpublisher` 스코프를 갖고 있어서, 로컬에서 하는 Play
작업 — 릴리스 노트·리스팅·트랙·스크린샷 — 은 서비스 계정 없이 된다. 브라우저가 없는 환경(CI·서버·크론)에서만
추가하면 된다.

**쉬운 방법:** 에이전트에게 `setup_playstore_connection(packageName=…, projectId=…)` 을 시킨다. 이미 로그인된
Google 계정으로 서비스 계정 생성 → 키 발급 → 등록까지 자동으로 해준다.

**직접 하는 방법:**

1. Google Cloud Console → **IAM 및 관리자** → **서비스 계정** → 생성
2. **키** → *키 추가* → *새 키 만들기* → **JSON** → 다운로드
3. `mimi-seed auth playstore` 실행 후 JSON 경로 입력

**그다음, 어느 방법이든 — 무엇으로도 자동화할 수 없는 수동 단계:**

4. Play Console → **사용자 및 권한** → 그 서비스 계정 이메일을 초대하고 릴리스 권한 부여
5. **약 5분 기다린다.** 권한이 전파되기 전까진 모든 호출이 `403` 을 낸다. 버그가 아니라 정상이다.

또한 그 서비스 계정의 GCP 프로젝트에 **Android Publisher API 가 활성화**돼 있어야 한다. 아니면 *모든*
`playstore_*` 호출이 `403` 으로 실패하는데, 겉보기엔 권한 문제와 똑같아서 엉뚱한 곳을 파게 된다.
→ [`troubleshooting.ko.md#403-but-permissions-look-fine`](troubleshooting.ko.md#403-but-permissions-look-fine)

**확인:** `playstore_verify_service_account`.

---

<a id="onestore-iap"></a>

## 원스토어 IAP

**열리는 것:** `onestore_*` — 구매 조회, 구매확인/소비, 월정액·구독 해지/재개/결제일 연기, 취소·미확인 구매 목록, 공개 `getAppVersion` 조회.

**Play 같은 스토어 API가 아니다.** 원스토어는 바이너리 업로드, 스토어 리스팅 수정, 리뷰 답변, IAP 카탈로그 CRUD, 매출/정산 API를 공개하지 않는다. 그 작업은 ONEconsole 에서 한다.

**발급받기:**

1. [ONEconsole](https://dev.onestore.net/) → **라이선스 관리**
2. OAuth `client_id` 와 `client_secret` 을 발급받는다
   - **2025-03-20 이후** 등록 앱의 `client_id` 는 패키지명이 아니라 **PID** 다
   - 이전 앱은 `client_id` 가 패키지명일 수 있다
3. `mimi-seed auth onestore` 를 실행하고 값을 붙여 넣는다 (선택: 패키지 네임, `sandbox`/`commercial`, `MKT_ONE`/`MKT_GLB`)

CLI 는 액세스 토큰을 발급해 자격증명을 확인한 뒤 `client_id` 와 `client_secret` 을 `~/.mimi-seed/onestore.json` (추가 앱은 `~/.mimi-seed/onestore-apps/<clientId>.json`)에 저장한다. **액세스 토큰은 메모리에만 두며 1시간 뒤 만료되고, 디스크에는 쓰지 않는다.**

테스트는 샌드박스 호스트(`https://sbpp.onestore.net`), 상용은 `https://iap-apis.onestore.net`. 개편 전 앱이 레거시 호스트가 필요하면 `--legacy-host` 를 붙인다.

**확인:** `onestore_verify_credentials`. 구매를 바꾸는 도구(`acknowledge`, `consume`, 해지/재개/연기)는 `confirm: true` 가 필요하다.

---

<a id="bigquery"></a>

## BigQuery

**열리는 것:** `bigquery_*` — Crashlytics export, GA4 원본 이벤트.

**필요 없을 수도 있다.** BigQuery 는 Google OAuth 토큰으로도 동작한다. 전용 서비스 계정이 필요한 경우는 하나다:
Google **Workspace 재인증 정책**(`invalid_rapt`)이 OAuth 토큰을 계속 죽이는 환경. 서비스 계정 인증은 그 정책에서
면제된다.

**발급받기:**

1. Google Cloud Console → **IAM 및 관리자** → **서비스 계정** → **키** → *키 추가* → **JSON**
2. 그 서비스 계정에 역할 2개를 **직접** 부여한다 — 아무도 대신 해주지 않는다:
   - `roles/bigquery.jobUser` (쿼리 실행)
   - `roles/bigquery.dataViewer` (데이터셋 읽기)
3. `mimi-seed auth bigquery` → JSON 경로 입력

설정 CLI 가 실제 연결 테스트를 제안하고, 실패하면 역할을 부여하는 `gcloud` 명령을 그대로 출력해준다.

**확인:** `bigquery_auth_status`.

---

<a id="drive"></a>

## Google Drive

**열리는 것:** `drive_*` — 폴더 만들기, 파일 업로드, 같은 파일 내용 교체, 이름 변경·이동, 휴지통.

**들어가는 길이 둘 — 파일을 어디에 둘지로 고른다:**

- **mimi-seed 가 만든 폴더** → Google OAuth 토큰으로 충분하다. `mimi-seed-auth --domains drive` 로 권한을 추가한다
  (비민감 `drive.file` 스코프 — 이 앱이 만든 파일·폴더만 보인다).
- **이미 있는 폴더나 공유 드라이브** (팀 폴더, CI, 클라우드 컨테이너) → Drive 서비스 계정.

**서비스 계정 발급받기:**

1. Google Cloud Console → **API 및 서비스** → **Google Drive API** 사용 설정
2. **IAM 및 관리자** → **서비스 계정** → **키** → *키 추가* → **JSON**
3. 대상 폴더(또는 공유 드라이브)를 서비스 계정 이메일과 **편집자**로 **직접** 공유한다.
   서비스 계정에는 자기 저장 용량이 없다 — 공유 드라이브나 공유받은 폴더에 올린다.
4. `mimi-seed auth drive` → JSON 경로 입력 (비대화형: `--file <json> --folder <폴더ID>`)

파일을 둘 수 없는 환경(CI, 클라우드 샌드박스)이면 키 JSON **본문**을 `MIMI_SEED_DRIVE_SA_JSON` 환경 변수에 넣는다 —
저장한 파일보다 우선한다. 플랫폼의 비밀 저장소에 둔다.

**확인:** `drive_auth_status`.

---

<a id="ci-github-gitlab"></a>

## CI — GitHub Actions / GitLab

**열리는 것:** `ci_*` 도구, 그리고 `mimi-seed deploy` 의 빌드 단계.

**발급받기 (GitHub):** Settings → Developer settings → **Personal access tokens**.

> ⚠️ 스코프 **`repo` 와 `workflow` 를 둘 다** 체크하라. `repo` 만 있으면 조회는 되는데 워크플로 dispatch 만
> `403` 으로 실패한다 — 배포 시점에야 드러나는 헷갈리는 실패다. 마법사는 저장 전에 토큰의 스코프를 검사해서 이걸
> 미리 잡아준다.

**발급받기 (GitLab):** 사용자 설정 → **Access tokens** → 스코프 `api` (`glpat-…` 토큰).

**마법사에 넣을 것:** 토큰, owner/namespace, repo 이름. GitHub Enterprise 나 self-hosted GitLab 이면 host URL 도.

**확인:** `mimi-seed doctor`.

---

<a id="jenkins"></a>

## Jenkins

**열리는 것:** `jenkins_*` (크리덴셜 + 잡 정의), 그리고 `mimi-seed deploy` 의 Jenkins 빌드.

**먼저 필요한 것:** Jenkins 서버 계정. 로컬일 필요 없다 — 회사/원격 URL 이면 된다.

**발급받기:** Jenkins → **[사용자 이름]** → **설정** → **API Token** → *Add new Token*.

비밀번호가 아니라 **API Token** 이다.

**마법사에 넣을 것:** URL, 사용자 ID, API Token, 그리고 (선택) `mimi-seed deploy` 가 트리거할 Android/iOS 잡
이름. 마법사는 저장 **전에** 서버를 프로브하므로, 잘못된 URL·토큰은 배포 도중이 아니라 이 자리에서 걸린다.

**확인:** `mimi-seed doctor`, 또는 `jenkins_status`.

---

<a id="google-ads"></a>

## Google Ads

**열리는 것:** `googleads_*` — 캠페인·UAC 리포트.

**먼저 필요한 것:** Google Ads 계정, 그리고 **개발자 토큰**.

**발급받기:**

1. Google Ads → **도구 및 설정** → **설정** → **API 센터** → 개발자 토큰 신청
2. **Customer ID**(`123-456-7890`) 를 확인. 관리자(MCC) 계정을 쓴다면 그 ID 도.

> ⚠️ **개발자 토큰은 즉시 나오지 않는다.** 바로 받는 토큰은 *테스트* 등급이고 테스트 계정에만 닿는다. 실제 캠페인
> 데이터를 보려면 Google 의 **승인 심사**를 통과해야 하고, 시간이 걸린다. 일정에 반영하라.

인증 자체는 Google OAuth 토큰의 `adwords` 스코프를 탄다. 그 스코프가 생기기 전에 로그인했다면
`mimi-seed auth login --force` 로 재인증해야 한다. 설정 CLI 가 이를 감지해서 알려준다.

**확인:** `googleads_config_status`.

---

<a id="facebook"></a>

## Facebook

**열리는 것:** `facebook_*` — 페이지에 출시 공지 게시.

**먼저 필요한 것:** 사용 사례 **"페이지의 모든 항목 관리"** 가 붙은 내 Meta 개발자 앱, 그리고 게시할 페이지의
역할(관리자·편집자). [`meta-social-setup`](../skills/meta-social-setup/SKILL.md) 스킬이 Meta DevTools MCP 로 앱의 사용
사례와 권한 상태를 대신 확인해 준다.

**발급받기:**

1. 앱 대시보드 → **Facebook 로그인 설정** → **유효한 OAuth 리디렉션 URI** 에 마법사가 제안하는 주소(기본
   `https://localhost:8765/callback`)를 그대로 등록한다.
2. 앱의 **앱 ID** 와 **앱 시크릿** 을 확인한다 (앱 설정 → 기본 설정).
3. `mimi-seed auth facebook` 을 실행하고 앱 ID·시크릿·리디렉션 URI 를 넣는다. 브라우저에서 Facebook 로그인이 열리고,
   동의 후 브라우저가 이동한 주소를 붙여 넣는다 (`http://localhost:<포트>` 리디렉션이면 마법사가 직접 받는다).

**저장되는 것:** 마법사가 로그인을 long-lived User 토큰으로, 다시 고른 페이지의 **Page 토큰** 으로 바꾼다. 이 토큰은
만료일이 없다. 여러 페이지를 관리할 수 있으면 어느 것인지 물어본다. 저장 전에 Meta 의 `debug_token` 으로 유효한지
확인하고, 그 답(만료일 없음, 또는 날짜)을 그대로 저장한다.

토큰을 이미 가지고 있다면 `mimi-seed auth facebook --manual-token` 에 Page 토큰이나 User 토큰을 넣는다. User 토큰은
Page 토큰으로 바꿔 저장한다. Meta 는 저장된 내 앱의 토큰만 확인해 주므로, 다른 앱(Graph API Explorer 등)이 만든 토큰은
만료가 "확인 못 함" 으로 저장된다.

**토큰 문제:** `social_status` 가 저장된 Page 토큰이 아직 유효한지 Meta 에 묻는다 (만료일이 없어도 비밀번호 변경이나
권한 회수로 무효가 된다). 무효면 `mimi-seed auth facebook` 을 실행한다.

**확인:** `social_status` 또는 `facebook_current_config`.

---

<a id="instagram"></a>

## Instagram

**내 Meta 앱으로 브라우저 로그인 (권장, 서버 불필요):** `mimi-seed auth instagram`을 실행한다. 처음
한 번은 마법사가 앱의 **Instagram 앱 ID·앱 시크릿**과 등록한 리디렉션 URI를 묻는다. 이 값은 로그인이
성공한 뒤에만 `~/.mimi-seed/meta-apps.json`(`0600`)에 저장되며, Instagram 토큰 엔드포인트 외에는 어디로도
보내지 않는다. 앱은 한 번만 설정하면 된다:

1. [developers.facebook.com](https://developers.facebook.com/apps) → 앱 → 사용 사례 *Instagram에서 메시지 및
   콘텐츠 관리* → *Instagram 로그인을 통한 API 설정*.
2. *Instagram 비즈니스 로그인 설정* → *OAuth 리디렉션 URI*에 주소를 등록한다. 마법사 기본값은
   `https://localhost:8765/callback`이다.
3. 같은 화면의 **Instagram 앱 ID / 앱 시크릿**을 복사한다. Meta 앱 ID와 다르다.
4. 앱이 개발 모드인 동안은 *앱 역할 → Instagram 테스터*에 내 계정을 추가하고 Instagram에서 초대를
   수락한다. 이렇게 내 계정에 게시하는 데는 앱 검수가 필요 없다.

동의하면 브라우저가 리디렉션 URI로 이동한다. `https://` 리디렉션이면 페이지가 대개 열리지 않는데, 정상이다.
주소창의 URL 전체를 터미널에 붙여 넣는다. CLI가 이번 로그인의 리디렉션인지(`state`) 확인하고, 코드를
long-lived 토큰으로 바꾸고, 계정을 검증한 뒤 실제 만료 시각과 함께 저장한다. `http://localhost:<포트>/<경로>`를
등록했다면 CLI가 리디렉션을 직접 받으므로 붙여 넣을 것이 없다. 로그인이 실패하면 기존 연결은 보존된다. 다른
앱 설정을 입력하려면 `--reset-app`을 쓴다.

**팀 브로커:** `MIMI_SEED_WEB_BASE`가 운영자가 관리하는 HTTPS 브로커를 가리키면 그 브로커를 대신 쓰며, 앱
시크릿은 브로커가 보관한다. SDK가 브로커를 배포하지는 않는다.

**토큰 직접 입력:** `--manual-token`을 쓰거나 앱 ID를 비워 두면 토큰을 직접 붙여 넣는 흐름으로 바뀐다.

**열리는 것:** `instagram_*` — 이미지·캐러셀 게시.

**발급받기:** long-lived 액세스 토큰. 두 형식 모두 지원하며 자동 감지된다:

- **`IGAA…`** — *Instagram Login 방식*. Meta 의 신규 경로이며 **Facebook 페이지가 필요 없다**.
- **`EAA…`** — *Facebook Login 을 통한 Instagram Graph API*. Instagram **비즈니스** 계정이 Facebook 페이지에
  연결돼 있어야 한다.

Facebook 페이지를 굳이 끼울 이유가 없다면 `IGAA…` 경로가 부품이 적어 낫다.

토큰 수명은 약 60일이다. `IGAA…` 토큰은 그 전에 그대로 갱신할 수 있다: `instagram_refresh_token`, 또는
`mimi-seed auth instagram`을 실행해 갱신을 고른다. Meta는 발급 후 24시간이 지났고 아직 만료되지 않은 토큰만 갱신한다.
`EAA…` 토큰은 갱신 API가 없어서 다시 연결해야 한다.

**마법사에 넣을 것:** 토큰만. 계정 ID 는 자동 조회된다. 저장 전에 검증한다.

**여러 계정:** `mimi-seed auth instagram --profile <id>`로 이름 있는 계정을 저장한다. 프로젝트의
`.mimi-seed.json`에서 `socialProfiles.instagram`에 해당 ID를 지정한다. 같은 프로필 파일을 Threads와
공유할 수 있지만 플랫폼별 토큰 항목은 분리된다.

**토큰 만료:** `mimi-seed auth instagram`을 실행한다. `mimi-seed setup`도 만료됐거나 7일 이내 만료되는
토큰을 자동으로 재연결 목록에 올린다.

**확인:** `instagram_get_account`.

---

<a id="threads"></a>

## Threads

**열리는 것:** `threads_*` — Threads 게시. **텍스트가 기본**이다: `threads_post` 는 텍스트를 올리고, imageUrl 을
주면 이미지를 올린다. `threads_post_carousel` 은 2~20장.

**Instagram 과 별개 계정·별개 토큰이다.** Threads 는 자체 Graph API(`graph.threads.net`)와 자체 토큰을 쓴다 —
Instagram 토큰은 여기서 안 통한다.

**발급받기:**

1. `mimi-seed auth threads`를 실행한다. 내 Meta 앱을 쓰는 방식(권장, 서버 불필요)이면 처음 한 번
   **Threads 앱 ID·앱 시크릿**과 등록한 리디렉션 URI를 묻는다. 로그인이 성공한 뒤에만
   `~/.mimi-seed/meta-apps.json`(`0600`)에 저장된다.
2. 앱은 한 번만 설정한다: [developers.facebook.com](https://developers.facebook.com/apps) → 앱 → 사용 사례
   *Threads API 액세스*(`threads_basic`, `threads_content_publish`) → 설정 → *리디렉션 콜백 URL*에 주소를
   등록한다(마법사 기본값 `https://localhost:8765/callback`). *제거*·*삭제* 콜백 URL도 채워야 저장된다. 앱이
   개발 모드인 동안은 내 계정을 *Threads 테스터*로 추가하고 threads.net → 설정 → 웹사이트 권한에서 초대를
   수락한다.
3. 브라우저에서 동의한 뒤, 이동한 페이지의 주소창 URL을 붙여 넣는다. 페이지가 열리지 않는 것은 정상이다.
   `http://localhost:<포트>/<경로>` 리디렉션이면 CLI가 자동으로 받는다. CLI가 `state`를 확인하고, 코드를
   long-lived 토큰으로 바꾸고, 계정을 검증한 뒤 실제 만료 시각과 함께 저장한다. 다른 앱 설정은
   `--reset-app`으로 입력한다.

**팀 브로커:** `MIMI_SEED_WEB_BASE`가 운영자가 관리하는 HTTPS 브로커를 가리키면 그 브로커를 대신 쓰며, Threads
앱 시크릿은 브로커가 보관한다. SDK가 브로커를 배포하지는 않는다.

**고급/수동 흐름:** 헤드리스 환경에서는 `mimi-seed auth threads --manual-token`(또는 앱 ID를 비워 두기)으로
토큰을 직접 입력할 수 있다. 저장 전에 계정을 검증한다. 모든 흐름에서 `--profile <id>`로 이름 있는 계정을 저장할
수 있고, 프로젝트는 `.mimi-seed.json`의 `socialProfiles.threads`로 선택한다.

**여러 계정:** Threads 도구는 프로젝트 매핑을 자동으로 사용한다.

**토큰 만료 임박:** `mimi-seed auth threads` 또는 `threads_refresh_token`을 실행한다. 기존 long-lived 토큰이
아직 유효하면 Threads 공식 refresh endpoint로 갱신하고, 응답으로 받은 만료일을 저장한다. `mimi-seed setup`은
7일 이내 만료되는 토큰을 자동으로 목록에 올린다. 이미 만료·철회된 토큰을 갱신할 수 없으면 CLI가 브라우저
흐름으로 이어진다. 직접 새 토큰을 입력해야 할 때만 `--manual-token`을 사용한다.

주의할 점: 이미지·캐러셀 URL 은 **public** 이어야 하고(Graph API 는 로컬 파일 불가), 게시물당 **500자** 제한,
이미지 게시는 Meta 가 미디어를 처리할 때까지 몇 초 대기한 뒤 발행된다.

**확인:** `threads_get_account`.

---

<a id="tiktok-business"></a>

## TikTok Business

**열리는 것:** `tiktok_business_*` — TikTok API for Business Organic API로 owned Business Account의 공개
영상을 사전 점검·게시하고, 처리 상태와 로컬 중복 방지 감사 로그를 관리한다.

**발급받기:** TikTok for Business Developer Portal에서 앱을 만들고 Organic API 승인을 받은 뒤
**TikTok Accounts > Business Content > Video Publish** 권한과 TikTok account-holder redirect URL을 설정한다.
owned 계정을 승인하고 10분 안에 callback URL의 일회용 `auth_code`를 복사한다.

**마법사에 넣을 것:** `mimi-seed auth tiktok`을 실행한다. 코드로 1일 access token과 1년 refresh token을
교환하고 `/business/get/`으로 계정을 검증한 뒤 `~/.mimi-seed/tiktok-business.json`에 `0600`으로 저장한다.
access token은 만료 5분 전에 자동 갱신되며 refresh token이 만료·철회되면 새 코드가 필요하다.

**게시 제약:** Organic API는 로컬 파일 스트림 대신 `video_url`을 받는다. HTTPS이고 앱에서 검증한 도메인의
URL이어야 하며, 3xx 리디렉션 없이 영상에 직접 응답하고 TikTok이 가져가는 동안 유효해야 한다(30분 권장).
Mimi Seed는 ffprobe 규격 검사와 SHA-256 중복 차단을 위해 동일 원본의 로컬 절대경로도 요구한다.

**확인:** `tiktok_business_auth_status`, 이어서 `tiktok_business_get_account`.

포털 앱 생성, 권한 신청, Redirect URI, 일회용 `auth_code`, 영상 URL property까지의 전체 절차는
[TikTok Business 설정 가이드](tiktok-business-setup.ko.md)를 따른다.

---

<a id="cloud-pat"></a>

## Mimi Seed 계정 (클라우드)

**열리는 것:** 호스팅 대시보드와 원격 MCP(읽기·진단 위주의 부분집합).

팀이 운영하는 콘솔에만 필요합니다. `MIMI_SEED_WEB_BASE`를 해당 주소로 지정하고 `mimi-seed init`을 실행하세요. CI에서는 콘솔 주소와 `MIMI_SEED_TOKEN`을 함께 설정하세요.

**확인:** `mimi-seed status`.

---

<a id="anthropic-api-key"></a>

## `ANTHROPIC_API_KEY`

**열리는 것:** AI 릴리스 노트(`generate_release_notes_from_commits`)와 리뷰 답변 초안.

**선택이다.** 없어도 `mimi-seed notes` 는 동작한다 — 산문을 쓰는 대신 커밋을 정리해줄 뿐이다.

**발급받기:** Anthropic Console → **API Keys**.

**마법사에 넣을 것:** 없다. 환경변수로만 읽으며, 설정 명령이 따로 없다.

```bash
export ANTHROPIC_API_KEY=sk-ant-...        # bash / zsh
$env:ANTHROPIC_API_KEY = "sk-ant-..."      # PowerShell
```

---

<a id="video-api-keys"></a>

## 영상 API 키와 FFmpeg

**열리는 것:** YouTube 참고 영상 메타데이터(`video_research_youtube`), Pexels 스톡 검색
(`video_search_stock_assets`), OpenAI 장면 이미지 생성(`video_generate_image`), ElevenLabs 내레이션
(`video_list_voices`, `video_generate_narration`), fal 을 통한 AI 영상 클립(`video_generate_clip`,
`video_clip_status`). 각 기능은 선택이며,
로컬/사용자 소유 자산과 FFmpeg 렌더링에는 이 API 키들이 필요하지 않다.

실제로 사용할 공급자만 환경변수로 설정한다. 키는 프로젝트에 저장하지 않는다.

```bash
export YOUTUBE_API_KEY=<youtube-data-api-key>
export PEXELS_API_KEY=<pexels-api-key>
export OPENAI_API_KEY=<openai-api-key>
export ELEVENLABS_API_KEY=<elevenlabs-api-key>
export FAL_KEY=<fal-api-key>
```

- **ElevenLabs:** ElevenLabs 웹 앱의 프로필 → API 키에서 만든다. 내레이션은 ElevenLabs 요금제의 글자 수로
  과금되고, 상업적 사용 가능 여부도 요금제에 따른다.
- **fal:** fal 대시보드의 API 키 메뉴에서 만든다. 가격은 모델마다 fal 모델 페이지에 있으며 mimi-seed 는
  추정하지 않는다.

렌더링에는 `PATH`의 `ffmpeg`와 `ffprobe`가 필요하다. 다른 위치에 있다면
`MIMI_SEED_FFMPEG_PATH`와 선택적으로 `MIMI_SEED_FFPROBE_PATH`에 실행 파일 절대경로를 지정한다.

---

<a id="android-keystore"></a>

## Android 서명 키스토어

**계정이 아니라** 직접 만들어야 하는 파일이고, CI 가 릴리스 빌드에 서명하려면 반드시 필요하다.

`android_signing_setup` 은 체크리스트를 출력할 뿐 **아무것도 만들지 않는다**. `android_generate_keystore` 는
`.jks` 를 만들어줄 수 있지만, Java 의 **`keytool` 이 PATH 에 있어야** 한다(JDK 설치). 없으면 키스토어를 직접
만들어야 한다.

생성된 키스토어와 비밀번호는 `~/.mimi-seed/keystores/<앱>-<시각>/` 아래 `0600` 파일(`upload.jks`,
`signing.json`)로 저장되고, 도구는 비밀번호가 아니라 **경로만** 출력한다. **이 폴더를 반드시 백업**하라 —
잃어버리면 업데이트에 서명할 수 없다. [자격증명 암호화](#encrypt-stored-credentials)를 켜면 `signing.json` 은 이
컴퓨터의 키로 암호화되므로, 폴더 복사본만으로는 다른 곳에서 열 수 없다. 비밀번호는 비밀번호 관리자에도 따로 보관하자.
손으로 만든 `signing.json` 도 마찬가지다 — `credentials encrypt` 가 그것도 봉인한다. 비밀번호를 다시 보려면
`mimi-seed credentials mode file` 다음에 `mimi-seed credentials decrypt` (모든 자격증명이 평문으로 돌아간다).

만든 뒤엔 `jenkins_upload_keystore` 와 `jenkins_create_credential` 로 키스토어와 비밀번호들을 Jenkins 에
올린다. 생성한 키스토어라면 값을 대화에 복사하지 말고 경로(`keystore_path`, `secret_file` + `secret_field`)를
넘긴다.

끝까지 수동으로 남는 단계가 둘 있다: Play Console 권한 부여([Play 서비스 계정](#play-service-account) 참고),
그리고 **완전히 새 앱**이라면 **첫 AAB 를 Play Console 에 손으로 업로드**하는 것. API 는 한 번도 게시된 적 없는
앱을 만들어낼 수 없다.

<a id="encrypt-stored-credentials"></a>

## 저장된 자격증명 암호화 (선택)

기본값에서는 위의 모든 파일이 권한 `0600` 인 평문이다. 같은 컴퓨터의 다른 사용자는 읽지 못하지만, 홈 폴더의
복사본(백업 · 동기화 폴더 · 예전 디스크)에서는 읽힌다. 저장된 파일을 암호화해 두려면:

```sh
mimi-seed credentials mode keychain   # 또는 auto — 키 저장소가 있는 곳만 암호화하고 없는 곳(CI · 컨테이너)은 평문
mimi-seed credentials encrypt         # 이미 있는 파일을 암호화
mimi-seed credentials status          # 모드 · 키 저장소 · 파일별 상태
```

- 키는 OS 키 저장소에 둔다: macOS 키체인, Windows DPAPI, Linux Secret Service(`secret-tool` 과 데스크톱 세션
  필요). `MIMI_SEED_CREDENTIAL_STORE` 가 저장된 모드보다 우선한다.
- Mimi Seed 사용법은 그대로다. 도구가 필요할 때 암호화된 파일을 메모리에서 연다.
- **SSH(VS Code Remote-SSH 포함)로 접속한 경우** macOS 는 그 세션의 로그인 키체인을 화면 세션과 따로 잠가 두고,
  잠금 해제 창도 띄우지 못한다. `mode` 와 `encrypt` 가 `security unlock-keychain ~/Library/Keychains/login.keychain-db`
  실행을 제안하고, 그 명령이 키체인 비밀번호(보통 로그인 비밀번호)를 묻는다. 잠금 해제는 그 SSH 세션에서만
  유지되므로, 다음 세션에서는 다시 풀기 전까지 파일이 잠긴 것으로 보인다. 주로 원격으로 쓰는 컴퓨터라면 `file` 을 쓰자.
- **무엇을 막아 주나:** `~/.mimi-seed/` 복사본만으로는 아무것도 드러나지 않는다. 홈 폴더 전체 복사본은 로그인
  비밀번호만큼만 안전하다(OS 키 저장소가 그 비밀번호로 보호되기 때문). 내 계정으로 도는 악성코드는 막지 **못한다**.
- **키를 잃으면**(로그인 키체인 초기화, 홈 폴더를 다른 컴퓨터로 옮김) 암호화된 파일을 열 수 없다:
  `mimi-seed doctor` 가 "암호화된 파일을 열 수 없음"을 보여준다. 그 서비스들에 다시 로그인하면 된다.
- 한 번 암호화한 컴퓨터는 `settings.json` 이 사라져도 계속 암호화한다. 되돌리려면
  `mimi-seed credentials mode file` 다음에 `mimi-seed credentials decrypt`.
- `keys/` 의 서비스 계정 키와 `keystores/<앱>-<시각>/signing.json` 의 키스토어 비밀번호도 암호화된다 — Mimi Seed
  도구만 읽기 때문이다. 암호화가 켜져 있는 동안 Mimi Seed 밖의 도구(gcloud, CI 비밀 업로드)는 그 파일을 쓸 수 없다.
  키스토어 자체(`upload.jks`)는 Gradle 이 읽으므로 평문으로 남는다.
- 이 폴더를 읽는 모든 Mimi Seed 설치가 이 버전 이상이어야 한다. MCP 서버 등록이 암호화 파일을 다 읽지 못하는 옛
  버전으로 고정돼 있으면 `mode` 와 `encrypt` 가 거부한다 — `@latest` 로 등록하자. 전역 설치한 `mimi-seed-mcp` 는
  버전을 확인할 수 없으니 암호화를 켜기 전에 업데이트하자. 이미 암호화하는 컴퓨터에서 Mimi Seed 를 올릴 때는 그것을
  쓰는 모든 MCP 클라이언트(Claude Code · Codex · Cursor)를 함께 올리자 — 새 서버가 암호화하는 파일을 옛 서버는
  평문으로 읽는다.
