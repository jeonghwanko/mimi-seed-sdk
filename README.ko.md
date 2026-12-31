<p align="center">
  <img src="hero.svg" width="900" alt="Mimi Seed — 앱 출시·운영, 미미가 맡을게요." />
</p>

<p align="center">
  <a href="https://mimi-seed.oddbout.com/"><strong>🌐 프로젝트 소개</strong></a> &nbsp;·&nbsp;
  <a href="#계정-연결-전에-release-doctor부터--로그인스토어-키-불필요">🌱 Release Doctor 시작</a> &nbsp;·&nbsp;
  <a href="https://www.npmjs.com/package/@yoonion/mimi-seed-mcp">📦 npm</a> &nbsp;·&nbsp;
  <a href="README.md">🇺🇸 English</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/mimi-seed"><img src="https://img.shields.io/npm/v/mimi-seed?label=mimi-seed&color=F59E0B" /></a>
  <a href="https://www.npmjs.com/package/@yoonion/mimi-seed-mcp"><img src="https://img.shields.io/npm/v/%40yoonion%2Fmimi-seed-mcp?label=%40yoonion%2Fmimi-seed-mcp&color=F59E0B" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm--NC--1.0.0-blue" /></a>
</p>

---

<p align="center">
  <a href="https://youtu.be/ghYQ3xeETak"><img src="https://i.ytimg.com/vi/ghYQ3xeETak/maxresdefault.jpg" width="480" alt="Mimi Seed 소개 영상 썸네일" /></a>
  <br />
  <a href="https://youtu.be/ghYQ3xeETak">▶ YouTube에서 1분 소개 영상 보기</a>
</p>

## 개발 코드에서 출시와 고객 응대까지

Mimi Seed는 **이번 버전에 실제로 들어간 변경**을 근거로 앱을 운영하는 SDK입니다. 예를 들어 로그인 오류를 고쳤다면, 수정 커밋과 그 수정이 포함된 빌드를 확인합니다. 그다음 같은 버전 정보를 업데이트 공지, 스토어 등록정보, 해당 오류를 신고한 고객에게 보낼 답변에 사용합니다.

1. **빌드** · Jenkins, GitHub Actions, GitLab CI에서 기존 빌드 작업을 실행하고 결과를 확인합니다.
2. **배포와 버전 확인** · Git 태그·커밋과 빌드 번호를 대조하고, 해당 빌드를 Google Play 트랙 또는 iOS TestFlight에서 배포합니다.
3. **스토어 업데이트** · 해당 버전의 커밋과 릴리스 기록으로 업데이트 소식을 작성하고, 마켓 이미지와 심사 제출 정보를 준비합니다.
4. **홍보 제작** · 사용자가 달라진 점을 볼 수 있도록 릴리스 내용에서 홍보 글과 영상 소재를 뽑습니다.
5. **채널 운영과 CS** · 승인 한 번으로 Facebook·Instagram·Threads·TikTok에 공지를 올리되, 같은 게시물은 다시 올려 달라고 하지 않는 한 두 번 올리지 않습니다. 스토어 리뷰에는 고객이 겪은 문제와 수정 버전을 확인해 답변을 작성합니다.

YouTube는 [별도 로컬 앱](packages/youtube/README.ko.md)에서 사용합니다. 저장소 루트에서 `npm start --prefix packages/youtube`를 실행하고 브라우저에서 직접 파일을 선택하고 승인하세요.

```
"내 앱 출시 준비됐어?"
→ Readiness Score 87/100 · 블로커 2개: 6.9인치 스크린샷 없음, What's New 미작성

"마지막 태그 이후 커밋으로 한국어/영어 릴리즈 노트 쓰고 Play Store에 올려줘"
→ 간결·상세·마케팅 3톤 × 2개 언어 생성 완료 · 지금 적용할까요?

"1성 리뷰에 공감 톤으로 답변 달아줘"
→ 초안 작성 완료 · 검토 후 게시하시겠습니까?

"Firebase Android 앱 추가하고 google-services.json 내려줘"
→ 앱 생성 완료 · SHA-1 추가하시겠습니까?
```

---

## 계정 연결 전에 Release Doctor부터 — 로그인·스토어 키 불필요

[Target API](docs/guides/google-play-target-api-checker.ko.md) · [Billing](docs/guides/google-play-billing-checker.ko.md) · [Expo](docs/guides/expo-release-readiness.ko.md) · [Unity](docs/guides/unity-google-play-compliance.ko.md) · [스크린샷](docs/guides/app-store-screenshot-checker.ko.md) · [React Native](docs/guides/react-native-pre-release-checklist.ko.md)

첫 결과를 확인한 뒤 [CI 반복 검사와 상태 배지](docs/user-guide/release-doctor-ci.ko.md)를 추가하세요.
CLI와 로컬 MCP의 선택적 사용량 측정은 기본으로 꺼져 있습니다. `mimi-seed telemetry --help`와
[측정 안내](docs/growth/measurement.md)를 참고하세요.

Expo, React Native, Android, iOS 또는 Unity 저장소에서 실행하세요.

```bash
npx mimi-seed check --local
```

