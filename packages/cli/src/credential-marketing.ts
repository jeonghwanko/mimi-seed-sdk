import * as detect from "./credential-detection.js";
import type { CredentialSpecs } from "./credential-types.js";

export const MARKETING_CREDENTIALS: CredentialSpecs<"marketing"> = [
  {
    id: "googleads",
    label: {
      ko: "Google Ads",
      en: "Google Ads",
    },
    requirement: "optional",
    group: "marketing",
    file: "~/.mimi-seed/google-ads.json",
    fix: "mimi-seed auth googleads",
    setup: { kind: "mcp-bin", bin: "mimi-seed-googleads-auth" },
    obtain: {
      ko: [
        "Google Ads → 도구 및 설정 → 설정 → API 센터 → Developer Token 발급",
        "⚠️ 최초 발급 토큰은 '테스트' 등급이다. 실계정 데이터를 보려면 **승인 심사**를 통과해야 하고,",
        "   심사에는 시간이 걸린다 (즉시 발급되지 않는다).",
        "그 외: Customer ID (예: 123-456-7890). MCC 를 쓰면 관리자 계정 ID 도.",
        "인증 자체는 Google OAuth 의 `adwords` 스코프를 탄다 — 옛 토큰이면 재로그인이 필요할 수 있다.",
      ],
      en: [
        "Google Ads → Tools and settings → Setup → API Center → apply for a developer token",
        "⚠️ The token you get immediately is 'test' tier. Reaching real account data requires Google to **approve**",
        "   your application, and that takes time (it is not instant).",
        "Also: your Customer ID (e.g. 123-456-7890), plus the manager (MCC) account ID if you use one.",
        "Auth itself rides on Google OAuth's `adwords` scope — an older token may need a re-login.",
      ],
    },
    docsAnchor: "google-ads",
    detect: detect.googleAds,
  },
  {
    id: "youtube",
    label: {
      ko: "YouTube 업로드",
      en: "YouTube upload",
    },
    requirement: "optional",
    group: "marketing",
    file: "~/.mimi-seed/tokens.json",
    fix: "https://studio.youtube.com/",
    setup: { kind: "command", run: "https://studio.youtube.com/" },
    obtain: {
      ko: ["새 YouTube OAuth 연결은 지원하지 않습니다. 완성된 영상은 YouTube Studio에서 직접 게시하세요."],
      en: ["New YouTube OAuth connections are unavailable. Publish finished videos directly in YouTube Studio."],
    },
    docsAnchor: "google-oauth",
    detect: detect.youtube,
  },
  {
    id: "facebook",
    label: {
      ko: "Facebook 페이지",
      en: "Facebook Page",
    },
    requirement: "optional",
    group: "marketing",
    file: "~/.mimi-seed/facebook.json",
    fix: "mimi-seed auth facebook",
    setup: { kind: "mcp-bin", bin: "mimi-seed-social-auth", args: ["facebook"] },
    obtain: {
      ko: [
        "내 Meta 개발자 앱(사용 사례 \"페이지의 모든 항목 관리\") + 대상 페이지의 역할이 먼저 필요하다.",
        "Facebook 로그인 설정에 리디렉션 URI 를 등록하고, 앱 ID·시크릿을 마법사에 넣는다.",
        "브라우저 로그인 → 페이지 선택 → 만료일 없는 Page 토큰이 저장된다.",
      ],
      en: [
        "You need your own Meta developer app (use case \"Manage everything on your Page\") and a role on the Page.",
        "Register the redirect URI in Facebook Login settings, then give the wizard the app ID and secret.",
        "Sign in in the browser → pick the Page → a Page token with no expiry date is saved.",
      ],
    },
    docsAnchor: "facebook",
    detect: detect.facebook,
  },
  {
    id: "instagram",
    label: {
      ko: "Instagram",
      en: "Instagram",
    },
    requirement: "optional",
    group: "marketing",
    file: "~/.mimi-seed/instagram.json",
    fix: "mimi-seed auth instagram",
    setup: { kind: "mcp-bin", bin: "mimi-seed-social-auth", args: ["instagram"] },
    obtain: {
      ko: [
        "`mimi-seed auth instagram`은 내 Meta 앱(Instagram 앱 ID·시크릿·리디렉션 URI)으로 브라우저 로그인한다. 서버가 필요 없다.",
        "토큰을 직접 넣을 때(--manual-token)는 long-lived 토큰 두 형식 모두 지원한다 (자동 감지):",
        "  • IGAA… — Instagram Login (Meta 신규 방식, Facebook 페이지 불필요)",
        "  • EAA…  — Facebook Login (IG **비즈니스** 계정이 FB 페이지에 연결돼 있어야 함)",
        "토큰 수명은 약 60일이다.",
      ],
      en: [
        "`mimi-seed auth instagram` signs in through the browser with your own Meta app (Instagram app ID, secret, redirect URI). No server is needed.",
        "When pasting a token (--manual-token), both long-lived token shapes are supported (auto-detected):",
        "  • IGAA… — Instagram Login (Meta's newer path, no Facebook Page required)",
        "  • EAA…  — Facebook Login (needs an Instagram **Business** account linked to a FB Page)",
        "Tokens last about 60 days.",
      ],
    },
    docsAnchor: "instagram",
    detect: (home, startDir) => detect.projectSocialToken(home, startDir, "instagram"),
  },
  {
    id: "threads",
    label: {
      ko: "Threads",
      en: "Threads",
    },
    requirement: "optional",
    group: "marketing",
    file: "~/.mimi-seed/threads.json",
    fix: "mimi-seed auth threads",
    setup: { kind: "mcp-bin", bin: "mimi-seed-social-auth", args: ["threads"] },
    obtain: {
      ko: [
        "Instagram 과 **별개 계정·별개 토큰**이다 (Threads Graph API).",
        "`mimi-seed auth threads`는 내 Meta 앱(Threads 앱 ID·시크릿·리디렉션 URI)으로 브라우저 로그인한다. 서버가 필요 없다.",
        "MIMI_SEED_WEB_BASE에 팀 브로커가 설정돼 있으면 브로커를 대신 쓴다 (SDK가 브로커를 배포하지는 않는다).",
        "토큰을 직접 붙여 넣는 `--manual-token`은 고급/헤드리스 흐름이다. 저장 전에 Threads 계정을 검증한다.",
        "`--profile <id>`로 이름 있는 계정을 저장할 수 있으며, OAuth 응답의 실제 만료 시각을 로컬 프로필에 기록한다.",
      ],
      en: [
        "A **separate account and token** from Instagram (Threads Graph API).",
        "`mimi-seed auth threads` signs in through the browser with your own Meta app (Threads app ID, secret, redirect URI). No server is needed.",
        "If MIMI_SEED_WEB_BASE points to a team broker, that broker is used instead (the SDK does not deploy it).",
        "Pasting a token with `--manual-token` is the advanced/headless path; the Threads account is verified before saving.",
        "Use `--profile <id>` for a named account; the actual expiry returned by OAuth is saved in the local profile.",
      ],
    },
    docsAnchor: "threads",
    detect: (home, startDir) => detect.projectSocialToken(home, startDir, "threads"),
  },
  {
    id: "tiktok",
    label: {
      ko: "TikTok Business",
      en: "TikTok Business",
    },
    requirement: "optional",
    group: "marketing",
    file: "~/.mimi-seed/tiktok-business.json",
    fix: "mimi-seed auth tiktok",
    setup: { kind: "mcp-bin", bin: "mimi-seed-tiktok-business-auth" },
    obtain: {
      ko: [
        "TikTok for Business Developer 앱을 만들고 Organic API 접근 승인을 받는다.",
        "TikTok Accounts > Business Content > Video Publish 권한과 account holder redirect URL을 설정한다.",
        "owned Business Account를 승인한 callback URL의 auth_code를 연결 마법사에 입력한다.",
      ],
      en: [
        "Create a TikTok for Business developer app and obtain Organic API approval.",
        "Enable TikTok Accounts > Business Content > Video Publish and configure the account-holder redirect URL.",
        "Authorize the owned Business Account, then paste the callback auth_code into the setup wizard.",
      ],
    },
    docsAnchor: "tiktok-business",
    detect: detect.tiktok,
  },
  {
    id: "anthropic",
    label: {
      ko: "ANTHROPIC_API_KEY",
      en: "ANTHROPIC_API_KEY",
    },
    requirement: "optional",
    group: "marketing",
    fix: "export ANTHROPIC_API_KEY=sk-ant-…",
    setup: { kind: "env", envVar: "ANTHROPIC_API_KEY" },
    obtain: {
      ko: [
        "Anthropic Console (console.anthropic.com) → API Keys 에서 발급.",
        "환경변수로만 읽는다 — 설정 명령이 따로 없다.",
        "없어도 된다: `mimi-seed notes` 는 AI 없이 커밋 목록 기반으로 동작한다.",
      ],
      en: [
        "Anthropic Console (console.anthropic.com) → API Keys.",
        "Read from the environment only — there is no setup command.",
        "Optional: without it, `mimi-seed notes` still works, formatting your commits instead of writing prose.",
      ],
    },
    docsAnchor: "anthropic-api-key",
    note: {
      ko: "선택 — AI 릴리스 노트/리뷰 답변 생성용",
      en: "optional — for AI-drafted release notes / review replies",
    },
    detect: detect.anthropic,
  },
];
