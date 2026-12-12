import type { ThirdPartyScriptNote } from './gradle-apply.js';
import { specializedAndroidModules, type DetectedProject } from './project.js';
import { TARGET_SDK_SOURCE, targetPolicy, targetSdkFindings } from './target-sdk.js';
import { collectTargetSdkInputs } from './target-sdk-inputs.js';
import type { ProjectFile, ReleaseDoctorFinding, ReleaseDoctorReport } from './types.js';
import { moduleDir, summarizeList, unique } from './util.js';

function packageFindings(detected: DetectedProject): ReleaseDoctorFinding[] {
  const findings: ReleaseDoctorFinding[] = [];
  if (detected.androidPackageNames.length === 0) {
    const expressions = unique(detected.androidPackageExpressions.map((row) => `${row.expression} (${row.file})`));
    const listed = summarizeList(expressions);
    findings.push({
      code: 'ANDROID_PACKAGE_UNRESOLVED',
      severity: 'warning',
      title: 'Android application ID could not be resolved',
      detail: listed
        ? `The app module sets applicationId through an expression Release Doctor cannot evaluate statically: ${listed}. The Target API and Billing checks still ran.`
        : 'The Android project was detected, but no literal applicationId or Expo android.package was found.',
      action: 'Confirm the release variant applicationId before connecting Google Play.',
      file: detected.androidPackageExpressions[0]?.file,
      ko: {
        title: 'Android application ID를 확정하지 못함',
        detail: listed
          ? `앱 모듈이 정적으로 계산할 수 없는 표현식으로 applicationId를 지정합니다: ${listed}. Target API와 Billing 검사는 그대로 실행했습니다.`
          : 'Android 프로젝트는 감지했지만 applicationId 또는 Expo android.package의 문자열 값을 찾지 못했습니다.',
        action: 'Google Play 연결 전에 릴리스 variant의 applicationId를 확인하세요.',
      },
    });
  } else {
    findings.push({
      code: 'ANDROID_PACKAGE_FOUND',
      severity: 'info',
      title: 'Android application ID detected',
      detail: detected.androidPackageNames.join(', '),
      ko: {
        title: 'Android application ID 감지 완료',
        detail: detected.androidPackageNames.join(', '),
      },
    });
    if (detected.androidPackageNames.length > 1) {
      findings.push({
        code: 'MULTIPLE_ANDROID_APPLICATION_IDS',
        severity: 'warning',
        title: 'Multiple Android application IDs share this scan scope',
        detail: 'Repository-wide Target API and Billing evidence may belong to different apps or variants.',
        action: 'Run Release Doctor with --path set to one mobile app root before treating blockers as app-specific.',
        ko: {
          title: '검사 범위에 Android application ID가 여러 개 있음',
          detail: '저장소 전체에서 찾은 Target API와 Billing 근거가 서로 다른 앱 또는 variant에 속할 수 있습니다.',
          action: '블로커를 특정 앱의 결과로 판단하기 전에 --path로 모바일 앱 루트를 하나만 지정해 다시 검사하세요.',
        },
      });
    }
  }
  return findings;
}

function thirdPartyFinding(notes: ThirdPartyScriptNote[]): ReleaseDoctorFinding {
  const notRead = [...new Map(notes.map((note) => [note.reference, note])).values()];
  const listed = summarizeList(notRead.map((note) => `${note.reference}: ${note.reason}`), '; ');
  const install = notRead.some((note) => note.installHint);
  return {
    code: 'TARGET_SDK_THIRD_PARTY_SCRIPTS_NOT_READ',
    severity: 'info',
    title: 'Some third-party Gradle scripts were not read',
    detail: `Gradle scripts of JavaScript packages (node_modules/) are read when they can be found and otherwise treated like binary Gradle plugins, which Release Doctor does not read either. These were not read: ${listed}.`,
    ...(install ? { action: 'Install the JavaScript dependencies (npm, yarn, or pnpm install) and re-run to read the scripts of packages that are not installed.' } : {}),
    ko: {
      title: '읽지 않은 서드파티 Gradle 스크립트가 있음',
      detail: `JavaScript 패키지(node_modules/)의 Gradle 스크립트는 찾을 수 있으면 읽고, 찾을 수 없으면 Release Doctor가 읽지 않는 바이너리 Gradle 플러그인처럼 다룹니다. 다음 스크립트는 읽지 않았습니다: ${listed}.`,
      ...(install ? { action: '설치되지 않은 패키지의 스크립트를 읽으려면 JavaScript 의존성을 설치(npm, yarn 또는 pnpm install)한 뒤 다시 실행하세요.' } : {}),
    },
  };
}

