import { selectAppInfo } from '../appstore/app-info.js';
import type { AppStoreVersionCandidate } from '../appstore/release-target.js';
import { readAppInfoAgeRatingForRelease, readAppInfoPrivacy } from '../appstore/app-info-policy.js';
import { catalog } from '#core/lang.js';
import type { SubmissionRisk } from './release-readiness.js';
import { readRiskInput } from './risk-lookup.js';

const R = catalog(
  {
    appInfo: '앱 정보',
    appInfoLinkage: '앱 정보 레코드를 확인할 수 없음',
    privacyLocalizations: '개인정보 로컬라이제이션',
    ageRatingSocial: '연령등급 소셜 미디어 응답',
    noPrivacy: '개인정보처리방침 없음',
    noPrivacyTvos: '대상 tvOS 앱의 개인정보처리방침 텍스트를 입력하세요.',
    noPrivacyUrl: '대상 앱의 개인정보처리방침 URL을 입력하세요.',
    socialAnswersMissing: '연령등급 소셜 미디어 질문 미응답',
    socialAnswersMissingDetail: '2026년 9월부터 신규 앱·업데이트 제출에 socialMedia와 socialMediaAgeRestricted 응답이 필요합니다.',
    ageRestrictionMismatch: '13세 미만 제한 응답 불일치',
    ageRestrictionMismatchDetail: 'socialMediaAgeRestricted=true는 socialMedia=true인 앱에서만 의미가 있습니다.',
    ageAssuranceMissing: '13세 미만 소셜 기능 제한에 연령 확인이 없음',
    ageAssuranceMissingDetail: 'Apple은 socialMediaAgeRestricted=true인 경우 최소한 Declared Age Range API로 연령 범위를 확인하도록 요구합니다. ageAssurance 응답과 실제 구현을 확인하세요.',
    capabilityMismatch: '앱 기능과 App Store 소셜 미디어 응답 불일치',
    capabilityMismatchDetail: (expected: boolean, actual: string) => `프로젝트 기능 선언은 socialMedia=${expected}이지만 App Store Connect는 ${actual}입니다.`,
    ageGateMismatch: '13세 미만 기능 제한과 App Store 응답 불일치',
    ageGateMismatchDetail: (expected: boolean, actual: string) => `프로젝트 기능 선언은 socialMediaAgeRestricted=${expected}이지만 App Store Connect는 ${actual}입니다.`,
    ugcWithoutSocial: 'UGC는 있으나 소셜 미디어 기능은 없음으로 응답',
    ugcWithoutSocialDetail: '피드·좋아요·댓글·공유·발견 기능이 있다면 socialMedia 응답을 true로 바꿔야 합니다.',
  },
  {
    appInfo: 'App info',
    appInfoLinkage: 'Cannot determine the app info record',
    privacyLocalizations: 'Privacy localizations',
    ageRatingSocial: 'Age rating social media answers',
    noPrivacy: 'No privacy policy',
    noPrivacyTvos: 'Enter the privacy policy text for the target tvOS app.',
    noPrivacyUrl: 'Enter the privacy policy URL for the target app.',
    socialAnswersMissing: 'Age rating social media questions unanswered',
    socialAnswersMissingDetail: 'From September 2026, new app and update submissions require socialMedia and socialMediaAgeRestricted answers.',
    ageRestrictionMismatch: 'Under-13 restriction answer mismatch',
    ageRestrictionMismatchDetail: 'socialMediaAgeRestricted=true is meaningful only for an app with socialMedia=true.',
    ageAssuranceMissing: 'Under-13 social feature restriction has no age assurance',
    ageAssuranceMissingDetail: 'When socialMediaAgeRestricted=true, Apple requires at minimum an age range check with the Declared Age Range API. Check the ageAssurance answer and the actual implementation.',
    capabilityMismatch: 'App features and App Store social media answer mismatch',
    capabilityMismatchDetail: (expected: boolean, actual: string) => `The project feature declaration is socialMedia=${expected}, but App Store Connect has ${actual}.`,
    ageGateMismatch: 'Under-13 feature restriction and App Store answer mismatch',
    ageGateMismatchDetail: (expected: boolean, actual: string) => `The project feature declaration is socialMediaAgeRestricted=${expected}, but App Store Connect has ${actual}.`,
    ugcWithoutSocial: 'UGC present, but social media features answered as absent',
    ugcWithoutSocialDetail: 'If the app has feed, like, comment, share, or discovery features, the socialMedia answer must be changed to true.',
  },
);

