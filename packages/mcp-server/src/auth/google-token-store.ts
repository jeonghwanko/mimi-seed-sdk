import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeCredentialJson } from '#core/atomic-write.js';
import { readCredentialFileSync } from '#core/credential-read.js';
import { PROFILE_ID } from '#core/project-accounts.js';
import { summarizeGrantedDomains } from './scopes.js';

// Primary config dir. Legacy `~/.preseed` is read as a fallback during the
// rebrand so existing auth sessions don't force a re-login; new writes go to
// the new dir.
const TOKEN_DIR = path.join(os.homedir(), '.mimi-seed');
const LEGACY_TOKEN_DIR = path.join(os.homedir(), '.preseed');
const TOKEN_PATH = path.join(TOKEN_DIR, 'tokens.json');
const LEGACY_TOKEN_PATH = path.join(LEGACY_TOKEN_DIR, 'tokens.json');
const CREDENTIALS_PATH = path.join(TOKEN_DIR, 'credentials.json');

export const GOOGLE_PROFILE_ID = PROFILE_ID;
export function googleProfilePath(profile: string): string {
  if (!GOOGLE_PROFILE_ID.test(profile)) throw new Error('Invalid Google profile ID: use lowercase letters, digits, _ or - (1–64 characters).');
  return path.join(TOKEN_DIR, 'google-profiles', `${profile}.json`);
}

type OAuthCredentials = { clientId: string; clientSecret: string };
type GoogleProfile = { credentials: OAuthCredentials; tokens: StoredTokens };
export function readProfile(profile: string): GoogleProfile | null {
  const file = googleProfilePath(profile);
  try { return JSON.parse(readCredentialFileSync(file)) as GoogleProfile; } catch { return null; } // 깨진 프로필은 '로그인 안 됨' — ensureFreshAccessToken 이 jsonFileProblem 으로 원인을 따로 알린다
}

/** Only safe metadata; never return tokens or OAuth client secrets to MCP callers. */
export function listGoogleProfiles() {
  const dir = path.join(TOKEN_DIR, 'google-profiles');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((file) => file.endsWith('.json') && GOOGLE_PROFILE_ID.test(file.slice(0, -5)))
    .sort().map((file) => {
      const profile = file.slice(0, -5);
      const tokens = readProfile(profile)?.tokens;
      return {
        profile,
        connected: !!tokens?.refresh_token,
        accountEmail: tokens?.accountEmail ?? null,
        youtubeChannel: tokens?.youtubeChannel ?? null,
      };
    });
}

export interface StoredTokens {
  youtubeChannel?: { id: string; title: string };
  access_token: string;
  refresh_token: string;
  token_type: string;
  expiry_date: number;
  /** 공백 구분 부여 스코프. 신규 도구(GA4 등) pre-flight 스코프 검사에 사용. 구 토큰은 undefined. */
  scope?: string;
  /**
   * 이 토큰이 속한 Google 계정 이메일. 로그인 시 id_token 에서 기록하고, 기록 전 토큰은
   * resolveAccountEmail() 이 tokeninfo 로 한 번 채운다. 표시·오류 안내용이며 인가 판단에 쓰지 않는다.
   */
  accountEmail?: string;
}

export function getStoredCredentials(profile?: string): OAuthCredentials | null {
  if (profile !== undefined) return readProfile(profile)?.credentials ?? null;
  if (!fs.existsSync(CREDENTIALS_PATH)) return null;
  try {
    const data = JSON.parse(readCredentialFileSync(CREDENTIALS_PATH));
    return { clientId: data.clientId, clientSecret: data.clientSecret };
  } catch {
    // 읽을 수 없으면 '미설정' — 깨진 파일은 mimi_seed_status 가 json-file 로 따로 보고한다
    return null;
  }
}

/**
 * The OAuth client for starting a login. A profile's own saved client wins. A profile that has never signed in falls
 * back to the default login's client: it is the same desktop app, just another Google account. Without this, the
 * first sign-in of a new profile (e.g. a separate YouTube channel) demanded the client environment variables again.
 */
export function loginOAuthClient(profile?: string): OAuthCredentials | null {
  return getStoredCredentials(profile) ?? (profile !== undefined ? getStoredCredentials() : null);
}

/** Google profiles whose stored grant includes YouTube upload (`youtube` domain). Safe metadata only. */
export function youtubeUploadProfiles(): Array<{ profile: string; channelTitle: string | null }> {
  return listGoogleProfiles()
    .filter(({ profile, connected }) =>
      connected && summarizeGrantedDomains(readProfile(profile)?.tokens?.scope).granted.includes('youtube'))
    // The title is channel-owner input: drop control characters before it reaches a terminal or an agent.
    .map(({ profile, youtubeChannel }) => ({
      profile,
      channelTitle: youtubeChannel?.title ? youtubeChannel.title.replace(/\p{Cc}/gu, '').slice(0, 60) || null : null,
    }));
}

export function saveCredentials(clientId: string, clientSecret: string) {
  writeCredentialJson(CREDENTIALS_PATH, { clientId, clientSecret });
}

/** getStoredTokens 가 읽는 파일 — 프로필이면 그 파일, 아니면 tokens.json (없으면 레거시 경로). */
export function googleTokenFilePath(profile?: string): string {
  if (profile !== undefined) return googleProfilePath(profile);
  return !fs.existsSync(TOKEN_PATH) && fs.existsSync(LEGACY_TOKEN_PATH) ? LEGACY_TOKEN_PATH : TOKEN_PATH;
}

export function getStoredTokens(profile?: string): StoredTokens | null {
  if (profile !== undefined) return readProfile(profile)?.tokens ?? null;
  const pathToRead = googleTokenFilePath();
  try {
    return JSON.parse(readCredentialFileSync(pathToRead));
  } catch {
    // 깨진 토큰은 '로그인 안 됨' — ensureFreshAccessToken 이 jsonFileProblem 으로 원인을 따로 알린다
    return null;
  }
}

/**
 * tokens.json mtime — 마지막 refresh 시각의 근사값.
 * (saveTokens 가 매번 writeCredentialJson 으로 갱신하므로 mtime ≈ 마지막 갱신/저장.)
 * Google refresh_token 은 7일(미인증 앱) ~ 6개월(인증 앱) 미사용 시 revoke 됨.
 * auth_status 응답 enrichment 에 사용.
 */
export function getTokensLastRefreshMs(profile?: string): number | null {
  const pathToRead = googleTokenFilePath(profile);
  try {
    return fs.statSync(pathToRead).mtimeMs;
  } catch {
    // 파일이 없으면 갱신 시각도 없다 — auth_status 표시용 부가 정보
    return null;
  }
}

// 원자적 교체가 특히 중요한 지점 — 이 함수는 access_token 만료 5분 전마다 다시 불리고,
// MCP 서버 인스턴스 여러 개와 CLI 가 같은 tokens.json 을 동시에 노린다.
export function saveTokens(tokens: StoredTokens, profile?: string, credentials?: OAuthCredentials) {
  if (profile !== undefined) {
    const creds = credentials ?? getStoredCredentials(profile);
    if (!creds) throw new Error(`Missing OAuth credentials for profile ${profile}. Sign in again.`);
    // Client credentials and tokens belong to one grant and commit together.
    writeCredentialJson(googleProfilePath(profile), { credentials: creds, tokens });
  } else {
    if (credentials) saveCredentials(credentials.clientId, credentials.clientSecret);
    writeCredentialJson(TOKEN_PATH, tokens);
  }
}
