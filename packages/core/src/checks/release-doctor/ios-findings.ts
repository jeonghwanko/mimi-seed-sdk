import { iosXcodeFindings } from './ios-xcode.js';
import { isOneAppWithExtensions, type DetectedProject } from './project.js';
import type { ProjectFile, ReleaseDoctorFinding } from './types.js';
import { summarizeList, unique } from './util.js';

export function iosFindings(detected: DetectedProject, files: ProjectFile[], now: Date): ReleaseDoctorFinding[] {
  const findings: ReleaseDoctorFinding[] = [];
  if (detected.iosBundleIds.length === 0) {
    const expressions = unique(detected.iosBundleIdExpressions.map((row) => `${row.expression} (${row.file})`));
    const listed = summarizeList(expressions);
    findings.push({
      code: 'IOS_BUNDLE_ID_UNRESOLVED',
      severity: 'warning',
      title: 'iOS bundle identifier could not be resolved',
      detail: listed
        ? `PRODUCT_BUNDLE_IDENTIFIER is set through build-setting variables that no .xcconfig or XcodeGen file in scope resolves: ${listed}.`
        : 'The iOS project was detected, but no literal bundle identifier was found in Expo config, Info.plist, or project.pbxproj.',
      action: 'Confirm PRODUCT_BUNDLE_IDENTIFIER for the release configuration before connecting App Store Connect.',
      file: detected.iosBundleIdExpressions[0]?.file,
      ko: {
        title: 'iOS bundle identifier를 확정하지 못함',
        detail: listed
          ? `PRODUCT_BUNDLE_IDENTIFIER가 검사 범위의 .xcconfig나 XcodeGen 파일로 해석되지 않는 빌드 설정 변수로 지정되어 있습니다: ${listed}.`
          : 'iOS 프로젝트는 감지했지만 Expo 설정, Info.plist, project.pbxproj에서 문자열 bundle identifier를 찾지 못했습니다.',
        action: 'App Store Connect 연결 전에 릴리스 구성의 PRODUCT_BUNDLE_IDENTIFIER를 확인하세요.',
      },
    });
  } else {
    findings.push({
      code: 'IOS_BUNDLE_ID_FOUND',
      severity: 'info',
      title: 'iOS bundle identifier detected',
      detail: detected.iosBundleIds.join(', '),
      ko: {
        title: 'iOS bundle identifier 감지 완료',
        detail: detected.iosBundleIds.join(', '),
      },
    });
    // One app plus its `<app>.<suffix>` extensions, widgets, and watch app is a single release, not several.
    if (detected.iosBundleIds.length > 1 && !isOneAppWithExtensions(detected.iosBundleIds)) {
      findings.push({
        code: 'MULTIPLE_IOS_BUNDLE_IDS',
        severity: 'warning',
        title: 'Multiple iOS bundle identifiers share this scan scope',
        detail: 'The identifiers may represent multiple apps, extensions, or release targets in the same repository.',
        action: 'Confirm which identifier belongs to the release target; use --path to narrow a monorepo scan.',
        ko: {
          title: '검사 범위에 iOS bundle identifier가 여러 개 있음',
          detail: '같은 저장소의 여러 앱, extension 또는 출시 타깃 식별자가 함께 감지됐을 수 있습니다.',
          action: '출시 타깃의 식별자를 확인하고, 모노레포라면 --path로 검사 범위를 좁히세요.',
        },
      });
    }
  }
  // Pins in demo/ count only when the iOS app itself lives there.
  findings.push(...iosXcodeFindings(detected.hasIosAppOutsideDemo ? files.filter((file) => !file.demo) : files, now));
  return findings;
}
