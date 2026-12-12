import * as detect from "./credential-detection.js";
import type { CredentialSpecs } from "./credential-types.js";

export const CORE_CREDENTIALS: CredentialSpecs<"core"> = [
  {
    id: "mimiseed",
    label: {
      ko: "Mimi Seed 계정 (클라우드)",
      en: "Mimi Seed account (cloud)",
    },
    requirement: "optional",
    group: "core",
    file: "~/.mimi-seed/config.json",
    fix: "mimi-seed init",
    setup: { kind: "command", run: "mimi-seed init" },
    obtain: {
      ko: [
        "팀 콘솔 주소를 MIMI_SEED_WEB_BASE에 지정한 뒤 mimi-seed init을 실행하세요.",
        "CI 에서는 MIMI_SEED_TOKEN 환경변수로 대체할 수 있다.",
      ],
      en: [
        "Set MIMI_SEED_WEB_BASE to your team console, then run mimi-seed init.",
        "In CI, set the MIMI_SEED_TOKEN environment variable instead.",
      ],
    },
    docsAnchor: "cloud-pat",
    detect: detect.mimiSeed,
  },
  {
    id: "oauth",
    label: {
      ko: "Google OAuth",
      en: "Google OAuth",
    },
    requirement: "required",
    group: "core",
    file: "~/.mimi-seed/tokens.json",
    fix: "mimi-seed auth login",
    setup: { kind: "mcp-bin", bin: "mimi-seed-auth" },
    obtain: {
      ko: [
        "처음이면 Google 데스크톱 앱 OAuth 클라이언트의 MIMI_SEED_GOOGLE_CLIENT_ID와 MIMI_SEED_GOOGLE_CLIENT_SECRET를 설정한다.",
        "이 토큰 하나가 Firebase · AdMob · Play · Google Ads · Search Console · GA4 · IAM · BigQuery 를 모두 연다.",
        "⚠️ 로그인 화면에서 거부(access_denied) 당하면 앱이 아직 '테스팅' 모드라 그렇다 —",
        "   운영자에게 네 Google 계정을 Test users 에 추가해달라고 요청해야 한다.",
      ],
      en: [
        "For first sign-in, set MIMI_SEED_GOOGLE_CLIENT_ID and MIMI_SEED_GOOGLE_CLIENT_SECRET from a Google Desktop app OAuth client.",
        "This single token unlocks Firebase · AdMob · Play · Google Ads · Search Console · GA4 · IAM · BigQuery.",
        "⚠️ If the login screen blocks you (access_denied), the app is still in 'testing' mode —",
        "   ask whoever operates it to add your Google account under Test users. Retrying alone never works.",
      ],
    },
    docsAnchor: "google-oauth",
    note: {
      ko: "8개 Google 서비스의 공통 관문",
      en: "the shared gateway to 8 Google services",
    },
    detect: detect.oauth,
  },
  {
    id: "appstore",
    label: {
      ko: "App Store Connect",
      en: "App Store Connect",
    },
    requirement: "platform",
    platform: "ios",
    group: "core",
    file: "~/.mimi-seed/appstore.json",
    fix: "mimi-seed auth appstore",
    setup: { kind: "mcp-bin", bin: "mimi-seed-appstore-auth" },
    obtain: {
      ko: [
        "유료 Apple Developer Program 멤버십 + Admin/App Manager 권한이 먼저 필요하다.",
        "App Store Connect → 사용자 및 액세스 → 통합 → App Store Connect API → 키 생성",
        "가져올 것 3개: Issuer ID · Key ID · .p8 파일",
        "⚠️ .p8 은 **딱 한 번만** 다운로드된다. 잃어버리면 키를 폐기하고 새로 만들어야 한다.",
      ],
      en: [
        "You need a **paid** Apple Developer Program membership and the Admin / App Manager role first.",
        "App Store Connect → Users and Access → Integrations → App Store Connect API → generate a key",
        "Collect three things: Issuer ID · Key ID · the .p8 file",
        "⚠️ The .p8 downloads **exactly once**. Lose it and you must revoke the key and issue a new one.",
      ],
    },
    docsAnchor: "app-store-connect",
    detect: detect.appStore,
  },
  {
    id: "playstore",
    label: {
      ko: "Play 서비스 계정",
      en: "Play service account",
    },
    // 선택이다 — helpers.ts 의 requirePlayStoreAuth 가 SA → OAuth 로 폴백하고,
    // 로그인 시 androidpublisher 스코프를 이미 받으므로 로컬 작업은 OAuth 로 된다.
    requirement: "optional",
    group: "core",
    file: "~/.mimi-seed/play-service-account.json",
    fallbackOn: ["oauth"],
    fix: "mimi-seed auth playstore",
    setup: { kind: "mcp-bin", bin: "mimi-seed-playstore-auth" },
    obtain: {
      ko: [
        "로컬에서 쓸 거면 **필요 없다** — Google OAuth 로 대부분의 Play 작업이 된다.",
        "CI/헤드리스(브라우저 없는 환경)에서만 필요:",
        "  1. GCP Console → IAM & Admin → 서비스 계정 → 키 → 새 키 만들기 → JSON",
        "  2. Play Console → 설정 → 사용자 및 권한 → 그 서비스 계정 이메일을 초대",
        "  3. 권한 전파에 ~5분 걸린다. 그 전엔 403 이 뜨는 게 정상이다.",
        "Claude 에게 `setup_playstore_connection` 을 시키면 1번을 자동화해준다.",
      ],
      en: [
        "Working locally? You **don't need this** — your Google OAuth login covers most Play work.",
        "Only needed in CI / headless environments (no browser):",
        "  1. GCP Console → IAM & Admin → Service Accounts → Keys → Add key → Create new key → JSON",
        "  2. Play Console → Settings → Users and permissions → invite that service account's email",
        "  3. The grant takes ~5 min to propagate. Until then a 403 is expected, not a bug.",
        "Ask Claude to run `setup_playstore_connection` and step 1 is done for you.",
      ],
    },
    docsAnchor: "play-service-account",
    note: {
      ko: "선택 — 로컬은 OAuth 로 가능, CI/헤드리스는 필수",
      en: "optional — OAuth covers local; required for CI / headless",
    },
    detect: detect.playStore,
  },
  {
    id: "onestore",
    label: {
      ko: "원스토어 IAP",
      en: "ONE store IAP",
    },
    requirement: "optional",
    group: "core",
    file: "~/.mimi-seed/onestore.json",
    fix: "mimi-seed auth onestore",
    setup: { kind: "mcp-bin", bin: "mimi-seed-onestore-auth" },
    obtain: {
      ko: [
        "ONEconsole → 라이선스 관리에서 OAuth client_id(PID)와 client_secret을 발급받는다.",
        "2025-03-20 이전에 등록한 앱은 client_id 가 패키지명일 수 있다. 이후 앱은 PID 다.",
        "`mimi-seed auth onestore` 로 저장한다. 액세스 토큰은 디스크에 쓰지 않는다.",
        "인앱 서버 API만 지원한다. 바이너리 업로드·리스팅·리뷰·상품 카탈로그·정산 API는 없다.",
      ],
      en: [
        "Issue an OAuth client_id (PID) and client_secret from ONEconsole → License Management.",
        "Apps registered before 2025-03-20 may still use the package name as client_id; newer apps use a PID.",
        "Save them with `mimi-seed auth onestore`. Access tokens are never written to disk.",
        "Only the IAP Server API is available. There is no official API for binary upload, listings, reviews, catalog CRUD, or settlements.",
      ],
    },
    docsAnchor: "onestore-iap",
    note: {
      ko: "선택 — 원스토어 인앱 구매 조회·확인·해지",
      en: "optional — ONE store in-app purchase lookup, acknowledge, and cancel",
    },
    detect: detect.oneStore,
  },
  {
    id: "bigquery",
    label: {
      ko: "BigQuery 서비스 계정",
      en: "BigQuery service account",
    },
    requirement: "optional",
    group: "core",
    file: "~/.mimi-seed/bigquery-service-account.json",
    fallbackOn: ["oauth"],
    fix: "mimi-seed auth bigquery",
    setup: { kind: "mcp-bin", bin: "mimi-seed-bigquery-auth" },
    obtain: {
      ko: [
        "OAuth 로도 동작하지만, Workspace 재인증 정책(invalid_rapt)에 막히는 환경이면 서비스 계정이 필요하다.",
        "GCP Console → IAM & Admin → 서비스 계정 → 키 → 새 키 만들기 → JSON",
        "그 서비스 계정에 IAM 역할을 **직접** 부여해야 한다 (자동으로 안 된다):",
        "  • roles/bigquery.jobUser    (쿼리 실행)",
        "  • roles/bigquery.dataViewer (데이터셋 읽기)",
      ],
      en: [
        "OAuth works too — a service account only matters if Workspace reauth policy (invalid_rapt) keeps blocking you.",
        "GCP Console → IAM & Admin → Service Accounts → Keys → Add key → Create new key → JSON",
        "You must grant that service account these IAM roles **yourself** (nothing does it for you):",
        "  • roles/bigquery.jobUser    (run queries)",
        "  • roles/bigquery.dataViewer (read datasets)",
      ],
    },
    docsAnchor: "bigquery",
    note: {
      ko: "선택 — OAuth 폴백 가능",
      en: "optional — falls back to OAuth",
    },
    detect: detect.bigQuery,
  },
  {
    id: "drive",
    label: {
      ko: "Google Drive 서비스 계정",
      en: "Google Drive service account",
    },
    requirement: "optional",
    group: "core",
    file: "~/.mimi-seed/drive-service-account.json",
    fallbackOn: ["oauth"],
    fix: "mimi-seed auth drive",
    setup: { kind: "mcp-bin", bin: "mimi-seed-drive-auth" },
    obtain: {
      ko: [
        "OAuth(drive.file)는 mimi-seed 가 만든 파일·폴더만 다룬다. 이미 있는 폴더나 공유 드라이브에 올리려면 서비스 계정이 필요하다.",
        "GCP Console → APIs & Services → Google Drive API 사용 설정",
        "IAM & Admin → 서비스 계정 → 키 → 새 키 만들기 → JSON",
        "대상 폴더(또는 공유 드라이브)를 서비스 계정 이메일과 편집자로 **직접** 공유해야 한다.",
        "서비스 계정에는 자기 저장 용량이 없으니 공유 드라이브나 공유받은 폴더에 올린다.",
        "파일을 둘 수 없는 환경(CI·클라우드)이면 키 JSON 본문을 MIMI_SEED_DRIVE_SA_JSON 환경 변수에 넣는다.",
      ],
      en: [
        "OAuth (drive.file) only covers files and folders mimi-seed created. Uploading into an existing folder or shared drive needs a service account.",
        "GCP Console → APIs & Services → enable the Google Drive API",
        "IAM & Admin → Service Accounts → Keys → Add key → Create new key → JSON",
        "You must share the target folder (or shared drive) with the service-account email as Editor **yourself**.",
        "Service accounts have no storage quota of their own — upload into a shared drive or a shared folder.",
        "Where a file can't live (CI, cloud), put the key JSON body in the MIMI_SEED_DRIVE_SA_JSON environment variable.",
      ],
    },
    docsAnchor: "drive",
    note: {
      ko: "선택 — mimi-seed 가 만든 폴더만 쓰면 OAuth 폴백 가능",
      en: "optional — falls back to OAuth for folders mimi-seed created",
    },
    detect: detect.drive,
  },
];
