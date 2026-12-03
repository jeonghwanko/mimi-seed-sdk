import { consoleBase, consoleUrl } from "#core/console-url.js";
// 자격증명 레지스트리 — `doctor` · `auth status --all` · `setup` 이 **공유하는 단일 SSOT**.
//
// 예전엔 doctor 와 auth 가 각자 4줄짜리 목록을 손으로 들고 있었고, Jenkins/CI/Ads/FB/IG 는
// 아무 데도 없어서 doctor 가 그 5개를 보지 못했다. 새 자격증명을 추가할 땐 여기 한 곳만 고친다.
//
// detect 는 **순수 fs 검사**다 (네트워크 호출 없음) — doctor/setup 이 오프라인에서도 즉시 뜨도록.
// 토큰 유효성 검증은 각 setup bin 이 저장 직전에 한다.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpBin } from "./mcp-bin.js";
import type { Lang } from "#core/lang.js";
import { resolveLang } from "#core/lang.js";
import { t } from "./i18n.js";
import { readJsonFile } from "#core/json-file.js";
import { parseOnestoreCredentials } from "#core/onestore-credentials.js";
import {
  lookupProjectManifest,
  MANIFEST_FILENAME,
  manifestSocialProfile,
  type SocialPlatform,
  type SocialProfileMessages,
} from "#core/project-manifest.js";
import { readCredentialFileSync } from "#core/credential-read.js";

// .mimi-seed.json socialProfiles 검증 문구 — 규칙은 core 한 곳, 문구는 CLI 가 예전부터 쓰던 영어 그대로.
const SOCIAL_PROFILE_MESSAGES: SocialProfileMessages = {
  notAnObject: `${MANIFEST_FILENAME} socialProfiles must be an object`,
  invalidId: (platform) => `${MANIFEST_FILENAME} socialProfiles.${platform} must be a safe 1-64 character profile id`,
};

/** 사람이 읽는 텍스트는 언어별로 들고 있는다 — 렌더 시점에 resolveLang() 으로 고른다. */
export type LocalizedText = Record<Lang, string>;
export type LocalizedLines = Record<Lang, string[]>;

export type CredId =
  | "mimiseed"
  | "oauth"
  | "appstore"
  | "playstore"
  | "onestore"
  | "bigquery"
  | "drive"
  | "jenkins"
  | "github"
  | "gitlab"
  | "googleads"
  | "youtube"
  | "facebook"
  | "instagram"
  | "threads"
  | "tiktok"
  | "anthropic";

/**
 * 별도 소셜 MCP 서버(mimi-seed-social-mcp)의 도구가 쓰는 자격증명. 이걸 연결한 사용자에게는 그 서버 등록법을
 * 알려야 한다 — 메인 서버만 등록돼 있으면 연결해 놓고도 게시 도구가 안 보인다. (YouTube 업로드는 메인 서버.)
 */
export const SOCIAL_SERVER_CREDENTIALS = ["facebook", "instagram", "threads", "tiktok"] as const satisfies readonly CredId[];

export function isSocialServerCredential(id: CredId): boolean {
  return (SOCIAL_SERVER_CREDENTIALS as readonly CredId[]).includes(id);
}

/** 소셜 서버 자격증명이 하나라도 저장돼 있나 — 연결이 일부만 성공해도 그 도구는 소셜 서버에서 쓴다. */
export function hasSocialServerCredential(detected: Map<CredId, Detected>): boolean {
  return SOCIAL_SERVER_CREDENTIALS.some((id) => detected.get(id)?.present);
}

/**
 * required — 항상 필요.
 * platform — 그 플랫폼을 배포할 때만 필요 (예: iOS 프로젝트에서의 App Store Connect).
 * optional — 없어도 대부분 동작.
 */
export type Requirement = "required" | "platform" | "optional";

export type CredGroup = "core" | "ci" | "marketing";

export type SetupKind =
  | { kind: "mcp-bin"; bin: McpBin; args?: string[] }
  | { kind: "cli"; handler: "github" | "gitlab" }
  | { kind: "command"; run: string }
  | { kind: "env"; envVar: string };

