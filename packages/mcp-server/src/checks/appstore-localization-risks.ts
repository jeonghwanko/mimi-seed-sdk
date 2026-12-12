import { z } from 'zod';
import { appStorePagination as pagination, getAppStoreResponse, pageIsIncomplete } from '../appstore/read-response.js';
import { includedScreenshotReadiness, indexIncludedPlacements, listMediaPlacements, screenshotPlacementReadiness } from '../appstore/asset-library.js';
import { checkLegacyScreenshotReadiness } from '../appstore/screenshots.js';
import { encodePathSegment } from '../lib/url-path.js';
import { catalog } from '#core/lang.js';
import type { SubmissionRisk } from './release-readiness.js';
import { readRiskInput } from './risk-lookup.js';

const R = catalog(
  {
    versionLocalizations: '버전 로컬라이제이션',
    localizationsIncomplete: '버전 로컬라이제이션 목록이 불완전함',
    localizationsIncompleteDetail: 'App Store Connect에서 대상 버전의 전체 로컬라이제이션을 확인하세요.',
    noLocalizations: '로컬라이제이션 없음',
    noLocalizationsDetail: '메타데이터를 입력하세요.',
    noDesc: (locale: string) => `${locale} 설명 없음`,
    noDescDetail: '앱 설명은 필수 항목입니다.',
    noWhatsNew: (locale: string) => `${locale} 새로운 기능 없음`,
    noWhatsNewDetail: '릴리즈 노트를 입력하면 다운로드 전환율이 높아집니다.',
    noKeywords: (locale: string) => `${locale} 키워드 없음`,
    noKeywordsDetail: '키워드는 검색 노출에 직접 영향을 줍니다.',
    screenshotStatusUnknown: 'App Store Connect의 스크린샷 상태를 확인할 수 없습니다.',
    localeScreenshots: (locale: string) => `${locale} 스크린샷`,
    noLocaleScreenshots: (locale: string) => `${locale} 스크린샷 없음`,
    noLocaleScreenshotsDetail: '대상 플랫폼에서 허용하는 스크린샷을 로케일에 배치하세요.',
    screenshotsNotReady: (locale: string) => `${locale} 스크린샷 준비 미완료`,
    screenshotsNotReadyDetail: '배치된 스크린샷이 처리 중이거나 처리에 실패했습니다. App Store Connect에서 상태를 확인하세요.',
  },
  {
    versionLocalizations: 'Version localizations',
    localizationsIncomplete: 'Version localization list is incomplete',
    localizationsIncompleteDetail: 'Check all localizations of the target version in App Store Connect.',
    noLocalizations: 'No localizations',
    noLocalizationsDetail: 'Enter the metadata.',
    noDesc: (locale: string) => `No ${locale} description`,
    noDescDetail: 'The app description is required.',
    noWhatsNew: (locale: string) => `No ${locale} What's New`,
    noWhatsNewDetail: 'Entering release notes increases the download conversion rate.',
    noKeywords: (locale: string) => `No ${locale} keywords`,
    noKeywordsDetail: 'Keywords directly affect search visibility.',
    screenshotStatusUnknown: 'Cannot determine the screenshot status in App Store Connect.',
    localeScreenshots: (locale: string) => `${locale} screenshots`,
    noLocaleScreenshots: (locale: string) => `No ${locale} screenshots`,
    noLocaleScreenshotsDetail: 'Place screenshots that the target platform accepts in the locale.',
    screenshotsNotReady: (locale: string) => `${locale} screenshots not ready`,
    screenshotsNotReadyDetail: 'The placed screenshots are still processing or failed processing. Check their status in App Store Connect.',
  },
);

const idResource = z.object({ id: z.string().min(1) });
const screenshotPage = pagination.extend({ data: z.array(z.unknown()) });
const versionLocalizationPage = pagination.extend({
  data: z.array(idResource.extend({
    attributes: z.object({
      locale: z.string().nullish(),
      description: z.string().trim().nullish(),
      whatsNew: z.string().trim().nullish(),
      keywords: z.string().trim().nullish(),
    }).nullish(),
    relationships: z.object({ placements: z.unknown().optional(), appScreenshotSets: z.unknown().optional() }).nullish(),
  })),
  included: z.array(z.unknown()).nullish(),
});

function screenshotSetPresence(response: unknown): boolean | undefined {
  const parsed = screenshotPage.safeParse(response);
  if (!parsed.success) return undefined;
  const page = parsed.data;
  if (page.data.some((set) => idResource.safeParse(set).success)) return true;
  if (page.data.length === 0 && !pageIsIncomplete(page, 0)) return false;
  return undefined;
}

