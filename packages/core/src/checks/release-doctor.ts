import fs from 'node:fs/promises';
import path from 'node:path';
import { checkBillingCompliance } from './billing.js';
import { repositoryRoot } from './lockfile.js';
import { androidFindings } from './release-doctor/android-findings.js';
import { billingFinding } from './release-doctor/billing-finding.js';
import { fcmFindings } from './release-doctor/fcm.js';
import { MAX_SOURCE_FILES, UNRESOLVED_CODES, walk } from './release-doctor/files.js';
import { repositoryRootFiles } from './release-doctor/gradle-apply.js';
import { iosFindings } from './release-doctor/ios-findings.js';
import { REACT_NATIVE_CATALOG, detectProject } from './release-doctor/project.js';
import type { ReleaseDoctorFinding, ReleaseDoctorReport, ReleaseDoctorSeverity } from './release-doctor/types.js';
import { isWithin, summarizeList, unique } from './release-doctor/util.js';

export type { TargetSdkModuleVerdict, TargetSdkToken } from './release-doctor/target-sdk.js';
export type { ReleaseDoctorSeverity, ReleaseDoctorFinding, ReleaseDoctorReport } from './release-doctor/types.js';

/**
 * Folders or files the project walk could not read (permissions, another user's volume). App modules, Billing
 * dependencies, and Xcode pins inside them are missing from every verdict, so the report must not read as clear.
 */
function unreadFinding(unread: string[]): ReleaseDoctorFinding {
  const listed = summarizeList(unread);
  return {
    code: 'SCAN_PATHS_NOT_READ',
    severity: 'warning',
    title: 'Some folders or files in the project could not be read',
    detail: `Release Doctor could not read: ${listed}. App modules, Billing dependencies, and Xcode pins inside them are not part of any verdict above.`,
    action: 'Fix the permissions and re-run, or scan the app on its own with --path if those paths do not belong to it.',
    file: unread[0],
    ko: {
      title: '프로젝트의 일부 폴더나 파일을 읽지 못함',
      detail: `Release Doctor가 다음을 읽지 못했습니다: ${listed}. 그 안의 앱 모듈, Billing 의존성, Xcode 고정값은 위 판정에 들어가지 않았습니다.`,
      action: '권한을 고친 뒤 다시 실행하거나, 그 경로가 앱과 무관하면 --path로 앱만 따로 검사하세요.',
    },
  };
}

export interface ReleaseDoctorScanOptions {
  /** Upper bound on source files read for FCM evidence (tests lower it). */
  maxSourceFiles?: number;
}

export async function scanReleaseDoctor(
  projectPath: string,
  now = new Date(),
  options: ReleaseDoctorScanOptions = {},
): Promise<ReleaseDoctorReport> {
  const maxSourceFiles = options.maxSourceFiles ?? MAX_SOURCE_FILES;
  const root = path.resolve(projectPath);
  let stat;
  try {
    stat = await fs.stat(root);
  } catch {
    throw new Error(`Project path does not exist or is not readable: ${root}`);
  }
  if (!stat.isDirectory()) throw new Error(`Project path is not a directory: ${root}`);

  const { files, fcmSources, sourceScanTruncated, conventionTruncated, unread } = await walk(root, maxSourceFiles);
  const reactNativeCatalog = path.join(root, 'node_modules', 'react-native', 'gradle', 'libs.versions.toml');
  try {
    files.push({
      absolute: reactNativeCatalog,
      relative: REACT_NATIVE_CATALOG,
      text: await fs.readFile(reactNativeCatalog, 'utf8'),
    });
  } catch {
    // The package may not be installed; the report will keep the indirect expression unresolved.
  }
  const repo = await repositoryRoot(root);
  const limit = repo && isWithin(repo, root) ? repo : root;
  if (limit !== root) files.push(...await repositoryRootFiles(root, limit));
  const detected = await detectProject(files, root);
  const platforms: Array<'android' | 'ios'> = [];
  if (detected.android) platforms.push('android');
  if (detected.ios) platforms.push('ios');

  const findings: ReleaseDoctorFinding[] = [];
  if (platforms.length === 0) {
    findings.push({
      code: 'NO_MOBILE_PROJECT',
      severity: 'blocker',
      title: 'No Android or iOS app project was detected',
      detail: 'Release Doctor could not find an Expo config, Android Gradle app, Xcode project, or iOS Info.plist.',
      action: 'Run this command from the mobile app repository root.',
      ko: {
        title: 'Android 또는 iOS 앱 프로젝트를 찾지 못함',
        detail: 'Expo 설정, Android Gradle 앱, Xcode 프로젝트, iOS Info.plist를 찾지 못했습니다.',
        action: '모바일 앱 저장소의 루트에서 다시 실행하세요.',
      },
    });
  }

  const android = detected.android
    ? await androidFindings(detected, files, root, limit, conventionTruncated, now)
    : undefined;
  if (android) {
    findings.push(...android.findings);
    const billing = billingFinding(await checkBillingCompliance(root, now), unread.length > 0);
    if (billing) findings.push(billing);
  }
  if (detected.ios) findings.push(...iosFindings(detected, files, now));
  findings.push(...await fcmFindings(files, detected.hasAppOutsideDemo ? fcmSources.filter((file) => !file.demo) : fcmSources, root, now));

  if (unread.length > 0) findings.push(unreadFinding(unread));

  const counts = findings.reduce<Record<ReleaseDoctorSeverity, number>>(
    (result, finding) => ({ ...result, [finding.severity]: result[finding.severity] + 1 }),
    { blocker: 0, warning: 0, info: 0 },
  );

  return {
    projectPath: root,
    checkedAt: now.toISOString(),
    platforms,
    identifiers: {
      androidPackageNames: detected.androidPackageNames,
      iosBundleIds: detected.iosBundleIds,
    },
    counts,
    findings,
    ...(android?.targetSdkModules ? { targetSdkModules: android.targetSdkModules } : {}),
    ...(android?.targetSdkTokens ? { targetSdkTokens: android.targetSdkTokens } : {}),
    coverage: {
      checked: [
        'mobile project and app identifier detection',
        ...(detected.android ? ['Android targetSdk policy', 'Google Play Billing dependency policy'] : []),
        ...(detected.ios ? ['App Store Connect Xcode / SDK minimum (pinned build tooling)'] : []),
        sourceScanTruncated
          ? `Firebase Cloud Messaging legacy API usage (first ${maxSourceFiles} source files)`
          : 'Firebase Cloud Messaging legacy API usage',
      ],
      unresolved: unique(findings.filter((finding) => UNRESOLVED_CODES.has(finding.code)).map((finding) => finding.code)),
      requiresStoreConnection: [
        'store listing metadata and screenshots',
        'uploaded build availability and processing state',
        'App Store age-rating answers and Google Play declarations',
        'review submission and rollout status',
      ],
    },
  };
}
