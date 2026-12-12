import { catalog } from '#core/lang.js';
import { isRiskCheckIncomplete, type SubmissionRisk } from './release-readiness.js';

// Keep the tool handlers, release plans and submission checks on the same entry point.
export { checkPlayStoreRisks, checkPlayStoreRisksInEdit, findPlayTargetReleases } from './playstore-risks.js';
export { appStoreBuildRisk, checkAppStoreVersionRisks } from './appstore-risks.js';
export type { AppStorePolicy } from './appstore-policy-risks.js';

const R = catalog(
  {
    noRisks: (platform: string) => `✅ ${platform} — 제출 위험 요소 없음`,
    header: (platform: string, n: number) => `📊 ${platform} 제출 위험 분석 (${n}건)\n`,
    blockers: (n: number) => `🚫 블로커 ${n}건 — 반드시 수정해야 제출 가능:`,
    warnings: (n: number) => `⚠ 경고 ${n}건 — 강력 권장:`,
    incomplete: '⛔ 점검 미완료 — 조회 실패를 해결한 뒤 다시 점검하세요.',
    noBlockers: '✅ 블로커 없음 — 경고 항목 검토 후 제출 가능',
  },
  {
    noRisks: (platform: string) => `✅ ${platform} — no submission risks`,
    header: (platform: string, n: number) => `📊 ${platform} submission risk analysis (${n})\n`,
    blockers: (n: number) => `🚫 ${n} blocker(s) — must be fixed before submission:`,
    warnings: (n: number) => `⚠ ${n} warning(s) — strongly recommended:`,
    incomplete: '⛔ Check incomplete — resolve the lookup failures and check again.',
    noBlockers: '✅ No blockers — can submit after reviewing the warnings',
  },
);

export function formatRisks(risks: SubmissionRisk[], platform: string): string {
  if (risks.length === 0) return R().noRisks(platform);

  const blockers = risks.filter((r) => r.level === 'blocker');
  const warnings = risks.filter((r) => r.level === 'warning');

  const lines: string[] = [R().header(platform, risks.length)];

  if (blockers.length) {
    lines.push(R().blockers(blockers.length));
    for (const r of blockers) {
      lines.push(`  • [${r.code}] ${r.title}\n    ${r.detail}${r.fixUrl ? `\n    → ${r.fixUrl}` : ''}`);
    }
    lines.push('');
  }
  if (warnings.length) {
    lines.push(R().warnings(warnings.length));
    for (const r of warnings) {
      lines.push(`  • [${r.code}] ${r.title}\n    ${r.detail}`);
    }
    lines.push('');
  }
  if (risks.some(isRiskCheckIncomplete)) {
    lines.push(R().incomplete);
  } else if (blockers.length === 0) {
    lines.push(R().noBlockers);
  }

  return lines.join('\n');
}