Release Doctor는 계정 연결을 요구하기 전에 저장소에서 확정할 수 있는 증거부터 검사합니다. 첫 검사 범위는
앱 식별자, Android Target API 제출 기준, Google Play Billing 지원 마감, App Store Connect의 Xcode / SDK 업로드 최소
요건(CI·fastlane·Codemagic·`eas.json`에 고정된 Xcode 버전 기준), 레거시 Firebase Cloud Messaging API 사용(`fcm/send`,
Instance ID, 14.5 미만 `firebase-admin`의 토픽 호출)입니다. 정책 관련 결과마다 근거 파일,
권장 조치, 공식 출처를 함께 표시합니다. 검사기는 CLI에 번들되어 저장소 전용 검사 중 전체 MCP 패키지를
추가 설치하거나 네트워크를 호출하지 않습니다. CI에서는 `--fail-on-blocker`, 기계가 읽는 결과에는 `--json`을
사용할 수 있으며 모노레포에서는 `--path apps/mobile`로 앱 경로를 지정할 수 있습니다.

연결된 Mimi Seed 계정이 없다면 `npx mimi-seed check`만 실행해도 자동으로 로컬 검사로 전환됩니다. 스토어를
연결한 뒤에는 같은 명령으로 등록정보, 스크린샷, 업로드된 빌드, 제출 상태까지 검사합니다. 로컬 통과 결과를
스토어 승인 보장처럼 표시하지는 않습니다.

비상업적 목적으로 앱을 테스트하고 있다면 [10분 Release Doctor 파일럿](docs/user-guide/release-doctor-pilot.ko.md)에
참여할 수 있습니다. 자격증명, 비공개 소스, 절대경로, 원본 JSON은 올리지 말고 가린 finding code와 실행
시간만 공유하세요.

---

## 30초 시작

세 단계입니다: **1 설치 → 2 연결 → 3 확인**. 이 페이지는 짧은 버전이고 — **계정 연결 → CI 빌드 →
출시 점검 → 스토어 배포 → 소셜 공지**까지의 전체 여정은
[Mimi Seed 사용자 가이드](docs/user-guide/README.ko.md)를 따라가세요.

> **첫 설치에서 누구나 걸리는 세 가지:**
> 1. Local MCP 서버는 **Node 22+** 가 필요합니다.
> 2. MCP 또는 플러그인 설치 후(패키지 업데이트 후에도) **새 세션**을 열어야 도구가 보입니다.
> 3. Claude Code에서 150+ 도구 스키마는 지연 로드됩니다 — 첫 호출이 `InputValidationError`로 실패하면 Claude에게 *"ToolSearch로 mimi-seed 도구 먼저 로드해"* 라고 말하세요 ([에이전트 가이드](docs/agent-guide.md)).
>
> 그 밖의 문제 → [문제 해결](docs/troubleshooting.ko.md).

### 1 · 설치 — Mimi Seed를 어디서 돌릴지 고르세요

하고 싶은 것으로 고르면 됩니다 (둘 다 나란히 설치할 수도 있습니다):

| 하고 싶은 것 | 설치할 것 |
|---|---|
| **스토어에 쓰기** — 릴리스 노트 적용, 스크린샷 업로드, 심사 제출, Firebase / AdMob / IAM (위 데모의 전부) | **Local MCP** ↓ (권장) |
| **코드를 고치거나** 배포 전 코드를 git 체크아웃에서 돌리기 | `git clone … && npm run setup` → [소스에서 실행](docs/from-source.ko.md) |

**Local MCP — 권장** (스토어 쓰기 자동화 · Google OAuth · 로컬 직접 실행, Node 22+)

Claude Code — **플러그인 설치 (권장)**: MCP 서버에 더해 지연 로딩(함정 3번)·인증 복구를 자동 처리하는 **스킬 번들**이 함께 설치됩니다. 설치 후 새 세션 1회는 여전히 필요합니다(함정 2번):

```text
/plugin marketplace add jeonghwanko/mimi-seed-sdk
/plugin install mimi-seed@yoonion
```

Codex — **플러그인 설치 (권장)**: Codex 전용 마켓플레이스와 같은 스킬 번들을 설치합니다.

```bash
codex plugin marketplace add jeonghwanko/mimi-seed-sdk
codex plugin add mimi-seed@yoonion
```

또는 스킬 없이 MCP 서버만 등록:

```bash
# Claude Code
claude mcp add mimi-seed-local -- npx -y @yoonion/mimi-seed-mcp@latest
```

Codex (`~/.codex/config.toml`, 플러그인 설치 시에는 자동 등록):

```toml
[mcp_servers.mimi-seed-local]
command = "npx"
args = ["-y", "@yoonion/mimi-seed-mcp@latest"]
enabled = true
```