export interface Detected {
  present: boolean;
  detail?: string;
  /** 매니페스트가 특정 자격증명 identity를 요구할 때 비교할 비밀이 아닌 식별자. */
  identity?: Record<string, string>;
  /** 파일은 있지만 곧 재연결이 필요한 시간 기반 자격증명 상태. */
  freshness?: "fresh" | "expiring" | "expired";
  /** 상태표 표시용 남은 일수. expired 면 0. */
  daysRemaining?: number;
  /**
   * 파일은 있는데 읽거나 파싱할 수 없다 (`present: false`). "없음"과 구분해 원인을 보여준다 — 예전엔 깨진 파일도
   * "미설정"으로만 보여 사용자가 원인을 모른 채 setup 을 다시 했다. reason 은 내용을 싣지 않는다(위치만).
   */
  /** 파일이 있는데 쓸 수 없다 — 깨짐(JSON·권한) 또는 잠김(암호화됐는데 이 컴퓨터에 키가 없음, `locked`). */
  invalid?: { file: string; reason: string; locked?: boolean };
}

export interface CredSpec {
  id: CredId;
  label: LocalizedText;
  requirement: Requirement;
  platform?: "android" | "ios";
  group: CredGroup;
  /** 표시용 경로 (~ 표기). */
  file?: string;
  /** 이 자격증명이 없어도, 이 중 하나가 있으면 "동작은 한다"는 뜻. */
  fallbackOn?: CredId[];
  /** doctor / status 가 보여줄 복구 명령. 명령어라 번역하지 않는다. */
  fix: string;
  setup: SetupKind;
  /** "이거 어떻게 구해요?" — 벤더 콘솔에서 미리 발급받아 와야 하는 것들. */
  obtain: LocalizedLines;
  /** docs/credentials.md 의 앵커 (마법사가 딥링크한다). */
  docsAnchor?: string;
  note?: LocalizedText;
  detect(home: string, startDir?: string): Detected;
}

// ── 지역화 접근자 — 렌더 시점에 언어를 고른다 (모듈 로드 시점이 아니다). ──

export function credLabel(spec: CredSpec, lang: Lang = resolveLang()): string {
  return spec.label[lang];
}

export function credNote(spec: CredSpec, lang: Lang = resolveLang()): string | undefined {
  return spec.note?.[lang];
}

export function credObtain(spec: CredSpec, lang: Lang = resolveLang()): string[] {
  return spec.obtain[lang];
}

// ── detect 헬퍼 ──

function credDir(home: string): string {
  return path.join(home, ".mimi-seed");
}

/**
 * 그 파일이 있고 **JSON 으로 읽히는가**. 예전엔 존재만 봐서, 깨진 tokens.json · SA 키도 "연결됨"(✓)으로 보였다 —
 * MCP 서버는 그 파일을 쓰지 못하는데. 깨진 파일은 없음(false)이고, detectAll 이 Detected.invalid 로 원인을 싣는다.
 */
function hasFile(home: string, name: string): boolean {
  return readJsonFile(path.join(credDir(home), name)).state === "ok";
}

function anyFileStarting(home: string, prefix: string): boolean {
  try {
    return fs.readdirSync(credDir(home)).some((f) => f.startsWith(prefix));
  } catch {
    // ~/.mimi-seed 가 없거나 못 읽으면 MCP 서버도 그 자격증명을 쓸 수 없다 — 미설정으로 본다
    return false;
  }
}

function readJson<T>(home: string, name: string): T | null {
  try {
    return JSON.parse(readCredentialFileSync(path.join(credDir(home), name))) as T;
  } catch {
    // 개별 탐지는 '없음'(null)으로 본다 — 깨진 파일은 detectAll 이 #core/json-file.js 로 따로 짚어 Detected.invalid 에 싣는다
    return null;
  }
}

/** Upload scope requested by the `youtube` auth domain (mcp-server `auth/scopes.ts`). */
const YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

/** Google profile `mimi-seed auth social` / setup connect YouTube to (mcp-server `google-profiles/<id>.json`). */
export const YOUTUBE_PROFILE = "youtube";

