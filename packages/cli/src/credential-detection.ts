// 로컬 파일과 환경변수만 검사한다. 네트워크 검증과 저장은 각 서비스의 인증 명령이 맡는다.
import fs from "node:fs";
import path from "node:path";
import { consoleBase, consoleUrl } from "#core/console-url.js";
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
import { catalog, t } from "./i18n.js";
import type { CredSpec, Detected } from "./credential-types.js";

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

function unusable(file: string, read: { state: "invalid" | "locked"; reason: string }): NonNullable<Detected["invalid"]> {
  return read.state === "locked" ? { file, reason: read.reason, locked: true } : { file, reason: read.reason };
}

export function fileProblem(displayFile: string, home: string): Detected["invalid"] {
  if (!displayFile.startsWith("~/")) return undefined;
  const file = path.join(home, displayFile.slice(2));
  const read = readJsonFile(file);
  return read.state === "invalid" || read.state === "locked" ? unusable(file, read) : undefined;
}

/**
 * 탐지 결과가 "없음"인데 그 자격증명의 JSON 파일이 실제로는 있고 깨져 있으면, 그 사실을 Detected.invalid 로 싣는다.
 * 개별 detect() 를 하나하나 고치지 않고 한 곳에서 한다 — spec.file 이 곧 그 자격증명의 파일이다.
 */
export function withFileCheck(spec: CredSpec, home: string, startDir: string): Detected {
  const detected = spec.detect(home, startDir);
  if (detected.present || detected.invalid || !spec.file?.endsWith(".json")) return detected;
  const invalid = fileProblem(spec.file, home);
  return invalid ? { ...detected, invalid } : detected;
}

export function mimiSeed(home: string): Detected {
  if (process.env.MIMI_SEED_TOKEN) {
    return consoleBase(process.env.MIMI_SEED_WEB_BASE) ? { present: true, detail: "MIMI_SEED_TOKEN (env)" } : { present: false };
  }
  const cfg = readJson<{ prefix?: string; webBase?: string; endpoint?: string }>(home, "config.json");
  return cfg?.prefix && consoleBase(cfg.webBase) && consoleUrl(cfg.endpoint) ? { present: true, detail: `${cfg.prefix}…` } : { present: false };
}

export function oauth(home: string): Detected {
  return { present: hasFile(home, "tokens.json") };
}

export function appStore(home: string): Detected {
  const cfg = readJson<{ keyId?: string; issuerId?: string }>(home, "appstore.json");
  return cfg ? {
    present: true,
    detail: cfg.keyId ? `keyId ${cfg.keyId}` : undefined,
    identity: Object.fromEntries([
      ["keyId", cfg.keyId],
      ["issuerId", cfg.issuerId],
    ].filter((entry): entry is [string, string] => typeof entry[1] === "string")),
  } : { present: false };
}

/** Play SA 는 기본 파일과 패키지별 디렉토리 **양쪽**을 봐야 한다. */
/** 읽을 수 있는 패키지별 SA 키가 있으면 connected, 없고 깨진 키가 있으면 그 첫 파일의 손상 정보. */
export function playStore(home: string): Detected {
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

export function oneStore(home: string): Detected {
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

export function bigQuery(home: string): Detected {
  return { present: anyFileStarting(home, "bigquery") };
}

export function drive(home: string): Detected {
  if (process.env.MIMI_SEED_DRIVE_SA_JSON?.trim()) return { present: true, detail: "MIMI_SEED_DRIVE_SA_JSON (env)" };
  return { present: hasFile(home, "drive-service-account.json") };
}

export function ci(home: string, want: "github" | "gitlab"): Detected {
  const ci = readJson<{ provider?: string; owner?: string; repo?: string }>(home, "ci.json");
  if (!ci || ci.provider !== want) return { present: false };
  return { present: true, detail: ci.owner && ci.repo ? `${ci.owner}/${ci.repo}` : undefined };
}

export function jenkins(home: string): Detected {
  const cfg = readJson<{ url?: string }>(home, "jenkins.json");
  return cfg?.url ? { present: true, detail: cfg.url } : { present: false };
}

export function googleAds(home: string): Detected {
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
}

/** Upload scope requested by the `youtube` auth domain (mcp-server `auth/scopes.ts`). */
const YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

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
export function youtube(home: string): Detected {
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

// .mimi-seed.json socialProfiles 검증 문구 — 규칙은 core 한 곳, 문구는 CLI 가 예전부터 쓰던 영어 그대로.
const SOCIAL_PROFILE_MESSAGES: SocialProfileMessages = {
  notAnObject: `${MANIFEST_FILENAME} socialProfiles must be an object`,
  invalidId: (platform) => `${MANIFEST_FILENAME} socialProfiles.${platform} must be a safe 1-64 character profile id`,
};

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

export function facebook(home: string): Detected {
  return detectSocialToken(home, "facebook.json", "pageId", "pageAccessToken");
}

export function projectSocialToken(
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

const messages = catalog(
  { autoRefresh: (id: string) => `${id} (access token 자동 갱신 예정)` },
  { autoRefresh: (id: string) => `${id} (access token will refresh automatically)` },
);

export function tiktok(home: string): Detected {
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
    return { present: true, detail: messages().autoRefresh(cfg.openId), freshness: "fresh", daysRemaining };
  }
  return { present: true, detail: cfg.openId, freshness: "fresh", daysRemaining };
}

export function anthropic(): Detected {
  return { present: Boolean(process.env.ANTHROPIC_API_KEY) };
}