**소셜 게시**(Facebook · Instagram · Threads · TikTok · 통합 게시)는 같은 패키지의 별도 서버다 — 게시할 때만
등록한다 ([소셜 가이드](docs/user-guide/social.ko.md#0-소셜-서버-등록)):

```bash
claude mcp add mimi-seed-social -s user -- npx -y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "mimi-seed-local": {
      "command": "npx",
      "args": ["-y", "@yoonion/mimi-seed-mcp@latest"]
    }
  }
}
```

기존 공개 웹 콘솔은 운영을 종료했습니다. Google 로그인을 처음 연결할 때는 [자체 OAuth 클라이언트 설정](docs/troubleshooting.ko.md#config-fetch-failed)을 따르세요.

### 2 · 프로젝트와 계정 연결

프로젝트 파일을 콘솔 로그인 없이 생성하려면 [소스 설치](docs/from-source.ko.md) 후 앱 폴더에서 `mimi-seed init --local`을 실행하세요.

```bash
cd <내-앱-폴더>
npx mimi-seed setup   # 계정: 스토어 · CI · 소셜 자격증명을 한 번에 연결하는 안내형 마법사
```

첫날부터 모든 계정이 필요하진 않습니다 — 대부분 **2~3개**면 충분합니다. Google 로그인 **하나**로 Firebase · AdMob · Play · Google Ads · Search Console · GA4 · IAM · BigQuery가 커버되고, 같은 마법사가 필요할 때 App Store Connect · Play 서비스 계정 · Jenkins · GitHub/GitLab CI · Facebook / Instagram / Threads까지 연결해줍니다 → [나한테 실제로 필요한 건 뭘까?](docs/credentials.ko.md#what-you-need)

`setup` 은 첫 실행이면 언어를 먼저 묻고(엔터 = 시스템 로캘: 한국어 로캘이면 한국어, 그 외 English), 무엇이 연결됐는지 보여주고, 안 된 것만 물어보고, 이미 한 건 건너뜁니다(중간에 그만두고 나중에 이어서 해도 됩니다). 각 단계에서 `?` 를 누르면 그 토큰을 어디서 받는지 알려줍니다 — 전체 레퍼런스는 [docs/credentials.ko.md](docs/credentials.ko.md). 게시 채널 전체(Facebook·Instagram·Threads·TikTok)를 한 번에 연결하려면 `npx mimi-seed auth social`, Meta 세 플랫폼만 다시 연결하려면 `npx mimi-seed auth meta`, 언어 변경은 `mimi-seed lang en` / `mimi-seed lang ko` (한 번만 강제하려면 `MIMI_SEED_LANG=en`).

#### App Store Connect: 한 번 연결하고 안전하게 갱신하기

```bash
npx mimi-seed auth appstore
# CLI 없이 MCP 패키지만 쓴다면:
npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth
```

마법사는 Issuer ID, Key ID, `.p8` 경로와 선택적인 Vendor Number를 받습니다. 새 API key는 저장 전에
Apple API로 검증하며, 거부되면 기존의 정상 설정을 그대로 둡니다. 이미 연결된 상태의 첫 질문에는 세 경로가
있습니다.

- `N` 또는 Enter: 아무것도 바꾸지 않고 종료합니다.
- `y`: 기본 API key를 교체합니다. 저장된 Vendor Number와 별도 reports key는 보존합니다.
- `v`: API key를 다시 입력하지 않고 Vendor Number만 갱신합니다.

메타데이터·출시 작업은 **App Manager**, Analytics 리포트 요청 생성은 **Admin**, 매출 리포트는
**Admin / Finance / Sales and Reports** 권한이 필요합니다. 숫자로 된 Vendor Number는 App Store Connect
상단 **Reports**를 열어 왼쪽 위 Legal Entity Name 아래에서 확인합니다. 전체 권한표는
[자격증명 레퍼런스](docs/credentials.ko.md#app-store-connect)를 참고하세요.

CLI 없이 MCP 서버만 쓰나요? Google 로그인만 따로 하려면:

```bash
# 첫 인증 (브라우저 Google 로그인)
npx -y @yoonion/mimi-seed-mcp mimi-seed-auth
```

> ⚠️ **첫 로그인에서 Google이 "access_denied" / "확인되지 않은 앱"을 띄우면:** OAuth 앱이 테스트 모드라 등록된 테스트 사용자만 로그인할 수 있습니다. 운영자에게 계정 추가(Cloud Console → OAuth 동의 화면 → 테스트 사용자)를 요청한 뒤 `mimi-seed-auth`를 재시도하세요. 등록 없이 재시도만 반복하면 절대 성공하지 않습니다.

### 3 · 확인하고, 에이전트에게 물어보기

```bash
npx mimi-seed doctor   # 모든 자격증명 + 누락 항목별 정확한 복구 명령
```

**새** Claude Code / Codex 세션을 열고 (위 함정 2번) 물어보세요:

> *"내 앱 출시 준비됐어?"* — 플러그인 설치라면 `/mimi-seed:getting-started` 로 안내형 첫 투어도 가능합니다. (슬래시 접두어는 서버 등록 이름을 따릅니다 — bare 등록이면 `/mimi-seed-local:getting-started`, Remote MCP에는 프롬프트가 없습니다.)

### 선택 기능인 Godot 모바일 빌드

서명 정보 준비, 빌드 번호 설정, 실패 시 재시도 방법은 [Godot 모바일 빌드 가이드](docs/user-guide/godot-mobile.ko.md)를 참고하세요.

저장소 루트에 Godot 4.5 이상 표준판 프로젝트가 있다면 `mimi-seed init --local --godot-actions 4.6.2`의 버전을 사용 중인 안정판에 맞춰 실행하세요. C# 프로젝트는 지원하지 않습니다. [수동 워크플로](packages/cli/templates/godot.yml)를 검토하고 상단 안내에 따라 서명 비밀값과 앱 식별자를 설정한 뒤 기본 브랜치에 반영하세요. 서명 키를 사용하는 코드와 워크플로는 신뢰하는 관리자만 변경할 수 있게 관리하세요.

**Actions → Godot mobile → Run workflow**에서 실행하거나 GitHub CLI(`gh`)에 로그인한 뒤 프로젝트 루트에서 다음 명령을 사용하세요. Codex와 Claude Code 모두 같은 명령을 사용할 수 있습니다.

```sh
mimi-seed build doctor --upload
mimi-seed build --platform all
mimi-seed build --platform android --upload
mimi-seed build --platform ios --upload
```

점검 명령은 워크플로 내용과 저장소의 Secret 이름을 확인합니다. 빌드를 요청하면 GitHub가 제공하는 경우 실행 링크를 출력합니다. Actions에서 완료 여부를 확인하고 3일 이내에 서명된 AAB·IPA를 다운로드하세요. 업로드를 명시적으로 선택하면 Play 내부 테스트 또는 TestFlight 처리 단계로 전송합니다. 첫 업로드 전에 `BUILD_NUMBER_BASE`에 기존 빌드 번호 중 가장 큰 값을 설정하세요. 실패 시 스토어 상태를 확인한 뒤 재시도하세요. 새로 실행을 요청하면 실행 번호가 증가합니다. 자체 워크플로에서는 템플릿의 실행 입력을 유지하고 상단의 `# mimi-seed:` 네 줄에 필요한 Secret 이름을 지정하세요. 자세한 사용법은 `mimi-seed build --help`에서 확인할 수 있습니다.

### CLI 빠른 참조

| 명령어 | 설명 |
|--------|------|
| `mimi-seed init` | 프로젝트 연결 (PAT 발급 + 앱 자동 등록) |
| `mimi-seed build` | 수동 모바일 빌드 점검·실행 및 선택적 테스트 업로드 |
| `mimi-seed setup` | **가진 계정을 한 번에 연결 (안내형)** — 뭐가 빠졌는지, 각 토큰을 어디서 받는지 알려줌 |
| `mimi-seed lang` | CLI 출력 언어 (`ko` / `en`) |
| `mimi-seed status` | 연결 상태 + 앱 목록 |
| `mimi-seed auth` | 자격증명 개별 인증 — `login` / `appstore` / `playstore` / `jenkins` / `ci` / … |
| `mimi-seed firebase` | Firebase 앱 생성 · config 다운로드 · GA4 링크 |
| `mimi-seed admob` | AdMob 계정 · 앱 · 광고 단위 조회 및 생성 |
| `mimi-seed ga4` | GA4 property · data stream 조회 및 생성 |
| `mimi-seed doctor` | 환경 진단 (토큰 · Git · 앱 · CI) |
| `mimi-seed check` | 출시 전 Readiness 점검 (점수 + 블로커) |
| `mimi-seed notes` | AI 릴리즈 노트 (git log → 3 톤 → 다국어 → 적용) |
| `mimi-seed review` | AI 리뷰 답변 초안 + Play Store 게시 |
| `mimi-seed sync` | [스토어 문구·이미지와 모바일 서비스 설정을 Git에서 관리](docs/sync.ko.md) |
| `mimi-seed deploy` | 출시 파이프라인 전체 (CI 빌드 → 릴리즈 노트 → 스토어) |
| `mimi-seed mcp` | Claude Code / Codex MCP 등록 — 안내 출력 또는 설정 파일 기록 |
| `mimi-seed restart` | 등록된 MCP 서버 프로세스 재시작 |
| `mimi-seed logout` | 로컬 설정 삭제 |

---

## 뭘 할 수 있나요?

### 출시 준비도 점검

출시 전 Play Store · App Store 체크리스트를 자동으로 검사합니다.

```
"내 앱 출시 전에 뭐가 빠졌어?"
```

- 리스팅 완성도 (제목, 설명, 키워드)
- 스크린샷 디바이스 커버리지
- 빌드 존재 여부 (내부 트랙 / TestFlight)
- 개인정보처리방침, What's New

---

### AI 릴리즈 노트

git 커밋 내역 → 사용자 친화적 릴리즈 노트 → 스토어 자동 적용.

```
"v2.1.0 이후 커밋으로 한국어/영어 릴리즈 노트 쓰고 Play Store에 올려줘"
```

- 간결 / 상세 / 마케팅 3가지 톤
- 다국어 동시 생성 (ko · en-US · ja · zh-TW …)
- 생성 → 검토 → 적용 원스텝

---

### AI 리뷰 답변

```
"별점 2짜리 이 리뷰에 공감 톤으로 답변 써줘"
```

`friendly` · `professional` · `empathetic` · `brief` 4가지 톤.  
생성 후 `playstore_reply_review`로 게시 — 첫 호출(`confirm` 없음)은 dry-run preview 만 돌려주고, `confirm: true` 로 다시 호출해야 실제로 게시된다.

> 생성 답변은 초안입니다. 게시 전 반드시 검토하세요.

---

### 스크린샷 규격 검증

업로드 전에 스토어 규격과 비교합니다.

```
"이 파일들이 iPhone 6.9인치 규격에 맞는지 봐줘"
```

iOS: `APP_IPHONE_69` · `APP_IPHONE_67` · `APP_IPAD_PRO_3GEN_129`  
Android: `phoneScreenshots` · `sevenInchScreenshots` · `featureGraphic`

---

### Firebase · AdMob 자동화

```
"my-app 프로젝트에 Android/iOS 앱 추가하고 config 파일 둘 다 내려줘"
"배너 광고 단위 만들어줘"
"오늘 AdMob 수익 얼마야?"
```

---

### 서비스 계정 end-to-end

서버가 Play Store 영수증을 검증하려면 서비스 계정 JSON이 필요합니다.

```
"my-project에 play-verifier 서비스 계정 만들고 JSON 키 발급해줘"
```

IAM 계정 생성 → 키 발급 → Play Console 권한 안내까지 단계별로 진행합니다.

---

### 배포

[팀 콘솔 없이 기존 CI와 스토어 연결하기](docs/user-guide/deploy.ko.md)에서 버전별 공지와 이미지 준비 방법을 확인한다. 팀 콘솔 연결은 선택 사항이다.

```bash
npx mimi-seed deploy --local --ci jenkins --version-code 142 --dry-run
npx mimi-seed deploy --platform ios --release 1.2.0 --skip-build  # 스토어 자료 미리보기
```

빌드 번호는 직접 지정하거나 버전별 자료에서 읽는다. `.mimi-seed.json`에 `release.versionCode`가 있으면 deploy가 git에서 번호를 올려
push하고 CI에 `VERSION_CODE`로 넘긴다 ([빌드와 CI](docs/user-guide/build-ci.ko.md#빌드-번호를-deploy가-관리하게-하기)).

**Jenkins · GitHub Actions · GitLab CI** 지원 (자동 감지, `--ci`로 강제 선택 가능).

---

### 팀 공유 BigQuery (Remote MCP)

자체 운영 콘솔이 있는 팀에서만 사용할 수 있습니다. 아래 명령을 실행할 셸에서 `MIMI_SEED_WEB_BASE`를 팀 콘솔의 HTTPS 주소로 설정하세요.

팀 전체에 읽기 전용 BigQuery 접근(GA4 export 분석 등)을 **하나의 공유 서비스 계정**으로 제공합니다 —
머신마다 키 파일이 필요 없고, 개인 토큰을 죽이는 Google Workspace 재인증 정책(`invalid_rapt`)의
영향도 받지 않습니다.

워크스페이스 **owner/admin** 이 서비스 계정을 한 번만 등록합니다(암호화·워크스페이스 범위):

```
"워크스페이스에 BigQuery 서비스 계정 등록해줘"
→ register_integration(provider="bigquery", key="serviceAccountJson", value=<SA 키 JSON>)
→ register_integration(provider="bigquery", key="projectId",          value="my-gcp-project")
```

그러면 각 멤버(`/workspace/members` 에서 초대 → `/workspace/api-tokens` 에서 PAT 발급)는
**Remote MCP** 를 연결해 로컬 키 없이 조회합니다:

```bash
claude mcp add --transport http mimi-seed "${MIMI_SEED_WEB_BASE}/api/mcp" \
  --header "Authorization: Bearer <PAT>"
```

```
"BigQuery 데이터셋 목록"                          # bigquery_list_datasets
"SELECT COUNT(*) FROM `proj.ga4.events_*` WHERE ... 실행"   # bigquery_run_query (SELECT/WITH 전용)
```

멤버는 SA로 **읽기 쿼리만** 가능하고 **키 원본은 다시 꺼내볼 수 없습니다**(어떤 도구도 시크릿 값을
반환하지 않음), 쓰기 문(statement)은 차단됩니다. 권장 IAM 역할:
`roles/bigquery.jobUser` + `roles/bigquery.dataViewer`.

> Local MCP에도 `bigquery_*` 도구가 있지만, 그건 **자기** `~/.mimi-seed` 키/OAuth로
> 인증합니다 — *공유* SA는 **Remote** 엔드포인트에 있습니다.

---

### 프로젝트 매니페스트 — 팀원별 셋업 안내

저장소 루트에 **`.mimi-seed.json`** 을 두고 이 프로젝트가 필요로 하는 서비스를 선언하세요.
`mimi_seed_status`(MCP)와 `mimi-seed doctor`(CLI)가 이 파일을 읽어, 범용 스캔 대신
**팀원별로 무엇이 빠졌는지 + 정확한 셋업 명령**을 알려줍니다.

```json
{
  "project": "my-app",
  "socialProfiles": {
    "instagram": "my-app",
    "threads": "my-app"
  },
  "services": {
    "oauth":     { "required": true },
    "bigquery":  { "required": true, "projectId": "my-gcp-project", "dataset": "analytics_123",
                   "workspaceProvider": "bigquery" },
    "playstore": { "required": true, "packageName": "com.example.app" },
    "appstore":  { "required": true, "keyId": "ABC123", "issuerId": "..." },
    "jenkins":   { "required": false, "url": "https://jenkins.example.io" }
  }
}
```

`socialProfiles`는 `~/.mimi-seed/social-profiles/<profile>.json`에 저장된 로컬 자격증명을 선택합니다.
하나의 프로필 파일에 `instagram`과 `threads` 설정을 함께 둘 수 있고, 프로젝트마다 각 플랫폼을 서로
다른 프로필에 매핑할 수도 있습니다. 매핑이 없으면 기존 `~/.mimi-seed/instagram.json`과
`threads.json`을 그대로 기본값으로 사용합니다. 이름 있는 프로필은
`mimi-seed auth instagram --profile my-app`, `mimi-seed auth threads --profile my-app`으로 생성하거나
갱신합니다.

저장소를 clone 한 팀원은 `mimi-seed doctor` 를 돌리거나(또는 에이전트에게 "나 뭐 빠졌어?" 라고
물으면) ❌ 항목만 따라가면 됩니다. `bigquery` 는 서비스 계정 **또는** OAuth fallback 존재 여부를
정직하게 보고합니다.

---

## 슬래시 커맨드 (MCP Prompts)

MCP 클라이언트(Claude Code, Codex 등)에서 슬래시 커맨드로 바로 노출됩니다.

| 커맨드 | 설명 |
|--------|------|
| `/mimi-seed:getting-started` | 처음 사용자 온보딩 — 연결 스캔 → 능력 투어 → 첫 읽기 전용 액션 |
| `/mimi-seed:deploy` | 블로커 점검 → 릴리즈 노트 생성 → 스토어 적용 |
| `/mimi-seed:health` | 인증 상태 + 출시 준비도 요약 |
| `/mimi-seed:review-inbox` | 미답변 리뷰 조회 → AI 답변 초안 |

MCP Resources: `mimi-seed://auth/status` (토큰 상태) · `mimi-seed://agent/guide` ([에이전트 가이드](docs/agent-guide.md) 전문을 MCP로 서빙) · `mimi-seed://tools/catalog` (도메인별 전체 도구 목록 + 필요 자격증명).

---

## 스킬 & 에이전트 가이드

Claude Code / Codex 플러그인은 [`skills/`](skills/)의 스킬을 함께 로드합니다.

| 스킬 | 용도 |
|------|------|
| `mimi-seed` | 범용 진입 — 상태 점검 → 준비도 → 릴리즈 노트 → 스토어 적용 |
| `mimi-seed-onboarding` | 처음 사용 — 설치 확인 → 뭘 할 수 있는지 → 최소 자격증명 → 첫 안전한 액션 |
| `playstore-publish` | Play Store 등록정보, 이미지, 릴리즈 노트, 트랙 출시/승격 |
| `onestore-console` | 로그인된 ONEconsole 브라우저에서 APK 업로드, 상품정보 수정, 사전예약, 검증 요청 |
| `appstore-publish` | App Store Connect What's New + 스크린샷 |
| `deploy` | CI 빌드 → 블로커 점검 → 노트 → 스토어 적용 end-to-end |
| `video-create-publish` | story/쇼츠 제작 → 타이포·크롭 검수 → 렌더 검증 → YouTube 게시 파일 준비 |
| [`game-intro-short`](skills/game-intro-short/SKILL.md) | 실제 플레이와 확인된 결과를 담은 게임 쇼츠 제작. 게임 화면, 자막, 내레이션 현지화 |
| `mimi-seed-install` | git 체크아웃을 소스에서 설치·등록 — 기여자 / 미배포 코드 |
| `mimi-seed-update` | 서버·스킬·CLI를 최신으로 올리고 **실제 돌고 있는 버전**까지 검증 |

에이전트를 직접 붙인다면 **[`docs/agent-guide.md`](docs/agent-guide.md)** 를 먼저 보세요. 도구 로딩 방식(deferred-tool / `ToolSearch select:`), 호출 순서, 인증 모델, 비가역 작업 안전수칙이 정리되어 있습니다.

SDK에 기여한다면 **도메인 온톨로지** [`docs/domain/`](docs/domain/)가 아키텍처, 전체 도구 카탈로그, 인증/credential 모델, 알려진 함정을 설명합니다. 시작점은 [`docs/domain/_index.md`](docs/domain/_index.md)입니다.

---

<!-- generated:readme-tools-heading:start — from tool-manifest.json + scripts/docs-spec.mjs; edit those, then npm run plugin:sync -->
## 도구 목록 (Local MCP · 150+ 개 · 28개 영역)
<!-- generated:readme-tools-heading:end -->

> 아래 도구는 **Local MCP** — 로컬 Google OAuth — 로 동작합니다. Remote MCP는 더 작은 읽기/진단 subset과 App Store IAP 심사 노트/스크린샷 쓰기를 노출합니다. 항상 최신 카탈로그: [`docs/domain/tool-catalog.md`](docs/domain/tool-catalog.md).

<!-- generated:readme-tools-table:start — from tool-manifest.json + scripts/docs-spec.mjs; edit those, then npm run plugin:sync -->
| 영역 | 도구 수 | 주요 도구 |
|------|---------|-----------|
| **App Store Connect** | 64 | `appstore_submit_for_review` · `appstore_get_weekly_insight` · `appstore_update_product_review_note` · `appstore_upload_product_review_screenshot` |
| **Google Play** | 41 | `playstore_submit_release` · `playstore_promote_release` · `playstore_replace_images` · `playstore_reply_review` · `playstore_verify_service_account` |
| **원스토어** | 14 | `onestore_verify_credentials` · `onestore_get_purchase` · `onestore_acknowledge_purchase` · `onestore_list_voided_purchases` |
| **Firebase** | 21 | `firebase_create_project` · `firebase_get_remote_config_overview` · `firebase_get_android_config` · `firebase_create_ios_app` |
| **AdMob** | 7 | `admob_list_apps` · `admob_create_ad_unit` · `admob_get_today_earnings` · `admob_get_report` |
| **CI (GitHub Actions / GitLab)** | 6 | `ci_trigger_build` · `ci_get_build_status` · `ci_list_workflows` · `ci_cancel_build` |
| **Jenkins (크리덴셜 + 잡 + 빌드)** | 13 | `jenkins_create_credential` · `jenkins_upload_keystore` · `jenkins_create_job` · `jenkins_update_job` · `jenkins_trigger_build` |
| **GA4 (Google Analytics 4)** | 8 | `ga4_create_property` · `ga4_create_data_stream` · `ga4_plan_bigquery_link` · `ga4_create_bigquery_link` · `ga4_run_report` |
| **Search Console** | 6 | `gsc_inspect_url` · `gsc_search_analytics` · `gsc_submit_sitemap` |
| **네이버 서치어드바이저** | 2 | `naver_check_page` · `naver_indexnow_submit` |
| **App Store 공개 데이터 (경쟁 앱)** | 5 | `market_search_apps` · `market_lookup_app` · `market_list_reviews` · `market_watch_app` · `market_save_baseline` |
| **Google Ads** | 6 | `googleads_list_campaigns` · `googleads_get_uac_report` · `googleads_get_campaign_report` |
| **Facebook** | 6 | `facebook_post_photo` · `facebook_post_multi_photo` · `facebook_list_pages` |
| **Google Cloud IAM** | 5 | `iam_create_service_account` · `iam_create_key` · `iam_add_iam_policy_binding` |
| **BigQuery** | 5 | `bigquery_run_query` · `bigquery_list_datasets` · `bigquery_get_table_schema` |
| **Mimi Game** | 3 | `game_get_player` · `game_send_mail` · `game_grant_reward` |
| **Google Drive** | 8 | `drive_upload_file` · `drive_update_file_content` · `drive_create_folder` · `drive_list_files` |
| **GCP Billing** | 4 | `gcp_get_billing_info` · `gcp_list_billing_projects` · `gcp_list_budgets` · `gcp_create_budget` |
| **Threads** | 7 | `threads_post` · `threads_post_video` · `threads_post_carousel` · `threads_refresh_token` |
| **TikTok Business** | 7 | `tiktok_business_plan_video_post` · `tiktok_business_publish_video` · `tiktok_business_get_publish_status` |
| **소셜 통합 게시** | 1 | `social_publish` |
| **소셜 연결/진단** | 1 | `social_status` |
| **출시 점검** | 5 | `playstore_check_submission_risks` · `appstore_check_submission_risks` · `android_check_billing_compliance` · `screenshot_validate` · `release_status` |
| **Instagram** | 5 | `instagram_post_image` · `instagram_post_carousel` · `instagram_save_config` |
| **Android 서명** | 3 | `android_signing_setup` · `android_generate_keystore` · `jenkins_upload_playstore_sa` |
| **인증 / 연결 진단** | 5 | `mimi_seed_status` · `mimi_seed_auth_start` · `mimi_seed_auth_status` · `mimi_seed_remote_sync_credentials` |
| **AI (Claude)** | 2 | `generate_release_notes_from_commits` · `generate_review_reply` |
| **영상 제작** | 15 | `video_plan_from_story` · `video_render` |
<!-- generated:readme-tools-table:end -->

전체 카탈로그 → [`docs/domain/tool-catalog.md`](docs/domain/tool-catalog.md) · 소스 → [packages/mcp-server](packages/mcp-server)

---

## CI/CD 연동

태그 push 시 릴리즈 노트 자동 생성 + 적용:

```yaml
- name: 릴리즈 노트 생성 및 적용
  env:
    MIMI_SEED_WEB_BASE: ${{ vars.MIMI_SEED_WEB_BASE }}
    MIMI_SEED_TOKEN: ${{ secrets.MIMI_SEED_TOKEN }}
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
  run: |
    npx mimi-seed notes --apply --no-interactive --locale ko,en-US
    npx mimi-seed check --fail-on-blocker
```

자체 운영 콘솔에서 PAT를 발급하고 콘솔 주소를 `MIMI_SEED_WEB_BASE` 저장소 변수로 등록하세요.

---

## 패키지

| 패키지 | 설명 |
|--------|------|
| [`mimi-seed`](packages/cli) | CLI — `npx mimi-seed init`으로 프로젝트 연결 |
| [`@yoonion/mimi-seed-mcp`](packages/mcp-server) | Local MCP — Google OAuth 기반 150+ 도구 직접 실행 |

로컬 MCP 패키지는 `googleapis` 메타 패키지 대신, 실제로 호출하는 16개의 `@googleapis/*` 클라이언트만 의존하며 처음 쓸 때 로드합니다. `@anthropic-ai/sdk` 는 두 패키지 모두 선택적 의존성이고, AI 릴리즈 노트·리뷰 답글·영상 스토리보드를 생성할 때만 로드됩니다. 기본 `npm install` 에는 SDK가 포함됩니다.

AI가 필요 없는 설치(`mimi-seed check`, `--version`, Anthropic을 호출하지 않는 MCP 도구)를 더 얇게 하려면:

```bash
npm install mimi-seed --omit=optional
npm install @yoonion/mimi-seed-mcp --omit=optional
```

측정한 프로덕션 설치 크기(배포 tarball을 `npm install --omit=dev`로 설치): CLI는 기본 약 33 MB, `--omit=optional` 이면 약 0.9 MB. MCP는 기본 약 99 MB, `--omit=optional` 이면 약 68 MB (Google 클라이언트는 그대로 남습니다).

얇게 설치한 뒤 AI 기능을 쓰려면 같은 프로젝트에서 `npm install --include=optional` 을 실행하고 `ANTHROPIC_API_KEY` 를 설정하세요.

---

## 환경변수

| 변수 | 설명 |
|------|------|
| `MIMI_SEED_TOKEN` | PAT — CLI / CI 무인증 모드 |
| `MIMI_SEED_WEB_BASE` | 자체 운영 콘솔의 HTTPS 주소 (원격 기능을 사용할 때 지정) |
| `ANTHROPIC_API_KEY` | AI 릴리즈 노트·리뷰 답변 활성화 (선택) |
| `PEXELS_API_KEY` | `video_search_stock_assets`의 라이선스 스톡 영상 검색 (선택) |
| `OPENAI_API_KEY` | `video_generate_image`의 장면 이미지 생성 (선택) |
| `ELEVENLABS_API_KEY` | `video_generate_narration`의 내레이션 음성 생성 (선택) |
| `FAL_KEY` | `video_generate_clip`의 AI 영상 클립 생성 (선택) |
| `MIMI_SEED_FFMPEG_PATH`<br>`MIMI_SEED_FFPROBE_PATH` | FFmpeg/ffprobe가 `PATH`에 없을 때 지정하는 선택적 절대경로 |
| `MIMI_SEED_LANG` | CLI 출력 언어 강제 (`ko` / `en`) — `~/.mimi-seed/settings.json` 보다 우선. 둘 다 없으면 한국어 시스템 로캘은 한국어, 그 외 로캘은 영어 |
| `MIMI_SEED_TOOLSETS`<br>`MIMI_SEED_TOOLSETS_EXCLUDE` | 로컬 MCP 전용: 노출할 도구 영역만 고른다 (`playstore,appstore` 같은 도메인 키 쉼표 구분, 또는 그룹 `store` · `google` · `search` · `media` · `build` · `all`). 미지정 = 전체. 서버마다 자기 도메인만 거른다 (소셜 서버: `facebook` · `instagram` · `threads` · `tiktok` · `crosspost`). `auth`·`checks` 는 항상 켜지고, 모르는 키는 경고 후 무시. 도구 lazy-load 가 없는 클라이언트에서 도구 목록을 줄일 때 쓴다 ([에이전트 가이드](docs/agent-guide.md#server-configuration--limiting-the-tool-surface-mimi_seed_toolsets)) |
| `MIMI_SEED_APPROVAL` | 로컬 MCP 전용: 확정된 쓰기 작업의 승인 방식. `auto`(기본)는 MCP elicitation 을 지원하는 클라이언트에서 승인 대화상자를 띄우고, 그 외에는 에이전트의 `confirm` 만으로 실행한다. `required` 는 대화상자를 못 띄우는 클라이언트에서 거부하고(알 수 없는 값도 `required`), `telegram` 은 대화상자 대신 텔레그램으로 사용자에게 묻는다 — 봇·헤드리스 에이전트용(`MIMI_SEED_APPROVAL_TELEGRAM_*`). `off` 는 묻지 않는다(무인 실행 전용) ([팀 보안](docs/user-guide/team-security.ko.md#에이전트-작업-승인)) |
| `MIMI_SEED_GOOGLE_CLIENT_ID`<br>`MIMI_SEED_GOOGLE_CLIENT_SECRET` | 최초 Google 로그인에 사용할 데스크톱 앱 OAuth 클라이언트. 재로그인 시 저장된 설정을 재사용합니다. ([문제 해결](docs/troubleshooting.ko.md#config-fetch-failed)) |

---

## 레거시 호환성

Preseed 시절(`~/.preseed/`) 데이터는 자동으로 이어받습니다.

- `~/.preseed/tokens.json` 있으면 읽음 (재인증 불필요)
- 환경변수 `PRESEED_GOOGLE_CLIENT_ID` / `PRESEED_GOOGLE_CLIENT_SECRET` 계속 인식

---

## 라이선스

[PolyForm Noncommercial License 1.0.0](LICENSE) — 비상업적 사용만 허용.

상업적 이용 문의: [turbo08@gmail.com](mailto:turbo08@gmail.com)

[Required Notice](LICENSE)
