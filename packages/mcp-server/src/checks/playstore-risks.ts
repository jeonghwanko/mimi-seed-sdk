import type { OAuth2Client } from 'google-auth-library';
import type { androidpublisher_v3 } from '@googleapis/androidpublisher';
import { publisher, withEdit } from '../playstore/tools.js';
import { extractHttpStatus } from '../lib/google-errors.js';
import { catalog } from '#core/lang.js';
import { releaseReadiness, type SubmissionRisk } from './release-readiness.js';
import { readRiskInput } from './risk-lookup.js';

const R = catalog(
  {
    playEditFailed: 'Google Play edit 조회 실패',
    listingLookup: (language: string) => `${language} 리스팅`,
    phoneScreenshots: '전화 스크린샷',
    appIcon: '앱 아이콘',
    appContact: '앱 연락처',
    releaseTracks: '릴리스 트랙',
    noListing: (language: string) => `${language} 리스팅 없음`,
    noListingDetail: 'Play Console에서 스토어 정보를 입력하세요.',
    noTitle: '앱 이름 없음',
    noTitleDetail: '제목은 필수 항목입니다.',
    titleTooLong: '앱 이름 50자 초과',
    titleTooLongDetail: (n: number) => `현재 ${n}자. Google 가이드라인: 50자 이내.`,
    noShortDesc: '짧은 설명 없음',
    noShortDescDetail: '짧은 설명은 검색 노출에 영향을 줍니다.',
    noFullDesc: '전체 설명 없음',
    noFullDescDetail: '전체 설명은 필수 항목입니다.',
    descTooLong: '설명 4000자 초과',
    descTooLongDetail: (n: number) => `현재 ${n}자. 4000자 이내로 줄이세요.`,
    noScreenshots: '전화 스크린샷 없음',
    noScreenshotsDetail: '최소 2장 이상의 스크린샷이 필요합니다.',
    fewScreenshots: (n: number) => `스크린샷 ${n}장 (권장: 4~8장)`,
    fewScreenshotsDetail: '더 많은 스크린샷이 전환율을 높입니다.',
    noIcon: '앱 아이콘 없음',
    noIconDetail: '512×512px PNG 아이콘이 필요합니다.',
    noContactEmail: '개발자 이메일 없음',
    noContactEmailDetail: 'Play Console에서 개발자 연락처를 설정하세요.',
    targetAmbiguous: '대상 트랙에 일치하는 릴리스가 여러 개 있음',
    targetAmbiguousDetail: (track: string, versionCode: string) => `${track} 트랙에서 versionCode ${versionCode}가 포함된 릴리스 상태를 확인하세요.`,
    targetNotFound: '대상 트랙에서 빌드를 찾을 수 없음',
    targetNotFoundDetail: (track: string, versionCode: string) => `${track} 트랙에 versionCode ${versionCode}가 있는지 확인하세요.`,
    noBuild: '업로드된 빌드 없음',
    noBuildDetail: '내부 테스트 트랙에 APK/AAB를 먼저 업로드하세요.',
  },
  {
    playEditFailed: 'Google Play edit lookup failed',
    listingLookup: (language: string) => `${language} listing`,
    phoneScreenshots: 'Phone screenshots',
    appIcon: 'App icon',
    appContact: 'App contact details',
    releaseTracks: 'Release tracks',
    noListing: (language: string) => `No ${language} listing`,
    noListingDetail: 'Enter the store listing in Play Console.',
    noTitle: 'No app name',
    noTitleDetail: 'The title is required.',
    titleTooLong: 'App name over 50 characters',
    titleTooLongDetail: (n: number) => `Currently ${n} characters. Google guideline: 50 characters or fewer.`,
    noShortDesc: 'No short description',
    noShortDescDetail: 'The short description affects search visibility.',
    noFullDesc: 'No full description',
    noFullDescDetail: 'The full description is required.',
    descTooLong: 'Description over 4000 characters',
    descTooLongDetail: (n: number) => `Currently ${n} characters. Shorten it to 4000 characters or fewer.`,
    noScreenshots: 'No phone screenshots',
    noScreenshotsDetail: 'At least 2 screenshots are required.',
    fewScreenshots: (n: number) => `${n} screenshot(s) (recommended: 4~8)`,
    fewScreenshotsDetail: 'More screenshots increase the conversion rate.',
    noIcon: 'No app icon',
    noIconDetail: 'A 512×512px PNG icon is required.',
    noContactEmail: 'No developer email',
    noContactEmailDetail: 'Set the developer contact details in Play Console.',
    targetAmbiguous: 'Multiple matching releases on the target track',
    targetAmbiguousDetail: (track: string, versionCode: string) => `Check the status of the releases on the ${track} track that include versionCode ${versionCode}.`,
    targetNotFound: 'Build not found on the target track',
    targetNotFoundDetail: (track: string, versionCode: string) => `Check that versionCode ${versionCode} is on the ${track} track.`,
    noBuild: 'No uploaded build',
    noBuildDetail: 'Upload an APK/AAB to the internal testing track first.',
  },
);

type PlayTarget = { track: string; versionCode: string };

export function findPlayTargetReleases(
  tracks: readonly androidpublisher_v3.Schema$Track[],
  target: PlayTarget,
) {
  return tracks.filter(({ track }) => track === target.track)
    .flatMap(({ releases }) => releases?.filter((release) => release.versionCodes?.includes(target.versionCode)) ?? []);
}