/** Same rule as mcp-server `GOOGLE_PROFILE_ID`; other file names in google-profiles/ are not profiles. */
const GOOGLE_PROFILE_FILE = /^[a-z0-9][a-z0-9_-]{0,63}\.json$/;

function hasYouTubeUpload(tokens: { scope?: unknown } | undefined | null): boolean {
  return typeof tokens?.scope === "string" && tokens.scope.split(/\s+/).includes(YOUTUBE_UPLOAD_SCOPE);
}

/**
 * YouTube 는 별도 파일이 아니라 Google 토큰의 부여 scope 로 판정한다 — 기본 로그인(tokens.json)과 이름 있는 프로필
 * (google-profiles/<id>.json, `{ tokens }`) 둘 다 본다. 프로필로 연결한 사용자에게 "미연결"이라며 다시 묻지 않게.
 * scope 를 기록하지 않은 예전 토큰은 "미연결"로 본다. 읽기 전용(yt-analytics) 권한은 업로드가 안 되므로 제외.
 */
function detectYouTubeGrant(home: string): Detected {
  const found: string[] = [];
  if (hasYouTubeUpload(readJson<{ scope?: unknown }>(home, "tokens.json"))) found.push("default");
  let files: string[] = [];
  try {
    files = fs.readdirSync(path.join(credDir(home), "google-profiles")).filter((f) => GOOGLE_PROFILE_FILE.test(f)).sort();
  } catch {
    // 프로필 디렉터리가 없으면 이름 있는 프로필이 없는 것 — 기본 로그인 판정만으로 충분하다
  }
  for (const file of files) {
    const doc = readJson<{ tokens?: { scope?: unknown; youtubeChannel?: { title?: unknown } } }>(home, path.join("google-profiles", file));
    if (!hasYouTubeUpload(doc?.tokens)) continue;
    // 채널 제목은 YouTube 가 준 외부 입력이다 — 제어 문자(터미널 이스케이프)를 지우고 길이를 자른다.
    const raw = doc?.tokens?.youtubeChannel?.title;
    const title = typeof raw === "string" ? raw.replace(/\p{Cc}/gu, "").slice(0, 60) : "";
    found.push(`profile ${file.slice(0, -5)}${title ? ` (${title})` : ""}`);
  }
  return found.length > 0 ? { present: true, detail: found.join(", ") } : { present: false };
}

const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Meta 장기 토큰은 파일 존재만으로 연결됐다고 보면 안 된다.
 * 네트워크 없이도 setup/doctor 가 즉시 뜨도록 저장된 expiresAt 만 판정하고,
 * 실제 API 검증은 기존 setup bin 이 저장 직전에 담당한다.
 */
function detectSocialToken(
  home: string,
  file: string,
  idKey: "pageId" | "userId",
  tokenKey: "pageAccessToken" | "accessToken",
  nestedPlatform?: SocialPlatform,
): Detected {
  const root = readJson<Record<string, unknown>>(home, file);
  const nested = nestedPlatform ? root?.[nestedPlatform] : root;
  const cfg = nested && typeof nested === "object" && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : null;
  const id = cfg?.[idKey];
  const token = cfg?.[tokenKey];
  if (typeof id !== "string" || !id || typeof token !== "string" || !token) {
    return { present: false };
  }

  const display =
    (typeof cfg.username === "string" && cfg.username) ||
    (typeof cfg.pageName === "string" && cfg.pageName) ||
    id;
  const expiresAt = typeof cfg.expiresAt === "string" ? Date.parse(cfg.expiresAt) : NaN;
  if (!Number.isFinite(expiresAt)) return { present: true, detail: display };

  const remainingMs = expiresAt - Date.now();
  if (remainingMs <= 0) {
    return { present: true, detail: display, freshness: "expired", daysRemaining: 0 };
  }

  const daysRemaining = Math.max(1, Math.ceil(remainingMs / 86_400_000));
  if (remainingMs <= EXPIRING_SOON_MS) {
    return { present: true, detail: display, freshness: "expiring", daysRemaining };
  }
  return { present: true, detail: display, freshness: "fresh", daysRemaining };
}

