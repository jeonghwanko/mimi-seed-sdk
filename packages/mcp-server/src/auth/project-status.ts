import { catalog } from '#core/lang.js';
import type { inspectAccounts } from '#core/project-accounts.js';
import { manifestServiceEntries, type ManifestLookup, type ManifestService, type ManifestServiceId } from '#core/project-manifest.js';
import type { OnestoreCredentialFile } from './onestore-auth.js';
import type { listRegisteredServiceAccounts } from './playstore-auth.js';
import { authMessages } from './messages.js';

/** 서비스별 식별자를 한 줄 detail 로 (예: "my-app-analytics / analytics_123456789"). */
function manifestServiceDetail(id: ManifestServiceId, svc: ManifestService): string {
  const parts: string[] = [];
  if (id === 'bigquery') {
    if (svc.projectId) parts.push(svc.projectId);
    if (svc.dataset) parts.push(svc.dataset);
  } else if (id === 'playstore') {
    if (svc.packageName) parts.push(svc.packageName);
  } else if (id === 'onestore') {
    if (svc.clientId) parts.push(svc.clientId);
    if (svc.packageName) parts.push(svc.packageName);
  } else if (id === 'appstore') {
    if (svc.keyId) parts.push(`keyId ${svc.keyId}`);
  } else if (id === 'jenkins') {
    if (svc.url) parts.push(svc.url);
  }
  return parts.join(' / ');
}

/** 매니페스트 한 서비스를 status 라인(들)으로 렌더. 미설정+필수면 명령 힌트를 붙인다. */
function renderManifestLine(
  id: ManifestServiceId,
  svc: ManifestService,
  connected: boolean,
  required: boolean,
): string {
  const label = id.padEnd(10);
  const detail = manifestServiceDetail(id, svc);
  const detailSuffix = detail ? ` (${detail})` : '';

  const m = authMessages().manifest;
  if (connected) return m.connected(label, detailSuffix);
  if (!required) {
    const note = svc.note ? ` — ${svc.note}` : '';
    return m.optional(label, detailSuffix, note);
  }
  // 매니페스트 서비스별 셋업 명령 — status/doctor 가 "정확한 다음 명령"으로 안내한다.
  const fix = authMessages().manifestFix[id](svc);
  const noteLine = svc.note ? `\n     ${svc.note}` : '';
  return m.missing(label, detailSuffix, fix, noteLine);
}

/** 깨진 프로젝트 매니페스트 안내 — reason 은 core 의 언어 중립 코드. */
const MF = catalog(
  {
    invalid: (file: string, reason: 'unreadable' | 'invalid-json' | 'not-an-object') =>
      `❌ 프로젝트 매니페스트를 읽을 수 없어 요구사항을 점검하지 못했습니다: ${file} (${
        { unreadable: '읽기 실패', 'invalid-json': 'JSON 형식 오류', 'not-an-object': '객체가 아님' }[reason]
      }) — 파일을 고친 뒤 다시 확인하세요.`,
  },
  {
    invalid: (file: string, reason: 'unreadable' | 'invalid-json' | 'not-an-object') =>
      `❌ Cannot read the project manifest, so its requirements were not checked: ${file} (${
        { unreadable: 'unreadable', 'invalid-json': 'invalid JSON', 'not-an-object': 'not an object' }[reason]
      }) — fix the file and check again.`,
  },
);

type Connections = Record<Exclude<ManifestServiceId, 'playstore' | 'onestore'>, boolean> & {
  playstore: ReturnType<typeof listRegisteredServiceAccounts>;
  onestore: OnestoreCredentialFile[];
};

function coversService(id: ManifestServiceId, svc: ManifestService, connections: Connections): boolean {
  if (id === 'playstore') {
    const { perPackage, default: fallback } = connections.playstore;
    if (!svc.packageName) return !!fallback?.clientEmail || perPackage.some((entry) => !!entry.clientEmail);
    // A broken package-specific key takes precedence over the default, just as in getServiceAccountJson.
    const selected = perPackage.find((entry) => entry.packageName === svc.packageName) ?? fallback;
    return !!selected?.clientEmail;
  }
  if (id === 'onestore') {
    return connections.onestore.some((entry) => entry.readable && (!svc.clientId || entry.clientId === svc.clientId));
  }
  return connections[id];
}

/** Use the same credential snapshot as the service summary. No credential files are read here. */
export function projectStatusLines(
  lookup: ManifestLookup,
  mapped: ReturnType<typeof inspectAccounts>,
  connections: Connections,
): string[] {
  if (lookup.state === 'missing') return [];
  if (lookup.state === 'invalid') return ['', MF().invalid(lookup.filePath, lookup.reason)];
  const { manifest } = lookup.loaded;
  const m = authMessages().status;
  const projName = manifest.displayName ?? manifest.project ?? m.thisProject;
  const reqLines: string[] = ['', m.reqHeader(projName)];
  let anyMissing = false;
  for (const row of mapped) {
    if (row.service === 'playstore') reqLines.push(row.error ? '❌ ' + row.label + ' — ' + row.error : '✅ ' + row.label + ' (local OAuth)');
    if (row.error) anyMissing = true;
  }

  for (const [id, svc] of manifestServiceEntries(manifest)) {
    if (mapped.some(row => row.service === id)) continue;
    const required = svc.required !== false;
    const connected = coversService(id, svc, connections);
    reqLines.push(renderManifestLine(id, svc, connected, required));
    if (required && !connected) anyMissing = true;
  }

  if (anyMissing) {
    reqLines.push('', ...m.teamHint);
  }
  return reqLines;
}
