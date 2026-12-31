// `mimi-seed <command> --help` 와 맨 `mimi-seed` 가 출력하는 사용법 — 명령별 플래그의 SSOT.
//
// 명령을 추가하면 여기 두 곳(`usage.<command>`, `help` 의 한 줄 요약)과 index.ts 의 `switch`
// case 를 함께 고친다 (docs/domain/recipes.md §3). auth 는 auth.ts 가 자체 상세 help 를 가진다.
// kleur 가 섞여 있지만 언어별로 모듈 로드 시점에 한 번 만들어 두면 되므로 그대로 둔다.

import kleur from "kleur";
import { catalog } from "./i18n.js";

const M = catalog(
  {
    // 명령별 상세 사용법 (SSOT). `mimi-seed <command> --help` 와 overview 가 공유.
    usage: {
      telemetry: "mimi-seed telemetry on|off|status — 선택적 CLI·MCP 사용량 측정. 기본 꺼짐. 설치 ID와 실행 종류로 재사용을 집계하며 MCP 도구 이름·인자·응답은 제외합니다. 동의하면 mimi-seed.oddbout.com 또는 지정한 팀 콘솔로 실행 이벤트를 보냅니다. 개인정보 안내: https://mimi-seed.oddbout.com/privacy/sdk-usage/ . MIMI_SEED_TELEMETRY=0은 항상 전송을 끕니다.",
      build: `mimi-seed build [doctor] --platform android|ios|all [--upload] [--workflow 파일.yml]
  doctor   기본 브랜치 워크플로와 GitHub Secret 이름만 점검 (플랫폼 기본값 all)
  --upload   테스트 업로드도 요청 (기본 템플릿은 Play 내부 테스트와 TestFlight)
  --workflow   프로젝트의 수동 워크플로 선택 (기본 mimi-seed-godot.yml)
  로그인한 gh CLI가 필요합니다. 기본 브랜치에서 실행하며 완료 여부는 Actions에서 확인하세요.`,
      init: `${kleur.bold("mimi-seed init")} — 현재 프로젝트를 Mimi Seed에 연결

앱 자동 감지(Expo/Gradle/Info.plist/pbxproj) (MIMI_SEED_WEB_BASE를 지정한 경우에만 원격 연결)
+ .claude/mimi-seed.md, AGENTS.md, docs/releases.json 생성/확인.

옵션:
  --local   자체 운영 콘솔이 설정돼 있어도 로컬 프로젝트만 초기화
  --godot-actions <버전>   Godot 4.5 이상 표준판(예: 4.5.1) Android/iOS 수동 빌드 워크플로 생성`,
      setup: `${kleur.bold("mimi-seed setup")} — 가진 계정을 한 번에 연결 (안내형 마법사)

연결 상태를 먼저 보여주고, 아직 연결되지 않은 것만 순서대로 물어본다.
각 항목에서 [?] 를 누르면 "그 토큰을 어디서 어떻게 발급받는지"를 알려준다.
이미 연결된 항목은 건너뛰므로, 중간에 그만두고 나중에 다시 실행해도 된다.

옵션:
  --only <ids>        지정한 자격증명만 (쉼표 구분: oauth,appstore,jenkins …)
  --reconnect <ids>   이미 연결돼 있어도 다시 설정
  --platform android,ios   플랫폼 강제 지정 (기본: 프로젝트에서 자동 감지)
  --yes, -y           아무것도 묻지 않고 상태표만 출력
  --non-interactive   위와 동일 (CI 용)
  --fail-on-missing   필수 자격증명이 없으면 exit 1 (CI 게이트)

${kleur.dim("비TTY / CI 환경에서는 프롬프트 없이 상태표만 출력한다.")}`,
      credentials: `${kleur.bold("mimi-seed credentials")} — 저장된 자격증명(~/.mimi-seed) 암호화

  mimi-seed credentials status                    저장 모드, 키 저장소, 파일별 상태(암호화 · 평문 · 잠김)
  mimi-seed credentials mode <file|keychain|auto> file: 평문(기본) · keychain: 항상 암호화 · auto: 가능하면 암호화
  mimi-seed credentials encrypt                   지금 있는 평문 자격증명을 암호화 (암호화 모드에서)
  mimi-seed credentials decrypt                   암호화된 자격증명을 평문으로 되돌림 (mode file 다음에)

  --force   mode 를 켜거나 encrypt 할 때, 옛 버전으로 고정된 MCP 서버 등록이 있어도 진행

${kleur.dim("키는 OS 키 저장소(macOS 키체인 · Windows DPAPI · Linux Secret Service)에 둡니다. 환경변수 MIMI_SEED_CREDENTIAL_STORE 가 settings.json 보다 우선합니다.")}
${kleur.dim("한 번 암호화한 컴퓨터는 mode file 을 명시하기 전까지 평문으로 내려가지 않습니다. 키를 잃으면(키체인 초기화 등) 각 서비스에 다시 로그인해야 합니다.")}`,
      lang: `${kleur.bold("mimi-seed lang")} — CLI 출력 언어 (한국어 / English)

  mimi-seed lang        현재 언어 표시
  mimi-seed lang ko     한국어 (기본)
  mimi-seed lang en     English

${kleur.dim("~/.mimi-seed/settings.json 에 저장됩니다. 환경변수 MIMI_SEED_LANG 가 있으면 그게 우선합니다.")}
${kleur.dim("setup 마법사가 첫 실행 때 물어보므로 보통은 직접 칠 일이 없습니다.")}`,
      accounts: "mimi-seed accounts — 로컬 Google 프로필, 계정 및 채널 목록",
      connect: "mimi-seed connect playconsole --profile <id> --package <id> [--as <alias>]\nmimi-seed connect youtube --profile <id> [--as <alias>]\n확인된 로그인 프로필을 현재 프로젝트에 연결합니다.",
      status: "mimi-seed status [--local|--remote] — 프로젝트 계정 점검 또는 원격 등록 앱 목록",
      doctor: `${kleur.bold("mimi-seed doctor")} — 환경 진단 (토큰·Node·Git·프로젝트·CI)

기본은 진단만 하고 exit 0. Mimi Seed 클라우드 토큰은 원격 기능
(MIMI_SEED_WEB_BASE · .mimi-seed-link.json)을 쓸 때만, App Store Connect 는
프로젝트에 iOS 앱이 있을 때만 ✗ 로 본다.

옵션:
  --strict  ✗ 항목이 하나라도 있으면 exit 1 (⚠ 는 실패가 아님) — CI 게이트용
  --json    사람용 출력 대신 진단 결과를 JSON으로 출력 (ok 필드 포함)`,
      logout: `${kleur.bold("mimi-seed logout")} — 로컬 설정(config.json) 삭제. 옵션 없음.`,
      restart: `${kleur.bold("mimi-seed restart")} — MCP 서버 프로세스 재시작 (기본: mimi-seed)

  mimi-seed restart [server-name]`,
      notes: `${kleur.bold("mimi-seed notes")} — 릴리즈 노트 생성 (git log → AI → 마켓 적용)

옵션:
  --from <ref>        시작 커밋/태그 (기본: 최신 태그)
  --to <ref>          끝 커밋 (기본: HEAD)
  --locale ko,en-US   대상 로케일 (쉼표 구분)
  --local             콘솔 연결 없이 초안만 출력
  --apply             팀 콘솔을 통해 Play Store 릴리즈 노트에 바로 적용
  --app <id>          적용할 앱 (없으면 프로젝트 링크, 앱이 하나뿐일 때만 자동 선택)
  --no-interactive    CI 모드 (프롬프트 없음)
  --limit <n>         최대 커밋 수 (기본: 30, 범위가 더 길면 잘렸다고 표시)`,
      check: `${kleur.bold("mimi-seed check")} — 출시 전 Readiness 점검

옵션:
  --app <id>          앱 ID 지정
  --local             로그인 없이 현재 저장소만 검사
  --path <dir>        로컬 검사 대상 경로 (기본: 현재 폴더)
  --json              로컬 검사 결과를 JSON으로 출력
  --fail-on-blocker   블로커 있으면 exit 1 (CI용)`,
      review: `${kleur.bold("mimi-seed review")} — 리뷰 답변 AI 초안 생성 및 Play Store 게시

옵션:
  --text <내용>       리뷰 원문 (미입력 시 대화형 프롬프트)
  --rating <1-5>      별점
  --tone <tone>       friendly / professional / empathetic / brief (기본: friendly)
  --language <코드>   답변 언어 (기본: ko)
  --app-name <이름>   앱 이름 (맥락용)
  --apply             답변을 Play Store에 게시
  --review-id <id>    리뷰 ID (--apply 시 필요)
  --package-name <p>  패키지명 (--apply 시 필요)
  --no-interactive    CI 모드`,
      deploy: `${kleur.bold("mimi-seed deploy")} — 앱 자동 배포 (CI 빌드 → Play Store/App Store)

옵션:
  --platform android|ios       배포 플랫폼 (기본: android)
  --local                      콘솔 연결 무시. 프로젝트 Jenkins 잡 또는 --ci로 빌드 (연결 없는 프로젝트의 기본 경로)
  --remote                     팀 콘솔 사용 (기존 프로젝트 연결 또는 --app으로도 선택)
  --app <id>                   팀 콘솔의 원격 앱 ID
  --release <version>          docs/releases.json의 로컬 버전 선택. --skip-build와 함께 스토어 자료 점검
  --apply-assets <sha256>      점검한 공지·이미지 반영 (--release --skip-build --yes 필요, 정식 출시 제외)
  --version-code <n>           실제 스토어 빌드 번호 (CI 실행 번호 아님). .mimi-seed.json의
                               release.versionCode가 있으면 생략 시 현재 값 + 1을 git에 커밋·push
  --from <ref>                 커밋 범위 시작 (릴리즈 노트용)
  --to <ref>                   커밋 범위 끝 (기본: HEAD)
  --language <코드>            릴리즈 노트 언어 (기본: ko-KR)
  --dry-run                    로컬 계획만 출력 (네트워크·빌드·쓰기 없음)
  --yes, -y                    CI 실행·스토어 배포 명시적 승인 (실행 필수)
  --skip-build                 CI 생략 (로컬 --release, 원격 --version-code)
  --prepare-only              빌드·버전 확인 후 웹 기록을 준비 상태로 두고 제출 중단
  --clear-jenkins <id>        접수 여부 확인 후 --local --ci jenkins --platform 및 --yes로 미확인 기록만 해제
  --plan-id <sha256>          앱 버전이 지정된 Jenkins 배포는 --dry-run의 planId로 승인
  --jenkins-reservation       현재 저장소의 승인 조회 (--upload-run <n>으로 완료 증빙 포함)
  --asset-commit <sha>        iOS Jenkins 계획에 외부 애셋 커밋 고정
  --approve-recovery <n> --yes  원본 업로드의 그룹 재배정 잠금 발급
  --cancel-recovery <id> --yes  미사용 또는 중단이 확인된 복구 잠금 해제
  --recovery-id <id> --recovery-run <n>  예약 조회 시 복구 실행 연결
  --ref <branch>              Jenkins 복구 시 원래 배포 브랜치 지정 (기본 main)
  --watch-jenkins <n|pending> --local --ci jenkins --platform 지정 시 기존 Jenkins 실행만 조회
  --resume <runId>            준비된 배포를 CI 빌드 없이 이어서 제출
  --ci jenkins|github|gitlab   CI 강제 선택 (기본: auto)
  --workflow <file>            GitHub workflow 파일 (예: deploy.yml)
  --ref <branch|tag>           CI 소스 (기본: main, Jenkins는 브랜치만)
  setup-jenkins / setup-github / setup-gitlab   CI 설정 대화형 등록`,
      sync: `mimi-seed sync — 프로젝트 루트의 mimi-sync.json으로 모바일 자료 관리
  mimi-seed sync pull  [--only <id>] [--force]   mimi-sync/로 가져오기. --force는 수정본을 덮어씀
  mimi-seed sync diff  [--only <id>]            원격과 로컬 비교 및 검토용 SHA-256 출력
  mimi-seed sync apply [--only <id>] [--approve <sha256> --yes]
  승인값과 --yes가 모두 있어야 반영합니다. Play 변경은 심사에 제출될 수 있습니다.
  Play, App Store, AdMob, Firebase, GA4 대상 예시는 docs/sync.ko.md 참고.`,
      tools: `${kleur.bold("mimi-seed tools")} — 사용할 서비스 고르기

  mimi-seed tools                   서비스 목록 표시 및 대화형 다중 선택
  mimi-seed tools --select ga4,bigquery    선택한 서비스와 도구 이름을 JSON으로 출력
  mimi-seed tools --server social [--select threads]    소셜 서버(별도 MCP)의 서비스로 같은 일
`,
      mcp: `${kleur.bold("mimi-seed mcp")} — Claude/Codex MCP 연결

서브명령:
  mimi-seed mcp                현재 설정 + 등록 안내
  mimi-seed mcp claude         Claude Code 등록 명령 출력
  mimi-seed mcp codex          Codex 등록 안내
  mimi-seed mcp codex --write  ~/.codex/config.toml에 직접 기록 (⚠ 실제 토큰 평문 저장)`,
    },

    help: `${kleur.bold("mimi-seed")} — Claude Code/Codex에서 앱 출시 운영

${kleur.bold("명령어:")}
  ${kleur.cyan("mimi-seed init")}        현재 프로젝트를 Mimi Seed에 연결
  ${kleur.cyan("mimi-seed build")}       GitHub Actions 모바일 빌드 점검·실행
  ${kleur.cyan("mimi-seed setup")}       가진 계정을 한 번에 연결 (안내형 마법사)
  ${kleur.cyan("mimi-seed lang")}        출력 언어 (ko / en)
  ${kleur.cyan("mimi-seed credentials")} 저장된 자격증명 암호화 (status / mode / encrypt / decrypt)
  ${kleur.cyan("mimi-seed accounts")}    Google 프로필과 채널 목록
  ${kleur.cyan("mimi-seed connect")}     프로젝트에 프로필 연결
  ${kleur.cyan("mimi-seed status")}      프로젝트 계정 또는 원격 연결 상태
  ${kleur.cyan("mimi-seed auth")}        자격증명 개별 인증 (Google / App Store / Play / Jenkins / CI …)
  ${kleur.cyan("mimi-seed firebase")}    Firebase 앱 생성·config 다운로드·GA4 링크
  ${kleur.cyan("mimi-seed admob")}       AdMob 계정·앱·광고단위 조회 및 생성
  ${kleur.cyan("mimi-seed ga4")}         GA4 property·data stream 생성·조회
  ${kleur.cyan("mimi-seed sync")}        스토어 자료와 모바일 서비스 설정 가져오기·비교·반영
  ${kleur.cyan("mimi-seed tools")}       서비스 목록 표시 및 다중 선택
  ${kleur.cyan("mimi-seed doctor")}      환경 진단 (토큰·Git·프로젝트·CI 체크)
  ${kleur.cyan("mimi-seed check")}       출시 전 Readiness 점검
  ${kleur.cyan("mimi-seed telemetry")}   선택적 사용량 측정 설정
  ${kleur.cyan("mimi-seed notes")}       릴리즈 노트 생성 (git log → AI → 마켓 적용)
  ${kleur.cyan("mimi-seed review")}      리뷰 답변 AI 초안 생성 및 Play Store 게시
  ${kleur.cyan("mimi-seed deploy")}      앱 자동 배포 (CI → Play Store/App Store)
  ${kleur.cyan("mimi-seed mcp")}         Claude/Codex MCP 연결 안내 및 Codex 설정 쓰기
  ${kleur.cyan("mimi-seed restart")}     MCP 서버 프로세스 재시작 (기본: mimi-seed)
  ${kleur.cyan("mimi-seed logout")}      로컬 설정 삭제
  ${kleur.cyan("mimi-seed --version")}   설치된 CLI 버전 출력

${kleur.dim("각 명령 상세 옵션:")} ${kleur.cyan("mimi-seed <command> --help")}

${kleur.bold("환경변수:")}
  MIMI_SEED_TOKEN     PAT 토큰 (CI/CD 무인증 모드)
  MIMI_SEED_WEB_BASE  자체 운영 콘솔 주소 (선택)
  ANTHROPIC_API_KEY   AI 노트 생성 활성화 (선택)
  MIMI_SEED_LANG      출력 언어 강제 (ko / en) — settings.json 보다 우선
  MIMI_SEED_GOOGLE_CLIENT_ID / _SECRET
                      최초 연결용 Google 데스크톱 앱 OAuth 클라이언트 (재로그인은 저장된 설정 사용 가능)
`,
  },
  {
    usage: {
      telemetry: "mimi-seed telemetry on|off|status — optional CLI and MCP activity measurement, off by default. A random installation ID and activity category measure repeat use. MCP tool names, arguments and responses are excluded. Opt in to send usage events to mimi-seed.oddbout.com or your configured team console. Privacy: https://mimi-seed.oddbout.com/privacy/sdk-usage/ . MIMI_SEED_TELEMETRY=0 always disables transmission.",
      build: `mimi-seed build [doctor] --platform android|ios|all [--upload] [--workflow file.yml]
  doctor   check the default branch workflow and secret names only (defaults to all)
  --upload   also request test uploads (Play internal and TestFlight in the default template)
  --workflow   select the project's manual workflow (default mimi-seed-godot.yml)
  Requires an authenticated gh CLI. Runs on the default branch. Check completion in Actions.`,
      init: `${kleur.bold("mimi-seed init")} — connect the current project to Mimi Seed

Auto-detects apps (Expo/Gradle/Info.plist/pbxproj) (remote registration only with MIMI_SEED_WEB_BASE)
+ creates/verifies .claude/mimi-seed.md, AGENTS.md, docs/releases.json.

Options:
  --local   scaffold locally even when a team console is configured
  --godot-actions <version>   create a manual Android/iOS workflow for standard Godot 4.5+ (e.g. 4.5.1)`,
      setup: `${kleur.bold("mimi-seed setup")} — connect the accounts you have, in one pass (guided wizard)

Shows the connection status first, then asks only about what is not connected yet.
Press [?] on any item to learn where and how to obtain that token.
Already-connected items are skipped, so you can quit halfway and rerun it later.

Options:
  --only <ids>        only the given credentials (comma-separated: oauth,appstore,jenkins …)
  --reconnect <ids>   set up again even if already connected
  --platform android,ios   force the platforms (default: auto-detected from the project)
  --yes, -y           ask nothing, just print the status table
  --non-interactive   same as above (for CI)
  --fail-on-missing   exit 1 if a required credential is missing (CI gate)

${kleur.dim("In non-TTY / CI environments it prints the status table only, with no prompts.")}`,
      credentials: `${kleur.bold("mimi-seed credentials")} — encrypt the stored credentials (~/.mimi-seed)

  mimi-seed credentials status                    storage mode, key store, and each file's state (encrypted · plaintext · locked)
  mimi-seed credentials mode <file|keychain|auto> file: plaintext (default) · keychain: always encrypt · auto: encrypt when possible
  mimi-seed credentials encrypt                   encrypt the plaintext credentials that exist now (in an encrypting mode)
  mimi-seed credentials decrypt                   turn encrypted credentials back into plaintext (after mode file)

  --force   when turning a mode on or encrypting, proceed even if an MCP server registration is pinned to an old version

${kleur.dim("The key lives in the OS key store (macOS Keychain · Windows DPAPI · Linux Secret Service). MIMI_SEED_CREDENTIAL_STORE wins over settings.json.")}
${kleur.dim("Once a machine has encrypted, it does not go back to plaintext until you set mode file. If the key is lost (a keychain reset, for example), sign in to each service again.")}`,
      lang: `${kleur.bold("mimi-seed lang")} — CLI output language (한국어 / English)

  mimi-seed lang        show current language
  mimi-seed lang ko     한국어 (default)
  mimi-seed lang en     English

${kleur.dim("Stored in ~/.mimi-seed/settings.json. MIMI_SEED_LANG takes precedence when set.")}
${kleur.dim("The setup wizard asks on first run, so you rarely need to type this.")}`,
      accounts: "mimi-seed accounts — list local Google profiles, accounts and channels",
      connect: "mimi-seed connect playconsole --profile <id> --package <id> [--as <alias>]\nmimi-seed connect youtube --profile <id> [--as <alias>]\nBind a verified login to this project.",
      status: "mimi-seed status [--local|--remote] — check project accounts or list remote apps",
      doctor: `${kleur.bold("mimi-seed doctor")} — environment check (token · Node · Git · project · CI)

By default it only reports and exits 0. The Mimi Seed cloud token is only a ✗ when remote features
are configured (MIMI_SEED_WEB_BASE · .mimi-seed-link.json), and App Store Connect
only when the project has an iOS app.

Options:
  --strict  exit 1 if any ✗ check fails (⚠ is not a failure) — for CI gating
  --json    print the diagnosis as JSON instead of the human-readable report (includes ok)`,
      logout: `${kleur.bold("mimi-seed logout")} — delete the local config (config.json). No options.`,
      restart: `${kleur.bold("mimi-seed restart")} — restart the MCP server process (default: mimi-seed)

  mimi-seed restart [server-name]`,
      notes: `${kleur.bold("mimi-seed notes")} — generate release notes (git log → AI → push to stores)

Options:
  --from <ref>        start commit/tag (default: latest tag)
  --to <ref>          end commit (default: HEAD)
  --locale ko,en-US   target locales (comma-separated)
  --local             print drafts without connecting to a team console
  --apply             push Play Store release notes through the team console
  --app <id>          app to apply to (else the project link; auto-picked only when one app is registered)
  --no-interactive    CI mode (no prompts)
  --limit <n>         max commits (default: 30; the output says when the range was longer)`,
      check: `${kleur.bold("mimi-seed check")} — pre-release readiness check

Options:
  --app <id>          app ID
  --local             inspect the current repository without signing in
  --path <dir>        local project path (default: current directory)
  --json              print the local report as JSON
  --fail-on-blocker   exit 1 if a blocker is found (for CI)`,
      review: `${kleur.bold("mimi-seed review")} — draft a review reply with AI and post it to the Play Store

Options:
  --text <content>    the review text (interactive prompt if omitted)
  --rating <1-5>      star rating
  --tone <tone>       friendly / professional / empathetic / brief (default: friendly)
  --language <code>   reply language (default: ko)
  --app-name <name>   app name (for context)
  --apply             post the reply to the Play Store
  --review-id <id>    review ID (required with --apply)
  --package-name <p>  package name (required with --apply)
  --no-interactive    CI mode`,
      deploy: `${kleur.bold("mimi-seed deploy")} — automated app release (CI build → Play Store/App Store)

Options:
  --platform android|ios       target platform (default: android)
  --local                      ignore console links. Build with the project Jenkins job or --ci (default for unlinked projects)
  --remote                     use team console (also selected by a project link or --app)
  --app <id>                   remote console app ID
  --release <version>          local docs/releases.json version. Add --skip-build to preview store assets
  --apply-assets <sha256>      apply reviewed notes/images with --release --skip-build --yes, no production release
  --version-code <n>           actual store build number (not a CI run ID). With
                               release.versionCode in .mimi-seed.json, defaults to current + 1,
                               committed and pushed to git before CI
  --from <ref>                 commit range start (for release notes)
  --to <ref>                   commit range end (default: HEAD)
  --language <code>            release notes language (default: ko-KR)
  --dry-run                    print a local plan (no network, builds or writes)
  --yes, -y                    explicitly approve CI and store release (required)
  --skip-build                 skip CI (local --release, remote --version-code)
  --prepare-only              stop after build/version verification with a ready web record
  --clear-jenkins <id>        release a reviewed record with --local --ci jenkins --platform and --yes
  --plan-id <sha256>          approve the --dry-run planId for versioned Jenkins deployments
  --jenkins-reservation       read the approval, include completed proof with --upload-run <n>
  --asset-commit <sha>        pin an external asset commit in an iOS Jenkins plan
  --approve-recovery <n> --yes  reserve one group reassignment for upload n
  --cancel-recovery <id> --yes  revoke an unused or stopped recovery
  --recovery-id <id> --recovery-run <n>  bind the reservation lookup to this recovery run
  --ref <branch>              use the original Jenkins release branch for recovery (default main)
  --watch-jenkins <n|pending> watch an existing run with --local --ci jenkins --platform
  --resume <runId>            submit a ready deployment without rebuilding
  --ci jenkins|github|gitlab   force the CI provider (default: auto)
  --workflow <file>            GitHub workflow file (e.g. deploy.yml)
  --ref <branch|tag>           CI source (default: main; Jenkins: branches only)
  setup-jenkins / setup-github / setup-gitlab   interactive CI setup`,
      sync: `mimi-seed sync — manage mobile assets using mimi-sync.json in the project root
  mimi-seed sync pull  [--only <id>] [--force]   fetch into mimi-sync/. --force overwrites edits
  mimi-seed sync diff  [--only <id>]            compare remote and local, print review SHA-256
  mimi-seed sync apply [--only <id>] [--approve <sha256> --yes]
  Writes require both approval and --yes. Play changes may be sent for review.
  See docs/sync.md for Play, App Store, AdMob, Firebase and GA4 examples.`,
      tools: `${kleur.bold("mimi-seed tools")} — choose services for your task

  mimi-seed tools                   show the menu and choose multiple services interactively
  mimi-seed tools --select ga4,bigquery    print the selected services and tool names as JSON
  mimi-seed tools --server social [--select threads]    the same for the social server (a separate MCP server)
`,
      mcp: `${kleur.bold("mimi-seed mcp")} — Claude/Codex MCP connection

Subcommands:
  mimi-seed mcp                current config + setup instructions
  mimi-seed mcp claude         print the Claude Code registration command
  mimi-seed mcp codex          Codex setup instructions
  mimi-seed mcp codex --write  write straight into ~/.codex/config.toml (⚠ stores the real token in plain text)`,
    },

    help: `${kleur.bold("mimi-seed")} — app release ops from Claude Code/Codex

${kleur.bold("Commands:")}
  ${kleur.cyan("mimi-seed init")}        connect the current project to Mimi Seed
  ${kleur.cyan("mimi-seed build")}       check or trigger GitHub Actions mobile builds
  ${kleur.cyan("mimi-seed setup")}       connect the accounts you have, in one pass (guided wizard)
  ${kleur.cyan("mimi-seed lang")}        output language (ko / en)
  ${kleur.cyan("mimi-seed credentials")} encrypt the stored credentials (status / mode / encrypt / decrypt)
  ${kleur.cyan("mimi-seed accounts")}    list Google profiles and channels
  ${kleur.cyan("mimi-seed connect")}     bind a profile to this project
  ${kleur.cyan("mimi-seed status")}      project accounts or remote connection status
  ${kleur.cyan("mimi-seed auth")}        connect credentials one by one (Google / App Store / Play / Jenkins / CI …)
  ${kleur.cyan("mimi-seed firebase")}    create Firebase apps, download configs, link GA4
  ${kleur.cyan("mimi-seed admob")}       list and create AdMob accounts, apps, ad units
  ${kleur.cyan("mimi-seed ga4")}         create and list GA4 properties and data streams
  ${kleur.cyan("mimi-seed sync")}        pull, compare and apply store assets and mobile settings
  ${kleur.cyan("mimi-seed tools")}       list and select multiple services
  ${kleur.cyan("mimi-seed doctor")}      environment check (token · Git · project · CI)
  ${kleur.cyan("mimi-seed check")}       pre-release readiness check
  ${kleur.cyan("mimi-seed telemetry")}   optional usage measurement settings
  ${kleur.cyan("mimi-seed notes")}       generate release notes (git log → AI → push to stores)
  ${kleur.cyan("mimi-seed review")}      draft a review reply with AI and post it to the Play Store
  ${kleur.cyan("mimi-seed deploy")}      automated app release (CI → Play Store/App Store)
  ${kleur.cyan("mimi-seed mcp")}         Claude/Codex MCP setup instructions and Codex config writing
  ${kleur.cyan("mimi-seed restart")}     restart the MCP server process (default: mimi-seed)
  ${kleur.cyan("mimi-seed logout")}      delete the local config
  ${kleur.cyan("mimi-seed --version")}   print the installed CLI version

${kleur.dim("Per-command options:")} ${kleur.cyan("mimi-seed <command> --help")}

${kleur.bold("Environment variables:")}
  MIMI_SEED_TOKEN     PAT token (headless CI/CD mode)
  MIMI_SEED_WEB_BASE  team-operated console URL (optional)
  ANTHROPIC_API_KEY   enable AI note generation (optional)
  MIMI_SEED_LANG      force the output language (ko / en) — beats settings.json
  MIMI_SEED_GOOGLE_CLIENT_ID / _SECRET
                      Google Desktop app OAuth client for first sign-in (a returning profile can reuse its saved client)
`,
  },
);

/** `mimi-seed <cmd> --help` — 알려진 명령이면 사용법을 찍고 true. */
export function printCommandHelp(cmd: string): boolean {
  const usage = (M().usage as Record<string, string | undefined>)[cmd];
  if (!usage) return false;
  process.stdout.write(usage + "\n");
  return true;
}

export function printHelp(): void {
  process.stdout.write(M().help + "\n");
}