function detectProjectSocialToken(
  home: string,
  startDir: string | undefined,
  platform: SocialPlatform,
): Detected {
  const idKey = "userId" as const;
  const tokenKey = "accessToken" as const;
  // 깨진 매니페스트면 기본 토큰으로 폴백하지 않는다 — 그 파일이 다른 프로필을 지정했을 수 있다 (MCP 게시 경로와 같은 규칙).
  const lookup = lookupProjectManifest(startDir ?? process.cwd());
  if (lookup.state === "invalid") return { present: false, detail: `${MANIFEST_FILENAME}: ${t().doctor.manifestReason[lookup.reason]}` };
  const loaded = lookup.state === "ok" ? lookup.loaded : null;
  if (!loaded) return detectSocialToken(home, `${platform}.json`, idKey, tokenKey);

  let profile: string | null;
  try {
    profile = manifestSocialProfile(loaded.manifest, platform, SOCIAL_PROFILE_MESSAGES);
  } catch (error) {
    return { present: false, detail: error instanceof Error ? error.message : String(error) };
  }
  if (!profile) return detectSocialToken(home, `${platform}.json`, idKey, tokenKey);

  const detected = detectSocialToken(
    home,
    path.join("social-profiles", `${profile}.json`),
    idKey,
    tokenKey,
    platform,
  );
  return {
    ...detected,
    detail: detected.detail ? `${profile}: ${detected.detail}` : `profile ${profile}`,
  };
}

/** Play SA 는 기본 파일과 패키지별 디렉토리 **양쪽**을 봐야 한다. */
/** 읽을 수 있는 패키지별 SA 키가 있으면 connected, 없고 깨진 키가 있으면 그 첫 파일의 손상 정보. */
function playSaDetect(home: string): Detected {
  if (hasFile(home, "play-service-account.json")) return { present: true };
  const dir = path.join(credDir(home), "play-service-accounts");
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    // 패키지별 SA 폴더가 없으면(또는 못 읽으면) MCP 서버도 거기서 SA 를 찾지 못한다 — 기본 파일만으로 판정한다
    return { present: false };
  }
  let invalid: Detected["invalid"];
  for (const name of names) {
    const file = path.join(dir, name);
    const read = readJsonFile(file);
    if (read.state === "ok") return { present: true };
    if ((read.state === "invalid" || read.state === "locked") && !invalid) invalid = unusable(file, read);
  }
  // 기본 키가 깨졌으면 detectAll 이 spec.file 로 따로 짚는다 — 여기선 패키지별 키의 손상만 싣는다.
  return invalid ? { present: false, invalid } : { present: false };
}

function onestoreDetect(home: string): Detected {
  const detectFile = (file: string, expectedId?: string): Detected => {
    const read = readJsonFile(file);
    if (read.state === "missing") return { present: false };
    if (read.state !== "ok") return { present: false, invalid: unusable(file, read) };
    const cfg = parseOnestoreCredentials(read.value, expectedId);
    if (!cfg) return { present: false, invalid: { file, reason: "Invalid ONE store credential fields" } };
    const identity: Record<string, string> = { clientId: cfg.clientId };
    if (cfg.packageName) identity.packageName = cfg.packageName;
    return { present: true, detail: Object.values(identity).join(" / "), identity };
  };

  const defaultFile = detectFile(path.join(credDir(home), "onestore.json"));
  if (defaultFile.present || defaultFile.invalid) return defaultFile;
  const dir = path.join(credDir(home), "onestore-apps");
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return { present: false };
  }
  let invalid: Detected["invalid"];
  for (const name of names) {
    const found = detectFile(path.join(dir, name), name.slice(0, -5));
    if (found.present) return found;
    invalid ??= found.invalid;
  }
  return invalid ? { present: false, invalid } : { present: false };
}

function ciDetect(home: string, want: "github" | "gitlab"): Detected {
  const ci = readJson<{ provider?: string; owner?: string; repo?: string }>(home, "ci.json");
  if (!ci || ci.provider !== want) return { present: false };
  return { present: true, detail: ci.owner && ci.repo ? `${ci.owner}/${ci.repo}` : undefined };
}