export type AppStorePolicy = { socialMedia?: boolean; socialMediaAgeRestricted?: boolean };

export async function checkAppStorePolicyRisks(
  appId: string,
  platform: AppStoreVersionCandidate['platform'],
  expected: AppStorePolicy,
): Promise<SubmissionRisk[]> {
  const { value: appInfo, errors: risks } = await readRiskInput(
    () => selectAppInfo(appId, { privacyPlatform: platform }),
    'APP_INFO',
    R().appInfo,
  );
  if (!appInfo) return risks;
  if ('reason' in appInfo) {
    risks.push({
      level: 'warning',
      code: 'API_ERROR_APP_INFO_LINKAGE',
      title: R().appInfoLinkage,
      detail: appInfo.reason,
    });
    return risks;
  }

  const { target, policy } = appInfo;
  const [privacy, rating] = await Promise.all([
    readRiskInput(
      async () => policy.hasPrivacy ?? readAppInfoPrivacy(target.id, platform),
      'PRIVACY', R().privacyLocalizations,
    ),
    readRiskInput(
      async () => policy.ageRating ?? readAppInfoAgeRatingForRelease(target.id),
      'AGE_RATING_SOCIAL', R().ageRatingSocial,
    ),
  ]);
  risks.push(...privacy.errors, ...rating.errors);
  if (privacy.value === false) {
    risks.push({ level: 'blocker', code: 'NO_PRIVACY', title: R().noPrivacy, detail: platform === 'TV_OS' ? R().noPrivacyTvos : R().noPrivacyUrl });
  }

  if (rating.value) {
    const attributes = rating.value.data?.attributes;
    const socialMedia = attributes?.socialMedia;
    const socialMediaAgeRestricted = attributes?.socialMediaAgeRestricted;
    const ageAssurance = attributes?.ageAssurance;
    const userGeneratedContent = attributes?.userGeneratedContent;
    if (socialMedia === undefined || socialMediaAgeRestricted === undefined) {
      risks.push({
        level: 'blocker',
        code: 'SOCIAL_MEDIA_ANSWERS_MISSING',
        title: R().socialAnswersMissing,
        detail: R().socialAnswersMissingDetail,
        fixUrl: 'https://developer.apple.com/news/?id=tlur8uvi',
      });
    }
    if (socialMediaAgeRestricted === true && socialMedia !== true) {
      risks.push({
        level: 'blocker',
        code: 'SOCIAL_MEDIA_AGE_RESTRICTION_MISMATCH',
        title: R().ageRestrictionMismatch,
        detail: R().ageRestrictionMismatchDetail,
      });
    }
    if (socialMediaAgeRestricted === true && ageAssurance !== true) {
      risks.push({
        level: 'blocker',
        code: 'SOCIAL_MEDIA_AGE_ASSURANCE_MISSING',
        title: R().ageAssuranceMissing,
        detail: R().ageAssuranceMissingDetail,
        fixUrl: 'https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions',
      });
    }
    if (
      expected.socialMedia !== undefined
      && socialMedia !== undefined
      && socialMedia !== expected.socialMedia
    ) {
      risks.push({
        level: 'blocker',
        code: 'SOCIAL_MEDIA_CAPABILITY_MISMATCH',
        title: R().capabilityMismatch,
        detail: R().capabilityMismatchDetail(expected.socialMedia, String(socialMedia)),
      });
    }
    if (
      expected.socialMediaAgeRestricted !== undefined
      && socialMediaAgeRestricted !== undefined
      && socialMediaAgeRestricted !== expected.socialMediaAgeRestricted
    ) {
      risks.push({
        level: 'blocker',
        code: 'SOCIAL_MEDIA_AGE_GATE_MISMATCH',
        title: R().ageGateMismatch,
        detail: R().ageGateMismatchDetail(expected.socialMediaAgeRestricted, String(socialMediaAgeRestricted)),
      });
    }
    if (userGeneratedContent && socialMedia === false) {
      risks.push({
        level: 'warning',
        code: 'UGC_WITHOUT_SOCIAL_MEDIA',
        title: R().ugcWithoutSocial,
        detail: R().ugcWithoutSocialDetail,
      });
    }
  }

  return risks;
}