// A real app kept in a demo/ or sample/ folder would otherwise be dropped silently: say which excluded app
// modules would fail the general rule.
function sampleFinding(detected: DetectedProject, now: Date): ReleaseDoctorFinding | undefined {
  const minimum = targetPolicy(now).minimum;
  const failingSamples = detected.sampleAppGradleFiles.flatMap((file) => {
    const { findings, modules } = targetSdkFindings([file], now, [], detected.resolveCatalogs, detected.properties, [{ file, scripts: [file] }]);
    if (findings[0]?.code !== 'TARGET_SDK_BELOW_MINIMUM') return [];
    const lowest = modules[0].values.reduce((min, row) => Math.min(min, row.value), Infinity);
    return [{ file: file.relative, label: `${moduleDir(file.relative)} (${lowest})` }];
  });
  if (!failingSamples.length || minimum === null) return undefined;
  const listed = summarizeList(failingSamples.map(({ label }) => label));
  return {
    code: 'TARGET_SDK_SAMPLE_APPS_NOT_CHECKED',
    severity: 'info',
    title: 'App modules in example, sample, demo, or test folders were not judged',
    detail: `These app modules sit in example/sample/demo/test folders, so they were treated as sample apps and left out of the Target API verdict, but their targetSdk is below ${minimum}: ${listed}.`,
    action: `If one of them is published to Google Play, raise its targetSdk to ${minimum} or newer, or scan it on its own with --path.`,
    file: failingSamples[0].file,
    sourceUrl: TARGET_SDK_SOURCE,
    ko: {
      title: 'example·sample·demo·test 폴더의 앱 모듈은 판정하지 않음',
      detail: `다음 앱 모듈은 example/sample/demo/test 폴더에 있어 샘플 앱으로 보고 Target API 판정에서 제외했지만 targetSdk가 ${minimum} 미만입니다: ${listed}.`,
      action: `이 중 Google Play에 배포하는 앱이 있다면 targetSdk를 ${minimum} 이상으로 올리거나 --path로 그 앱만 따로 검사하세요.`,
    },
  };
}

type AndroidReport = Pick<ReleaseDoctorReport, 'findings' | 'targetSdkModules' | 'targetSdkTokens'>;

export async function androidFindings(
  detected: DetectedProject,
  files: ProjectFile[],
  root: string,
  limit: string,
  conventionTruncated: string[],
  now: Date,
): Promise<AndroidReport> {
  const findings = packageFindings(detected);
  const report: AndroidReport = { findings };
  // Wear OS / TV / Automotive / XR minimums differ from phones, so those modules are left out of the generic rule
  // — per module: a phone app next to its Wear OS module is still checked.
  const specialized = specializedAndroidModules(detected.manifests, detected.androidAppModules);
  const generalModules = detected.androidAppModules.filter((module) => !specialized.has(module));
  const specializedList = [...specialized].map((module) => (module === '.' ? '(root)' : module)).sort().join(', ');
  if (specialized.size > 0 && generalModules.length === 0) {
    findings.push({
      code: 'TARGET_SDK_SPECIALIZED_APP_REVIEW',
      severity: 'warning',
      title: 'Specialized Android app type needs a category-specific Target API check',
      detail: `Wear OS, Android TV, Android Automotive OS, or Android XR evidence was found (${specializedList}). Their submission minimums differ from general mobile apps, so Release Doctor did not apply the generic API ${targetPolicy(now).minimum ?? ''} rule.`,
      action: 'Confirm the app category and its current Target API requirement in the official table.',
      sourceUrl: TARGET_SDK_SOURCE,
      ko: {
        title: '특수 Android 앱 유형은 카테고리별 Target API 확인 필요',
        detail: `Wear OS, Android TV, Android Automotive OS 또는 Android XR 근거를 찾았습니다(${specializedList}). 일반 모바일 앱과 제출 최소값이 달라 API ${targetPolicy(now).minimum ?? ''} 기준을 적용하지 않았습니다.`,
        action: '앱 카테고리와 해당 Target API 요구사항을 공식 표에서 확인하세요.',
      },
    });
  } else {
    const { gradleFiles, judged, net, thirdPartyNotes } = await collectTargetSdkInputs(detected, files, root, limit, specialized);
    const targetSdk = targetSdkFindings(
      gradleFiles, now, detected.targetSdkEvidence, detected.resolveCatalogs, detected.properties, judged, net,
      conventionTruncated,
    );
    findings.push(...targetSdk.findings);
    report.targetSdkModules = targetSdk.modules;
    report.targetSdkTokens = targetSdk.tokens;
    if (thirdPartyNotes.length > 0) findings.push(thirdPartyFinding(thirdPartyNotes));
    if (specialized.size > 0) {
      findings.push({
        code: 'TARGET_SDK_SPECIALIZED_APP_REVIEW',
        severity: 'info',
        title: 'A Wear OS, TV, Automotive, or XR module needs its own Target API check',
        detail: `${specializedList} declares a specialized form factor whose submission minimum differs from phones, so it was left out of the check above; the other app modules (${generalModules.join(', ')}) were checked against the general rule.`,
        action: 'Confirm that module\'s Target API requirement in the official table.',
        sourceUrl: TARGET_SDK_SOURCE,
        ko: {
          title: 'Wear OS·TV·Automotive·XR 모듈은 별도 Target API 확인 필요',
          detail: `${specializedList} 모듈은 휴대전화와 제출 최소값이 다른 특수 기기용이라 위 검사에서 제외했습니다. 나머지 앱 모듈(${generalModules.join(', ')})은 일반 기준으로 검사했습니다.`,
          action: '해당 모듈의 Target API 요구사항을 공식 표에서 확인하세요.',
        },
      });
    }
  }
  const sample = sampleFinding(detected, now);
  if (sample) findings.push(sample);
  return report;
}