// ── 레지스트리 ──

export const CREDENTIALS: readonly CredSpec[] = [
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
    detect: (home) => {
      if (process.env.MIMI_SEED_TOKEN) {
        return consoleBase(process.env.MIMI_SEED_WEB_BASE) ? { present: true, detail: "MIMI_SEED_TOKEN (env)" } : { present: false };
      }
      const cfg = readJson<{ prefix?: string; webBase?: string; endpoint?: string }>(home, "config.json");
      return cfg?.prefix && consoleBase(cfg.webBase) && consoleUrl(cfg.endpoint) ? { present: true, detail: `${cfg.prefix}…` } : { present: false };
    },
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
    detect: (home) => ({ present: hasFile(home, "tokens.json") }),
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
    detect: (home) => {
      const cfg = readJson<{ keyId?: string; issuerId?: string }>(home, "appstore.json");
      return cfg ? {
        present: true,
        detail: cfg.keyId ? `keyId ${cfg.keyId}` : undefined,
        identity: Object.fromEntries([
          ["keyId", cfg.keyId],
          ["issuerId", cfg.issuerId],
        ].filter((entry): entry is [string, string] => typeof entry[1] === "string")),
      } : { present: false };
    },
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
    detect: (home) => playSaDetect(home),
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
    detect: (home) => onestoreDetect(home),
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
    detect: (home) => ({ present: anyFileStarting(home, "bigquery") }),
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
    detect: (home) => {
      if (process.env.MIMI_SEED_DRIVE_SA_JSON?.trim()) return { present: true, detail: "MIMI_SEED_DRIVE_SA_JSON (env)" };
      return { present: hasFile(home, "drive-service-account.json") };
    },
  },
  {
    id: "github",
    label: {
      ko: "GitHub Actions",
      en: "GitHub Actions",
    },
    requirement: "optional",
    group: "ci",
    file: "~/.mimi-seed/ci.json",
    fix: "mimi-seed auth ci",
    setup: { kind: "cli", handler: "github" },
    obtain: {
      ko: [
        "GitHub → Settings → Developer settings → Personal access tokens",
        "⚠️ 스코프 **`repo` 와 `workflow` 를 둘 다** 체크해야 한다.",
        "   `workflow` 가 없으면 워크플로 dispatch 가 403 으로 막힌다.",
        "그 외: owner(조직/사용자) · repo 이름. GitHub Enterprise 면 host URL 도.",
      ],
      en: [
        "GitHub → Settings → Developer settings → Personal access tokens",
        "⚠️ Check **both the `repo` and `workflow`** scopes.",
        "   Without `workflow`, dispatching a workflow fails with 403 (reading still works).",
        "Also: owner (org/user) · repo name. Plus the host URL on GitHub Enterprise.",
      ],
    },
    docsAnchor: "ci-github-gitlab",
    detect: (home) => ciDetect(home, "github"),
  },
  {
    id: "gitlab",
    label: {
      ko: "GitLab CI",
      en: "GitLab CI",
    },
    requirement: "optional",
    group: "ci",
    file: "~/.mimi-seed/ci.json",
    fix: "mimi-seed auth ci",
    setup: { kind: "cli", handler: "gitlab" },
    obtain: {
      ko: [
        "GitLab → 사용자 설정 → Access Tokens → `api` 스코프로 발급 (glpat-…)",
        "그 외: namespace/group · 프로젝트 이름. self-hosted 면 URL 도.",
      ],
      en: [
        "GitLab → User settings → Access tokens → issue one with the `api` scope (glpat-…)",
        "Also: namespace/group · project name. Plus the URL if self-hosted.",
      ],
    },
    docsAnchor: "ci-github-gitlab",
    detect: (home) => ciDetect(home, "gitlab"),
  },
  {
    id: "jenkins",
    label: {
      ko: "Jenkins",
      en: "Jenkins",
    },
    requirement: "optional",
    group: "ci",
    file: "~/.mimi-seed/jenkins.json",
    fix: "mimi-seed auth jenkins",
    setup: { kind: "mcp-bin", bin: "mimi-seed-jenkins-auth" },
    obtain: {
      ko: [
        "Jenkins → [사용자 이름] → 설정 → API Token → \"Add new Token\"",
        "비밀번호가 아니라 **API Token** 이다.",
        "로컬 Jenkins 가 없어도 회사/원격 서버 URL 을 그대로 쓰면 된다.",
      ],
      en: [
        "Jenkins → [your name] → Configure → API Token → \"Add new Token\"",
        "That is an **API token**, not your password.",
        "No local Jenkins needed — a company or remote server URL works just as well.",
      ],
    },
    docsAnchor: "jenkins",
    detect: (home) => {
      const cfg = readJson<{ url?: string }>(home, "jenkins.json");
      return cfg?.url ? { present: true, detail: cfg.url } : { present: false };
    },
  },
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
    detect: (home) => {
      // MCP 의 loadConfig 와 같은 기준 — developerToken 과 customerId(문자열 또는 정수)가 있어야 하고,
      // 비어 있지 않은 loginCustomerId 도 같은 모양이어야 한다.
      const cfg = readJson<{ developerToken?: unknown; customerId?: unknown; loginCustomerId?: unknown }>(home, "google-ads.json");
      const isId = (v: unknown) =>
        (typeof v === "string" && v.trim() !== "") || (typeof v === "number" && Number.isSafeInteger(v) && v > 0);
      const login = cfg?.loginCustomerId;
      const loginOk = login === undefined || login === null || login === "" || isId(login);
      return typeof cfg?.developerToken === "string" && cfg.developerToken && isId(cfg.customerId) && loginOk
        ? { present: true, detail: String(cfg.customerId) }
        : { present: false };
    },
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
    // 기본 로그인(tokens.json)이 아니라 별도 Google 프로필에 연결한다. 채널 계정이 Play·Firebase 계정과 다르면
    // 기본 로그인에 YouTube 를 붙이는 순간 그 계정으로 tokens.json 이 교체돼 기존 연결이 끊긴다.
    fix: `mimi-seed auth login --profile ${YOUTUBE_PROFILE} --domains youtube`,
    setup: { kind: "mcp-bin", bin: "mimi-seed-auth", args: ["--profile", YOUTUBE_PROFILE, "--domains", "youtube"] },
    obtain: {
      ko: [
        "따로 발급받을 토큰이 없다 — 채널을 가진 Google 계정으로 로그인해 YouTube 권한에 동의한다.",
        `기본 Google 로그인과 분리된 '${YOUTUBE_PROFILE}' 프로필에 저장되므로 Play·Firebase 로그인은 그대로다.`,
        "기본 로그인에 쓴 OAuth 클라이언트를 재사용한다. 저장된 채널은 로그인 때 확인해 함께 기록한다.",
        `youtube_* 도구에는 profile="${YOUTUBE_PROFILE}" 를 넘긴다 (업로드는 expectedChannelId 로 채널을 다시 확인한다).`,
      ],
      en: [
        "Nothing to obtain separately — sign in with the Google account that owns the channel and approve YouTube.",
        `It is saved to a separate '${YOUTUBE_PROFILE}' profile, so your default Google login (Play, Firebase) is untouched.`,
        "The OAuth client from your default login is reused. The channel is looked up at sign-in and recorded.",
        `Pass profile="${YOUTUBE_PROFILE}" to youtube_* tools (uploads re-check the channel with expectedChannelId).`,
      ],
    },
    docsAnchor: "google-oauth",
    detect: (home) => detectYouTubeGrant(home),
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
        "Meta 개발자 앱 + 대상 페이지의 관리자 권한이 먼저 필요하다.",
        "Graph API Explorer → 권한 pages_show_list, pages_manage_posts, pages_read_engagement",
        "→ User Token 생성 → /me/accounts 호출 → 그 페이지의 access_token (EAA…)",
        "long-lived 토큰을 권장한다 (약 60일).",
      ],
      en: [
        "You need a Meta developer app and admin rights on the target Page first.",
        "Graph API Explorer → permissions pages_show_list, pages_manage_posts, pages_read_engagement",
        "→ generate a User token → call /me/accounts → copy that Page's access_token (EAA…)",
        "Prefer a long-lived token (~60 days).",
      ],
    },
    docsAnchor: "facebook",
    detect: (home) => detectSocialToken(home, "facebook.json", "pageId", "pageAccessToken"),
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
    detect: (home, startDir) => detectProjectSocialToken(home, startDir, "instagram"),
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
    detect: (home, startDir) => detectProjectSocialToken(home, startDir, "threads"),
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
    detect: (home) => {
      const cfg = readJson<{ openId?: string; accessTokenExpiresAt?: string; refreshTokenExpiresAt?: string }>(
        home,
        "tiktok-business.json",
      );
      if (!cfg?.openId || !cfg.refreshTokenExpiresAt) return { present: false };
      const refreshRemaining = Date.parse(cfg.refreshTokenExpiresAt) - Date.now();
      if (!Number.isFinite(refreshRemaining) || refreshRemaining <= 0) {
        return { present: true, detail: cfg.openId, freshness: "expired", daysRemaining: 0 };
      }
      const accessRemaining = cfg.accessTokenExpiresAt ? Date.parse(cfg.accessTokenExpiresAt) - Date.now() : NaN;
      const daysRemaining = Math.max(1, Math.ceil(refreshRemaining / 86_400_000));
      if (Number.isFinite(accessRemaining) && accessRemaining <= 0) {
        return { present: true, detail: `${cfg.openId} (access token 자동 갱신 예정)`, freshness: "fresh", daysRemaining };
      }
      return { present: true, detail: cfg.openId, freshness: "fresh", daysRemaining };
    },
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
    detect: () => ({ present: Boolean(process.env.ANTHROPIC_API_KEY) }),
  },
] as const;