const MAX_SCREENSHOT_LOOKUPS = 4;
type VersionLocalization = z.infer<typeof versionLocalizationPage>['data'][number];

export async function checkAppStoreLocalizationRisks(selectedVersionId: string): Promise<SubmissionRisk[]> {
  const versionId = encodePathSegment(selectedVersionId);
  const { value: locs, errors: risks } = await readRiskInput(
    () => getAppStoreResponse(versionLocalizationPage, `/appStoreVersions/${versionId}/appStoreVersionLocalizations`, {
      limit: '200',
      include: 'placements,appScreenshotSets',
      'limit[placements]': '50',
      'limit[appScreenshotSets]': '1',
      'fields[appStoreVersionLocalizations]': 'locale,description,whatsNew,keywords,placements,appScreenshotSets',
      'fields[appAssetLibraryPlacements]': 'placementType,state,image',
    }),
    'LOCALIZATIONS',
    R().versionLocalizations,
  );
  if (!locs) return risks;

  if (pageIsIncomplete(locs, locs.data.length)) {
    risks.push({
      level: 'warning',
      code: 'API_ERROR_LOCALIZATIONS_INCOMPLETE',
      title: R().localizationsIncomplete,
      detail: R().localizationsIncompleteDetail,
    });
  } else if (locs.data.length === 0) {
    risks.push({ level: 'blocker', code: 'NO_LOCALIZATIONS', title: R().noLocalizations, detail: R().noLocalizationsDetail });
  }

  const placementsById = indexIncludedPlacements(locs.included ?? []);
  const localeRisks = new Array<SubmissionRisk[]>(locs.data.length);
  let nextLocale = 0;
  // Each worker finishes one locale's placement and legacy fallbacks before taking the next.
  await Promise.all(Array.from({ length: Math.min(MAX_SCREENSHOT_LOOKUPS, locs.data.length) }, async () => {
    while (nextLocale < locs.data.length) {
      const index = nextLocale++;
      localeRisks[index] = await checkAppStoreLocale(locs.data[index], placementsById);
    }
  }));
  return risks.concat(...localeRisks);
}

async function checkAppStoreLocale(
  loc: VersionLocalization,
  placementsById: ReturnType<typeof indexIncludedPlacements>,
): Promise<SubmissionRisk[]> {
  const risks: SubmissionRisk[] = [];
  const { locale: rawLocale, description, whatsNew, keywords } = loc.attributes ?? {};
  const locale = rawLocale ?? loc.id;
  if (!description) risks.push({ level: 'blocker', code: `NO_DESC_${locale}`, title: R().noDesc(locale), detail: R().noDescDetail });
  if (!whatsNew) risks.push({ level: 'warning', code: `NO_WHATS_NEW_${locale}`, title: R().noWhatsNew(locale), detail: R().noWhatsNewDetail });
  if (!keywords) risks.push({ level: 'warning', code: `NO_KEYWORDS_${locale}`, title: R().noKeywords(locale), detail: R().noKeywordsDetail });

  const { value: screenshots, errors } = await readRiskInput(
    async () => {
      let readiness = includedScreenshotReadiness(loc.relationships?.placements, placementsById);
      if (readiness === 'unknown') {
        const placements = await listMediaPlacements(loc.id, 'screenshots');
        readiness = placements ? screenshotPlacementReadiness(placements) : 'missing';
      }
      if (readiness === 'missing' && screenshotSetPresence(loc.relationships?.appScreenshotSets) !== false) {
        readiness = await checkLegacyScreenshotReadiness(loc.id);
      }
      if (readiness === 'unknown') throw new Error(R().screenshotStatusUnknown);
      return readiness;
    },
    `SCREENSHOTS_${locale}`,
    R().localeScreenshots(locale),
  );
  risks.push(...errors);
  if (screenshots === 'missing') {
    risks.push({
      level: 'blocker',
      code: `NO_SCREENSHOTS_${locale}`,
      title: R().noLocaleScreenshots(locale),
      detail: R().noLocaleScreenshotsDetail,
    });
  } else if (screenshots === 'not-ready') {
    risks.push({
      level: 'blocker',
      code: `SCREENSHOTS_NOT_READY_${locale}`,
      title: R().screenshotsNotReady(locale),
      detail: R().screenshotsNotReadyDetail,
    });
  }
  return risks;
}
