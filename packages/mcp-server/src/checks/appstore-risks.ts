import type { AppStoreBuildReadiness, AppStoreVersionCandidate } from '../appstore/release-target.js';
import { catalog } from '#core/lang.js';
import { checkAppStoreLocalizationRisks } from './appstore-localization-risks.js';
import { checkAppStorePolicyRisks, type AppStorePolicy } from './appstore-policy-risks.js';
import type { SubmissionRisk } from './release-readiness.js';

const R = catalog(
  {
    versionNoBuild: '버전에 연결된 빌드 없음',
    versionNoBuildDetail: '대상 버전에 사용할 빌드를 업로드하고 연결하세요.',
    buildNotReady: '연결된 빌드 처리 미완료',
    buildNotReadyDetail: (id: string, state: string) => `빌드 ${id}의 처리 상태는 ${state}입니다. App Store Connect에서 처리 결과를 확인하세요.`,
    buildUnknown: '연결된 빌드 점검 미완료',
  },
  {
    versionNoBuild: 'No build attached to the version',
    versionNoBuildDetail: 'Upload and attach a build for the target version.',
    buildNotReady: 'Attached build has not finished processing',
    buildNotReadyDetail: (id: string, state: string) => `The processing state of build ${id} is ${state}. Check the processing result in App Store Connect.`,
    buildUnknown: 'Attached build check incomplete',
  },
);

export function appStoreBuildRisk(build: AppStoreBuildReadiness): SubmissionRisk | undefined {
  switch (build.status) {
    case 'ready':
      return undefined;
    case 'missing':
      return { level: 'blocker', code: 'NO_BUILD', title: R().versionNoBuild, detail: R().versionNoBuildDetail };
    case 'not-ready':
      return {
        level: 'blocker',
        code: 'BUILD_NOT_READY',
        title: R().buildNotReady,
        detail: R().buildNotReadyDetail(build.id, build.processingState),
      };
    case 'unknown':
      return { level: 'warning', code: 'API_ERROR_BUILD', title: R().buildUnknown, detail: build.detail };
  }
}

export async function checkAppStoreVersionRisks(
  appId: string,
  { id: selectedVersionId, platform }: Pick<AppStoreVersionCandidate, 'id' | 'platform'>,
  expected: AppStorePolicy = {},
): Promise<SubmissionRisk[]> {
  const [localizations, policy] = await Promise.all([
    checkAppStoreLocalizationRisks(selectedVersionId),
    checkAppStorePolicyRisks(appId, platform, expected),
  ]);
  return [...localizations, ...policy];
}