export function credById(id: CredId): CredSpec {
  const spec = tryCredById(id);
  if (!spec) throw new Error(`알 수 없는 자격증명: ${id}`);
  return spec;
}

/** 손으로 쓴 `.mimi-seed.json` 처럼 신뢰할 수 없는 입력에서 id 가 올 때 쓴다 (throw 하지 않음). */
export function tryCredById(id: string): CredSpec | undefined {
  return CREDENTIALS.find((c) => c.id === id);
}

export function detectAll(
  home: string = os.homedir(),
  startDir: string = process.cwd(),
): Map<CredId, Detected> {
  return new Map(CREDENTIALS.map((c) => [c.id, detectWithFileCheck(c, home, startDir)]));
}

/**
 * `~/.mimi-seed/<file>` 이 있는데 읽거나 파싱할 수 없으면 "손상: 경로 · 원인 → 복구 명령" 문구, 아니면 null.
 * doctor 계정 섹션 · deploy 처럼 탐지 표 밖에서 그 파일을 "없음"으로 안내하기 직전에 부른다. 복구 명령은 그 파일을
 * 가진 자격증명 명세의 fix 를 쓴다 — 탐지 표(Detected.invalid)와 같은 안내가 나오게.
 */
export function credentialFileProblemMessage(displayFile: string, home: string = os.homedir()): string | null {
  if (!displayFile.startsWith("~/")) return null;
  const file = path.join(home, displayFile.slice(2));
  const read = readJsonFile(file);
  if (read.state !== "invalid" && read.state !== "locked") return null;
  const fix = CREDENTIALS.find((spec) => spec.file === displayFile)?.fix ?? "mimi-seed setup";
  return credentialProblemText(unusable(file, read), fix);
}