export async function checkPlayStoreRisks(
  auth: OAuth2Client,
  packageName: string,
  language = 'ko-KR',
  target?: PlayTarget,
) {
  const releaseTarget = { store: 'playstore' as const, packageName, ...target };
  try {
    const risks = await withEdit(auth, packageName, (editId) => checkPlayStoreRisksInEdit(auth, packageName, editId, language, target));
    const targetVerified = target !== undefined && !risks.some(({ code }) =>
      code === 'API_ERROR_TRACKS' || code === 'TARGET_BUILD_NOT_FOUND' || code === 'API_ERROR_TARGET_BUILD_AMBIGUOUS');
    return releaseReadiness(releaseTarget, risks, targetVerified);
  } catch (error) {
    return releaseReadiness(releaseTarget, [{
      level: 'warning',
      code: 'API_ERROR_PLAY_EDIT',
      title: R().playEditFailed,
      detail: error instanceof Error ? error.message : String(error),
    }], false, false);
  }
}

export async function checkPlayStoreRisksInEdit(
  auth: OAuth2Client,
  packageName: string,
  editId: string,
  language: string,
  target?: PlayTarget,
  tracksSnapshot?: readonly androidpublisher_v3.Schema$Track[],
): Promise<SubmissionRisk[]> {
  const reads = await Promise.all([
    readRiskInput(async () => {
      try {
        return await publisher().edits.listings.get({ auth, packageName, editId, language });
      } catch (error) {
        if (extractHttpStatus(error) === 404) return { data: null };
        throw error;
      }
    }, 'LISTING', R().listingLookup(language)),
    readRiskInput(
      () => publisher().edits.images.list({ auth, packageName, editId, language, imageType: 'phoneScreenshots' }),
      'SCREENSHOTS', R().phoneScreenshots,
    ),
    readRiskInput(
      () => publisher().edits.images.list({ auth, packageName, editId, language, imageType: 'icon' }),
      'ICON', R().appIcon,
    ),
    readRiskInput(
      () => publisher().edits.details.get({ auth, packageName, editId }),
      'DETAILS', R().appContact,
    ),
    readRiskInput(
      async () => tracksSnapshot ?? (await publisher().edits.tracks.list({ auth, packageName, editId })).data.tracks ?? [],
      'TRACKS', R().releaseTracks,
    ),
  ]);
  const risks = reads.flatMap(({ errors }) => errors);
  const [{ value: listing }, { value: phoneScreenshots }, { value: icons }, { value: details }, { value: tracks }] = reads;

  if (listing) risks.push(...listingRisks(listing.data, language));

  const screenCount = phoneScreenshots?.data?.images?.length ?? 0;
  if (phoneScreenshots && screenCount === 0) {
    risks.push({ level: 'blocker', code: 'NO_SCREENSHOTS', title: R().noScreenshots, detail: R().noScreenshotsDetail });
  } else if (phoneScreenshots && screenCount < 2) {
    risks.push({ level: 'warning', code: 'FEW_SCREENSHOTS', title: R().fewScreenshots(screenCount), detail: R().fewScreenshotsDetail });
  }

  if (icons && !icons.data?.images?.length) {
    risks.push({ level: 'blocker', code: 'NO_ICON', title: R().noIcon, detail: R().noIconDetail });
  }

  if (details && !details.data?.contactEmail) {
    risks.push({ level: 'warning', code: 'NO_CONTACT_EMAIL', title: R().noContactEmail, detail: R().noContactEmailDetail });
  }

  if (tracks) risks.push(...trackRisks(tracks, target));
  return risks;
}

function listingRisks(listing: androidpublisher_v3.Schema$Listing | null, language: string): SubmissionRisk[] {
  const risks: SubmissionRisk[] = [];
  if (!listing) {
    risks.push({ level: 'blocker', code: 'NO_LISTING', title: R().noListing(language), detail: R().noListingDetail, fixUrl: 'https://play.google.com/console/developers' });
  } else {
    const { title, shortDescription, fullDescription } = listing;
    if (!title || title.length < 2) {
      risks.push({ level: 'blocker', code: 'NO_TITLE', title: R().noTitle, detail: R().noTitleDetail });
    } else if (title.length > 50) {
      risks.push({ level: 'warning', code: 'TITLE_TOO_LONG', title: R().titleTooLong, detail: R().titleTooLongDetail(title.length) });
    }
    if (!shortDescription || shortDescription.length < 10) {
      risks.push({ level: 'warning', code: 'NO_SHORT_DESC', title: R().noShortDesc, detail: R().noShortDescDetail });
    }
    if (!fullDescription || fullDescription.length < 50) {
      risks.push({ level: 'blocker', code: 'NO_FULL_DESC', title: R().noFullDesc, detail: R().noFullDescDetail });
    } else if (fullDescription.length > 4000) {
      risks.push({ level: 'warning', code: 'DESC_TOO_LONG', title: R().descTooLong, detail: R().descTooLongDetail(fullDescription.length) });
    }
  }
  return risks;
}

function trackRisks(tracks: readonly androidpublisher_v3.Schema$Track[], target?: PlayTarget): SubmissionRisk[] {
  const risks: SubmissionRisk[] = [];
  if (target) {
    const matches = findPlayTargetReleases(tracks, target);
    if (matches.length > 1) {
      risks.push({
        level: 'warning',
        code: 'API_ERROR_TARGET_BUILD_AMBIGUOUS',
        title: R().targetAmbiguous,
        detail: R().targetAmbiguousDetail(target.track, target.versionCode),
      });
    } else if (matches.length === 0) {
      risks.push({
        level: 'blocker',
        code: 'TARGET_BUILD_NOT_FOUND',
        title: R().targetNotFound,
        detail: R().targetNotFoundDetail(target.track, target.versionCode),
      });
    }
  } else if (!tracks.some((track) => track.releases?.some((release) => release.versionCodes?.length))) {
    risks.push({ level: 'blocker', code: 'NO_BUILD', title: R().noBuild, detail: R().noBuildDetail });
  }
  return risks;
}
