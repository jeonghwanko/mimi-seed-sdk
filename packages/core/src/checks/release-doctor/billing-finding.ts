import { type BillingComplianceResult, type BillingEvidence, reactNativeIapUpgradeTarget } from '../billing.js';
import type { ReleaseDoctorFinding } from './types.js';
import { summarizeList } from './util.js';

/** Evidence rows with the ones below the submission minimum first (they are what a blocker is about). */
function billingEvidenceRows(billing: BillingComplianceResult) {
  const minimum = billing.policy.minimumSupportedMajor;
  const failing = (row: BillingComplianceResult['evidence'][number]) =>
    minimum !== null && row.version !== undefined && Number.parseInt(row.version, 10) < minimum;
  return [...billing.evidence.filter(failing), ...billing.evidence.filter((row) => !failing(row))];
}

function billingEvidenceText(evidence: BillingEvidence[]): string {
  const rows = evidence.map((row) => {
    const what = row.expression
      ? `${row.expression}${row.version && !row.expression.includes(row.version) ? ` = ${row.version}` : ''}`
      : `${row.module}:${row.version ?? '?'}`;
    return `${row.file} (${what})`;
  });
  return summarizeList(rows, '; ');
}

/** The Release Doctor finding for a Billing result, with the evidence in both languages and a status-specific action. */
export function billingFinding(billing: BillingComplianceResult, hasUnreadPaths: boolean): ReleaseDoctorFinding | undefined {
  const { status } = billing;
  // With no evidence, unread paths are already covered by SCAN_PATHS_NOT_READ.
  if (status === 'not_used' || (hasUnreadPaths && billing.evidence.length === 0)) return undefined;

  const rows = billingEvidenceRows(billing);
  const versions = billing.detectedVersions.join(', ');
  const evidence = billingEvidenceText(rows);
  const minimum = billing.policy.minimumSupportedMajor;
  const schedule = (major: number | null) => billing.policy.knownSchedule.find((row) => row.major === major);
  const unreadOnly = status === 'unresolved' && billing.unreadPaths.length > 0
    && (billing.evidence.length === 0 || (billing.policy.scheduleCurrent && billing.evidence.every((row) => Number.isFinite(Number.parseInt(row.version ?? '', 10)))));
  const iapTarget = minimum === null ? undefined : reactNativeIapUpgradeTarget(minimum);
  const iapBelow = minimum !== null && billing.evidence.some((row) => row.wrapper?.name === 'react-native-iap'
    && row.version !== undefined && Number.parseInt(row.version, 10) < minimum);
  const belowMajors = minimum === null ? [] : [...new Set(billing.detectedVersions
    .map((version) => Number.parseInt(version, 10))
    .filter((major) => Number.isFinite(major) && major < minimum))].sort((left, right) => left - right);

  const copy = {
    pass: {
      title: 'Google Play Billing version is supported',
      koTitle: 'Google Play Billing 버전 기준 충족',
      koDetail: `감지된 Billing Library ${versions}은 현재 제출 기준을 충족합니다.`,
      action: undefined,
      koAction: undefined,
    },
    warning: {
      title: 'Google Play Billing Library is supported, but its major is next to be deprecated',
      koTitle: 'Google Play Billing Library는 지원되지만 다음 지원 종료 대상',
      koDetail: `감지된 Billing Library ${versions}은 현재 지원되지만 다음 지원 종료 대상입니다.`,
      action: billing.actions.join(' ') || undefined,
      koAction: schedule(minimum) ? `${schedule(minimum)!.submissionDeadline} 전에 업그레이드를 계획하세요.` : undefined,
    },
    blocker: {
      title: 'Google Play Billing Library is below the submission minimum',
      koTitle: 'Google Play Billing Library가 제출 최소 버전 미달',
      koDetail: `감지된 Billing Library ${billing.detectedVersions.filter((version) => Number.parseInt(version, 10) < (minimum ?? 0)).join(', ')}은 현재 제출 최소 major ${minimum}보다 낮습니다.`,
      action: billing.actions.join(' '),
      koAction: [
        '새 앱이나 업데이트를 제출하기 전에 지원되는 Billing Library로 업그레이드하세요.',
        iapBelow && iapTarget
          ? `react-native-iap가 Billing을 간접적으로 포함합니다: ${iapTarget.version} 이상(Billing ${iapTarget.billing})으로 올리세요. major 업그레이드이므로 마이그레이션 가이드를 따르세요.`
          : '',
        ...belowMajors.map((major) => schedule(major)
          ? `Billing Library ${major}: 기본 마감일 ${schedule(major)!.submissionDeadline}, 연장 마감일 ${schedule(major)!.extensionDeadline}(Play Console에서 연장을 받은 경우에만).`
          : `Billing Library ${major}: 마감일이 내장된 공식 표보다 이르므로 유효한 연장이 있다고 가정하지 마세요.`),
      ].filter(Boolean).join(' '),
    },
    // Nothing found, or every version resolved: the result is unresolved only because part of the tree was not read.
    unresolved: unreadOnly
      ? {
        title: 'Google Play Billing could not be checked in every folder',
        koTitle: '일부 폴더의 Google Play Billing 의존성을 확인하지 못함',
        koDetail: billing.detectedVersions.length > 0
          ? `감지된 Billing Library ${versions}은 현재 제출 기준을 충족하지만, 읽지 못한 경로가 있어 전체를 확인하지 못했습니다.`
          : '읽지 못한 경로가 있어 Billing 의존성 전체를 확인하지 못했습니다.',
        action: billing.actions.join(' '),
        koAction: '읽지 못한 경로의 권한을 고치거나(또는 프로젝트 경로를 앱으로 좁혀) 다시 검사하세요.',
      }
      : !billing.policy.scheduleCurrent
      ? {
        title: 'Google Play Billing policy table needs a refresh',
        koTitle: 'Google Play Billing 정책표 갱신 필요',
        koDetail: `내장된 공식 일정은 Billing Library ${billing.policy.latestKnownMajor}에서 끝나므로 현재 정책을 출처에서 다시 확인해야 합니다.`,
        action: billing.actions.join(' '),
        koAction: '공식 Billing 지원 중단 표를 확인하고, 이 결과를 믿기 전에 Mimi Seed를 업데이트하세요.',
      }
      : {
        title: 'Google Play Billing version could not be resolved locally',
        koTitle: 'Google Play Billing 버전을 로컬에서 확정하지 못함',
        koDetail: 'Billing 의존성은 찾았지만 버전을 정적으로 확정하지 못했습니다.',
        action: billing.actions.join(' '),
        koAction: '보고된 Gradle/version catalog 표현식을 확인하거나 선언된 IAP 패키지를 설치한 뒤 다시 검사하세요.',
      },
  }[status];
  const unreadKo = billing.unreadPaths.length === 0 ? ''
    : unreadOnly ? ` 읽지 못한 경로: ${summarizeList(billing.unreadPaths)}.`
    : ` 읽지 못한 경로가 있어 그 안의 Billing 의존성은 확인하지 못했습니다: ${summarizeList(billing.unreadPaths)}.`;

  return {
    code: `BILLING_${status.toUpperCase()}`,
    severity: status === 'blocker' ? 'blocker' : status === 'pass' ? 'info' : 'warning',
    title: copy.title,
    detail: evidence ? `${billing.summary} Evidence: ${evidence}.` : billing.summary,
    action: copy.action,
    file: rows[0]?.file,
    sourceUrl: billing.policy.sourceUrl,
    ko: {
      title: copy.koTitle,
      detail: `${copy.koDetail}${unreadKo}${evidence ? ` 근거: ${evidence}.` : ''}`,
      action: copy.koAction,
    },
  };
}