function unusable(file: string, read: { state: "invalid" | "locked"; reason: string }): NonNullable<Detected["invalid"]> {
  return read.state === "locked" ? { file, reason: read.reason, locked: true } : { file, reason: read.reason };
}

/** Detected.invalid 를 사용자 문구로 — 잠김(암호화·키 없음)은 "손상"이라 부르지 않는다. 복구는 둘 다 다시 연결. */
export function credentialProblemText(invalid: NonNullable<Detected["invalid"]>, fix: string): string {
  const m = t().doctor;
  return invalid.locked ? m.credLocked(invalid.file, invalid.reason, fix) : m.credCorrupt(invalid.file, invalid.reason, fix);
}

/**
 * 탐지 결과가 "없음"인데 그 자격증명의 JSON 파일이 실제로는 있고 깨져 있으면, 그 사실을 Detected.invalid 로 싣는다.
 * 개별 detect() 를 하나하나 고치지 않고 한 곳에서 한다 — spec.file 이 곧 그 자격증명의 파일이다.
 */
function detectWithFileCheck(spec: CredSpec, home: string, startDir: string): Detected {
  const detected = spec.detect(home, startDir);
  if (detected.present || detected.invalid || !spec.file?.endsWith(".json") || !spec.file.startsWith("~/")) return detected;
  const file = path.join(home, spec.file.slice(2));
  const read = readJsonFile(file);
  return read.state === "invalid" || read.state === "locked" ? { ...detected, invalid: unusable(file, read) } : detected;
}

