import path from 'node:path';
import os from 'node:os';
import { inspectAccounts, projectAccounts } from '#core/project-accounts.js';
import { credentialStoreReport } from '#core/credential-store.js';
import { lookupProjectManifest } from '#core/project-manifest.js';
import { getAppStoreCredentials } from '../appstore/auth.js';
import { loadJenkinsConfig } from '../jenkins/config.js';
import { loadCiConfig } from '../ci/config.js';
import { loadConfig as loadGoogleAdsConfig } from '../googleads/config.js';
import { readPackageRootText } from '../lib/package-root.js';
import { findInvalidJsonFiles } from '../lib/json-file.js';
import { ensureFreshAccessToken, getStoredTokens, getTokensLastRefreshMs, resolveAccountEmail, youtubeUploadProfiles } from './google-auth.js';
import { summarizeGrantedDomains } from './scopes.js';
import { listRegisteredServiceAccounts } from './playstore-auth.js';
import { listOnestoreCredentialFiles } from './onestore-auth.js';
import { resolveBigQueryAuth } from './bigquery-auth.js';
import { formatLastRefreshHint } from './oauth-tools.js';
import { projectStatusLines } from './project-status.js';
import { authMessages } from './messages.js';

// 두 MCP 가 모두 'mimi-seed' 로 등록되는 환경에서 에이전트가 프로그램적으로
// 어느 서버인지 판별할 수 있도록 status 첫 줄에 자기소개를 넣는다.
const { version: PKG_VERSION } = JSON.parse(readPackageRootText('package.json')) as { version: string };

function youtubeStatus(mapped: ReturnType<typeof inspectAccounts>, oauthOk: boolean): string {
  const m = authMessages().status;
  const youtube = mapped.find(row => row.service === 'youtube');
  const grantedDomains = summarizeGrantedDomains(getStoredTokens()?.scope).granted;
  const youtubeGranted = grantedDomains.includes('youtube') || grantedDomains.includes('youtube_readonly');
  if (youtube) return youtube.error ? '❌ ' + youtube.label + ' — ' + youtube.error : '✅ ' + youtube.label + ' (local OAuth)';
  if (youtubeGranted && oauthOk) return grantedDomains.includes('youtube') ? m.youtubeUpload : m.youtubeRead;
  // The default login has no YouTube grant, but a named profile (the recommended setup) may.
  const profiles = youtubeUploadProfiles();
  return profiles.length > 0
    ? m.youtubeProfiles(
      profiles.map((p) => (p.channelTitle ? `${p.profile}: ${p.channelTitle}` : p.profile)).join(', '))
    : m.youtubeMissing;
}

function playStatus(saInfo: ReturnType<typeof listRegisteredServiceAccounts>): string {
  const m = authMessages().status;
  const saCount = saInfo.perPackage.length + (saInfo.default ? 1 : 0);
  // listRegisteredServiceAccounts 는 읽을 수 없는 키 파일을 clientEmail: null 로 준다 — 파일이 있다고 ✅ 로 보이면
  // 그 패키지의 SA 호출이 실패할 때까지 모른다. 깨진 것을 세어 따로 밝힌다.
  const brokenSa = [
    ...saInfo.perPackage.filter((p) => !p.clientEmail).map((p) => p.packageName),
    ...(saInfo.default && !saInfo.default.clientEmail ? ['(default)'] : []),
  ];
  if (brokenSa.length > 0) return m.playBroken(brokenSa.length, saCount, brokenSa.join(', '));
  if (saCount === 0) return m.playMissing;
  const pkgs = saInfo.perPackage.map((p) => p.packageName).join(', ');
  return m.playOk(saCount, pkgs || saInfo.default?.clientEmail || '(default)');
}

function onestoreStatus(oneCreds: ReturnType<typeof listOnestoreCredentialFiles>): string {
  const m = authMessages().status;
  const unreadable = oneCreds.filter((c) => !c.readable);
  if (unreadable.length > 0) {
    return m.onestoreBroken(unreadable.length, oneCreds.length, unreadable.map((c) => c.clientId).join(', '));
  }
  return oneCreds.length > 0 ? m.onestoreOk(oneCreds.map((c) => c.clientId).join(', ')) : m.onestoreMissing;
}

function bigQueryStatus(): { connected: boolean; line: string } {
  const m = authMessages().status;
  try {
    const auth = resolveBigQueryAuth();
    if (auth?.source === 'service-account') return { connected: true, line: m.bqSa(auth.clientEmail ?? '') };
    if (auth?.source === 'user-oauth') return { connected: true, line: m.bqOauth };
    return { connected: false, line: m.bqMissing };
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    return { connected: false, line: problem ? `❌ BigQuery          — ${problem}` : m.bqMissing };
  }
}

