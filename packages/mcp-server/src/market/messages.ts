import { catalog } from '#core/lang.js';

export const marketMessages = catalog(
  {
    badCountry: (v: string) => `country 는 소문자 두 글자 국가 코드여야 합니다 (예: us, kr) — ${v}`,
    badAppId: (v: string) => `appId 는 App Store 숫자 ID 여야 합니다 (apps.apple.com/…/id<숫자>) — ${v}`,
    needId: 'appId 와 bundleId 중 하나만 주세요.',
    notFound: (q: string, country: string) =>
      `${country.toUpperCase()} 스토어에서 ${q} 앱을 찾지 못했습니다 — 그 나라에 출시되지 않았거나 ID 가 틀렸습니다.`,
    httpFailed: (what: string, status: number) => `${what} 요청 실패 (HTTP ${status}).`,
    badJson: (what: string) => `${what} 응답이 JSON 이 아닙니다 — Apple 이 형식을 바꿨을 수 있습니다.`,
    badBaseline: (file: string) => `기준점 파일을 읽지 못했습니다(${file}) — 지우고 market_save_baseline 으로 다시 저장하세요.`,
    reviewPageFailed: (page: number, reason: string) =>
      `리뷰 ${page}페이지를 읽지 못했습니다 — 그보다 오래된 새 리뷰는 빠졌을 수 있습니다. (${reason})`,
    saveRefused: (page: number, reason: string, file: string) =>
      `리뷰 ${page}페이지를 읽지 못해 기준점을 저장하지 않았습니다 — 저장하면 그 페이지의 새 리뷰를 건너뛰게 됩니다. 잠시 뒤 다시 시도하세요. ` +
      `계속 실패하면 ${file} 을 지우고 다시 저장하면 1페이지만 읽어 새로 시작합니다 (그때까지 쌓인 새 리뷰는 보고되지 않습니다). (${reason})`,
    lookup: '앱 조회',
    search: '앱 검색',
    invalidFeed: '리뷰 RSS 응답 형식이 올바르지 않습니다.',
    reviews: '리뷰 RSS',
  },
  {
    badCountry: (v: string) => `country must be a lowercase two-letter country code (e.g. us, kr) — ${v}`,
    badAppId: (v: string) => `appId must be the numeric App Store ID (apps.apple.com/…/id<digits>) — ${v}`,
    needId: 'Pass exactly one of appId and bundleId.',
    notFound: (q: string, country: string) =>
      `App ${q} was not found in the ${country.toUpperCase()} store — it is not released there or the ID is wrong.`,
    httpFailed: (what: string, status: number) => `${what} request failed (HTTP ${status}).`,
    badJson: (what: string) => `${what} response is not JSON — Apple may have changed the format.`,
    badBaseline: (file: string) => `Could not read the baseline file (${file}) — delete it and save again with market_save_baseline.`,
    reviewPageFailed: (page: number, reason: string) =>
      `Could not read review page ${page} — older new reviews may be missing. (${reason})`,
    saveRefused: (page: number, reason: string, file: string) =>
      `Could not read review page ${page}, so the baseline was not saved — saving would skip the new reviews on that page. Try again shortly. ` +
      `If it keeps failing, delete ${file} and save again: that reads page 1 only and starts over (new reviews posted until then are not reported). (${reason})`,
    lookup: 'App lookup',
    search: 'App search',
    invalidFeed: 'The review feed has an invalid format.',
    reviews: 'Reviews RSS',
  },
);