/** fallback 을 감안한 "동작하는가" 판정 — 예: Play SA 가 없어도 OAuth 가 있으면 동작한다. */
export function isSatisfied(spec: CredSpec, detected: Map<CredId, Detected>): boolean {
  if (detected.get(spec.id)?.present) return true;
  return (spec.fallbackOn ?? []).some((f) => detected.get(f)?.present);
}

export type Platform = "android" | "ios";

/** 이 프로젝트에서 **빠져 있으면 안 되는** 것들. */
export function missingRequired(
  detected: Map<CredId, Detected>,
  platforms: Platform[],
): CredSpec[] {
  return CREDENTIALS.filter((spec) => {
    if (spec.id === "mimiseed") return !!consoleBase(process.env.MIMI_SEED_WEB_BASE) && !isSatisfied(spec, detected);
    if (spec.requirement === "optional") return false;
    if (spec.requirement === "platform" && !platforms.includes(spec.platform!)) return false;
    return !isSatisfied(spec, detected);
  });
}

const GROUP_ORDER: Record<CredGroup, number> = { core: 0, ci: 1, marketing: 2 };
const REQ_ORDER: Record<Requirement, number> = { required: 0, platform: 1, optional: 2 };

export interface PlanOpts {
  /** 이 id 들만 다룬다. */
  only?: CredId[];
  /** 이미 연결돼 있어도 다시 설정한다. */
  reconnect?: CredId[];
  platforms?: Platform[];
}

/**
 * 마법사가 순회할 목록 — 이미 연결된 것은 제외(멱등·재개 가능),
 * core → ci → marketing 순, 그 안에서 필수 먼저.
 */
export function planSetup(detected: Map<CredId, Detected>, opts: PlanOpts = {}): CredSpec[] {
  const reconnect = new Set(opts.reconnect ?? []);
  const only = opts.only ? new Set(opts.only) : null;
  const platforms = opts.platforms ?? [];

  return CREDENTIALS.filter((spec) => {
    if (only && !only.has(spec.id)) return false;
    if (spec.id === "mimiseed" && !only && !reconnect.has(spec.id) && !consoleBase(process.env.MIMI_SEED_WEB_BASE)) return false;
    if (reconnect.has(spec.id)) return true;
    const found = detected.get(spec.id);
    // 만료됐거나 7일 안에 만료되는 토큰은 setup 이 알아서 재연결 대상으로 올린다.
    if (found?.freshness === "expired" || found?.freshness === "expiring") return true;
    if (found?.present) return false; // 이미 연결됨 → 건너뜀
    // 플랫폼 전용인데 그 플랫폼이 아니면 굳이 묻지 않는다.
    if (spec.requirement === "platform" && platforms.length > 0 && !platforms.includes(spec.platform!)) {
      return false;
    }
    return true;
  }).sort(
    (a, b) =>
      GROUP_ORDER[a.group] - GROUP_ORDER[b.group] ||
      REQ_ORDER[a.requirement] - REQ_ORDER[b.requirement],
  );
}
