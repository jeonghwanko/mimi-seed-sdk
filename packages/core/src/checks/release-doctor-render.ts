import type { ReleaseDoctorFinding, ReleaseDoctorReport } from './release-doctor.js';

const COPY = {
  ko: {
    title: 'Mimi Seed Release Doctor — 로그인 없는 출시 점검',
    platforms: '감지 플랫폼',
    summary: (blockers: number, warnings: number) => `결과: 블로커 ${blockers} · 경고 ${warnings}`,
    // `확인` alone reads as "confirmed"; an undecided check must say it still needs checking.
    labels: { blocker: '블로커', warning: '경고', info: '정보', unresolved: '확인 필요' },
    evidence: '근거',
    action: '조치',
    source: '출처',
    checked: '이번에 검사한 항목',
    connected: '스토어 연결 후 추가 검사',
    connectedChecks: [
      '스토어 등록정보와 스크린샷',
      '업로드된 빌드의 존재 여부와 처리 상태',
      'App Store 연령등급 응답과 Google Play 선언',
      '심사 제출과 단계적 출시 상태',
    ],
    ready: '로컬 검사에서 제출 차단 요인을 찾지 못했습니다.',
    incomplete: (count: number, codes: string) =>
      `블로커는 찾지 못했지만 로컬 검사가 끝나지 않았습니다: ${count}개 항목을 확정하지 못했습니다(${codes}). 위의 [확인 필요]·[경고] 항목을 직접 확인하기 전에는 제출 가능하다고 보지 마세요.`,
    partial: '이 결과는 저장소의 결정적 증거만 검사합니다. 스토어 상태는 연결 후 별도로 확인합니다.',
  },
  en: {
    title: 'Mimi Seed Release Doctor — no-login release check',
    platforms: 'Platforms',
    summary: (blockers: number, warnings: number) => `Result: ${blockers} blockers · ${warnings} warnings`,
    labels: { blocker: 'BLOCKER', warning: 'WARNING', info: 'INFO', unresolved: 'NEEDS CHECK' },
    evidence: 'Evidence',
    action: 'Action',
    source: 'Source',
    checked: 'Checked in this run',
    connected: 'Checked after connecting stores',
    connectedChecks: undefined,
    ready: 'No submission blocker was found by the local checks.',
    incomplete: (count: number, codes: string) =>
      `No blocker was found, but the local check is incomplete: ${count} item(s) could not be resolved (${codes}). Do not treat this as clear until you have checked the NEEDS CHECK and WARNING items above.`,
    partial: 'This report checks deterministic repository evidence only. Store state is checked separately after connection.',
  },
} as const;

// `coverage.checked` is part of the JSON report (English, stable). Korean output translates the known rows and
// falls back to the English row, so a check added in core without a translation still shows up instead of vanishing.
const CHECKED_KO: Record<string, string> = {
  'mobile project and app identifier detection': '모바일 프로젝트와 앱 식별자 감지',
  'Android targetSdk policy': 'Android targetSdk 정책',
  'Google Play Billing dependency policy': 'Google Play Billing 의존성 정책',
  'App Store Connect Xcode / SDK minimum (pinned build tooling)': 'App Store Connect Xcode / SDK 최소 버전 (고정된 빌드 도구 기준)',
  'Firebase Cloud Messaging legacy API usage': 'Firebase Cloud Messaging 구형 API 사용',
};

function checkedLabel(item: string, lang: 'ko' | 'en'): string {
  if (lang === 'en') return item;
  const truncated = /^Firebase Cloud Messaging legacy API usage \(first (\d+) source files\)$/.exec(item);
  if (truncated) return `Firebase Cloud Messaging 구형 API 사용 (소스 파일 앞 ${truncated[1]}개만)`;
  return CHECKED_KO[item] ?? item;
}

function renderFinding(
  finding: ReleaseDoctorFinding,
  copy: typeof COPY.ko | typeof COPY.en,
  lang: 'ko' | 'en',
  unresolved: ReadonlySet<string>,
): string[] {
  const localized = lang === 'ko' ? finding.ko : undefined;
  const label = finding.severity === 'info' && unresolved.has(finding.code)
    ? copy.labels.unresolved
    : copy.labels[finding.severity];
  const lines = [
    `[${label}] ${localized?.title ?? finding.title}`,
    `  ${localized?.detail ?? finding.detail}`,
  ];
  if (finding.file) lines.push(`  ${copy.evidence}: ${finding.file}`);
  const action = localized?.action ?? finding.action;
  if (action) lines.push(`  ${copy.action}: ${action}`);
  if (finding.sourceUrl) lines.push(`  ${copy.source}: ${finding.sourceUrl}`);
  return lines;
}

export function renderReleaseDoctor(report: ReleaseDoctorReport, lang: 'ko' | 'en'): string {
  const copy = COPY[lang];
  // Reports from older versions (and mocks) may not carry `coverage.unresolved`.
  const unresolved = new Set(report.coverage.unresolved ?? []);
  const lines = [
    '',
    copy.title,
    report.projectPath,
    `${copy.platforms}: ${report.platforms.length ? report.platforms.join(' + ') : '-'}`,
    copy.summary(report.counts.blocker, report.counts.warning),
    '',
  ];
  const checked = report.coverage.checked ?? [];
  if (checked.length > 0) lines.push(`${copy.checked}:`, ...checked.map((item) => `  - ${checkedLabel(item, lang)}`), '');
  for (const finding of report.findings) lines.push(...renderFinding(finding, copy, lang, unresolved), '');
  if (report.counts.blocker === 0) {
    lines.push(unresolved.size > 0
      ? `! ${copy.incomplete(unresolved.size, [...unresolved].join(', '))}`
      : `✓ ${copy.ready}`, '');
  }
  const connectedChecks = copy.connectedChecks ?? report.coverage.requiresStoreConnection;
  lines.push(copy.partial, '', `${copy.connected}:`, ...connectedChecks.map((item) => `  - ${item}`), '');
  return lines.join('\n');
}