function credentialStorageLines(): string[] {
  const m = authMessages().status;
  const lines: string[] = [];
  // 깨진 설정 파일 — 로더는 "없음"과 "깨짐"을 둘 다 null 로 돌려주므로 위 줄들은 ❌ 미설정으로만 보인다.
  // 어느 파일이 왜 못 읽히는지는 여기서 따로 밝힌다 (잘린 쓰기 · 손으로 고친 문법 오류 · 권한).
  const invalidFiles = findInvalidJsonFiles(path.join(os.homedir(), '.mimi-seed'));
  if (invalidFiles.length > 0) {
    lines.push('', m.invalidHeader);
    for (const { file, reason } of invalidFiles) lines.push(`❌ ${file}`, m.invalidReason(reason));
    lines.push(m.invalidFix);
  }

  // 저장 방식 — 봉투 파일이 있을 때만 키 저장소를 부른다(키를 만들지는 않는다). 잠긴 파일은 위에서 이미 짚는다.
  const store = credentialStoreReport();
  const sealed = store.files.filter((f) => f.state === 'encrypted').length;
  const plain = store.files.filter((f) => f.state === 'plaintext').length;
  lines.push('', store.effective === 'file' && sealed === 0 ? m.storePlain : m.storeEncrypted(sealed, store.effective === 'file' ? 0 : plain));
  return lines;
}

/** Describe the active server at call time, including the connected client's approval support. */
export async function connectionStatus(server: { toolsets: string; approval: string }): Promise<string[]> {
  const m = authMessages().status;
  const lines: string[] = [
    m.header(PKG_VERSION),
    // 도메인을 꺼 둔 서버에서 "도구가 없다" 를 연결 문제로 오해하지 않게 켜진 toolset 을 밝힌다.
    `🧰 Toolsets: ${server.toolsets}`,
    // 승인 게이트가 이 클라이언트에서 실제로 동작하는지 — 설정만 보고는 알 수 없다 (클라이언트 지원에 달림).
    `🛡️ Approval: ${server.approval}`,
    m.measurement,
    '',
  ];

  const oauthResult = await ensureFreshAccessToken();
  const oauthOk = oauthResult.status === 'fresh' || oauthResult.status === 'refreshed';
  if (oauthOk) {
    const min = Math.round(oauthResult.msUntilExpiry / 60_000);
    const hint = formatLastRefreshHint(getTokensLastRefreshMs());
    // 계정을 함께 보여야 "다른 계정으로 로그인돼 있음" 을 여기서 알아챈다.
    const account = (await resolveAccountEmail()) ?? m.accountUnknown;
    lines.push(m.oauthOk(account, min, hint.label));
    if (hint.recommendation) lines.push(`   ${hint.recommendation}`);
  } else {
    lines.push(m.oauthMissing);
  }

  const manifestLookup = lookupProjectManifest();
  const loaded = manifestLookup.state === 'ok' ? manifestLookup.loaded : null;
  const mapped = loaded ? inspectAccounts(projectAccounts(loaded.manifest)) : [];
  lines.push(youtubeStatus(mapped, oauthOk));

  const playstore = listRegisteredServiceAccounts();
  const onestore = listOnestoreCredentialFiles();
  const asc = getAppStoreCredentials();
  const jenkins = loadJenkinsConfig();
  const ci = loadCiConfig();
  const gads = loadGoogleAdsConfig();
  const bigquery = bigQueryStatus();
  lines.push(
    playStatus(playstore),
    onestoreStatus(onestore),
    asc ? m.ascOk(asc.keyId) : m.ascMissing,
    jenkins ? m.jenkinsOk(jenkins.url) : m.jenkinsMissing,
    ci ? `✅ CI               — ${ci.provider} (${ci.owner}/${ci.repo})` : m.ciMissing,
    gads ? m.gadsOk(gads.customerId) : m.gadsMissing,
    bigquery.line,
    '',
    m.socialServer,
    ...credentialStorageLines(),
  );

  // Play service accounts are optional for local OAuth users.
  const missing: string[] = [];
  if (!oauthOk) missing.push(m.nextOauth);
  if (!asc) missing.push(m.nextAsc);
  lines.push('', ...(missing.length ? [m.nextHeader, ...missing] : [m.allDone]));

  lines.push(...projectStatusLines(manifestLookup, mapped, {
    oauth: oauthOk, playstore, onestore, appstore: !!asc, jenkins: !!jenkins, bigquery: bigquery.connected,
  }));
  return lines;
}
