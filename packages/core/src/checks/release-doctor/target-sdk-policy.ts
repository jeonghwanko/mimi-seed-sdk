// Convert the evidence from all modules and the script inventory into one policy finding.
import type { ReleaseDoctorFinding, TargetSdkModuleVerdict } from './types.js';

const TARGET_SDK_POLICY = [
  { effectiveDate: '2025-08-31', minimum: 35 },
  { effectiveDate: '2026-08-31', minimum: 36 },
] as const;

export const TARGET_SDK_SOURCE = 'https://support.google.com/googleplay/android-developer/answer/11926878';

export function targetPolicy(now: Date): { minimum: number | null; scheduleCurrent: boolean; effectiveDate?: string } {
  const today = now.toISOString().slice(0, 10);
  const current = [...TARGET_SDK_POLICY].filter((row) => row.effectiveDate <= today).at(-1);
  const refreshAfter = `${Number(TARGET_SDK_POLICY.at(-1)!.effectiveDate.slice(0, 4)) + 1}-08-31`;
  return {
    minimum: current?.minimum ?? null,
    scheduleCurrent: today <= refreshAfter,
    effectiveDate: current?.effectiveDate,
  };
}

export function targetSdkFinding(
  policy: ReturnType<typeof targetPolicy>,
  verdicts: TargetSdkModuleVerdict[],
  netIssues: string[],
  supplementalEvidence: Array<{ file: string; value: number }>,
): ReleaseDoctorFinding {
  // Without a Gradle app module (Expo CNG, Unity), the supplemental evidence alone decides.
  const values = [...supplementalEvidence, ...verdicts.flatMap((verdict) => verdict.values)];
  const unresolvedModules = verdicts.filter((verdict) => !verdict.resolved);

  if (!policy.scheduleCurrent || policy.minimum === null) {
    return {
      code: 'TARGET_SDK_POLICY_REFRESH_REQUIRED',
      severity: 'warning',
      title: 'Target API policy table needs a refresh',
      detail: 'The embedded Google Play Target API schedule is no longer current enough for a definitive result.',
      action: 'Check the current Google Play Target API requirement before submission.',
      sourceUrl: TARGET_SDK_SOURCE,
      ko: {
        title: 'Target API 정책표 갱신 필요',
        detail: '내장된 Google Play Target API 일정만으로는 현재 제출 요건을 확정할 수 없습니다.',
        action: '제출 전에 최신 Google Play Target API 요구사항을 확인하세요.',
      },
    };
  }

  // Blockers win: a value proven below the minimum for a judged module is reported even next to unresolved ones.
  const below = values.filter((row) => row.value < policy.minimum!);
  if (below.length > 0) {
    const first = [...below].sort((left, right) => left.value - right.value)[0];
    return {
      code: 'TARGET_SDK_BELOW_MINIMUM',
      severity: 'blocker',
      title: `Android targetSdk ${first.value} is below the submission minimum`,
      detail: `Google Play requires targetSdk ${policy.minimum} or newer for new apps and updates after ${policy.effectiveDate}.`,
      action: `Upgrade targetSdk to ${policy.minimum} or newer and test the release build.`,
      file: first.file,
      sourceUrl: TARGET_SDK_SOURCE,
      ko: {
        title: `Android targetSdk ${first.value}은 현재 제출 기준 미달`,
        detail: `${policy.effectiveDate} 이후 신규 앱과 업데이트는 targetSdk ${policy.minimum} 이상이어야 합니다.`,
        action: `targetSdk를 ${policy.minimum} 이상으로 올리고 릴리스 빌드를 테스트하세요.`,
      },
    };
  }

  if (unresolvedModules.length > 0 || netIssues.length > 0 || values.length === 0) {
    const reasons = [
      ...unresolvedModules.flatMap((verdict) => verdict.unresolved.map((reason) => `${verdict.module}: ${reason}`)),
      ...netIssues,
    ];
    const listed = reasons.length > 3 ? `${reasons.slice(0, 3).join('; ')}; +${reasons.length - 3}` : reasons.join('; ');
    return {
      code: 'TARGET_SDK_UNRESOLVED',
      severity: 'warning',
      title: 'Android targetSdk could not be resolved locally',
      detail: listed
        ? `Not every targetSdk setting could be evaluated from the repository: ${listed}.`
        : 'No literal targetSdk value was found in the scanned Gradle files.',
      action: `Resolve the release variant and confirm targetSdk ${policy.minimum} or newer before submission.`,
      sourceUrl: TARGET_SDK_SOURCE,
      ko: {
        title: 'Android targetSdk 값을 로컬에서 확정하지 못함',
        detail: listed
          ? `저장소만으로 계산할 수 없는 targetSdk 설정이 있습니다: ${listed}.`
          : '검사한 Gradle 파일에서 숫자로 된 targetSdk 값을 찾지 못했습니다.',
        action: `릴리스 variant의 값을 확인해 targetSdk ${policy.minimum} 이상인지 검증하세요.`,
      },
    };
  }

  const lowest = [...values].sort((left, right) => left.value - right.value)[0];
  return {
    code: 'TARGET_SDK_OK',
    severity: 'info',
    title: `Android targetSdk ${lowest.value} meets the current minimum`,
    detail: `Every app module's targetSdk was resolved and every targetSdk setting in scope was recognised; the lowest is at least ${policy.minimum}.`,
    file: lowest.file,
    sourceUrl: TARGET_SDK_SOURCE,
    ko: {
      title: `Android targetSdk ${lowest.value}은 현재 제출 기준 충족`,
      detail: `모든 앱 모듈의 targetSdk를 확인했고 검사 범위의 targetSdk 설정을 모두 인식했으며, 가장 낮은 값이 현재 최소값 ${policy.minimum} 이상입니다.`,
    },
  };
}
