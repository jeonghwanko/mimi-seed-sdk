/**
 * 경쟁 앱 관찰 — App Store **공개** 데이터만 읽는다 (iTunes Search/Lookup API, 고객 리뷰 RSS).
 *
 * 자격증명이 없다. 남의 앱이라 App Store Connect API 는 못 쓰고, 다운로드·매출 같은 비공개 수치는
 * 어디에서도 얻을 수 없다. Google Play 는 공개 API 가 없어 다루지 않는다 — 스토어 웹페이지 스크래핑은
 * 약관상 애매하고 마크업이 바뀌면 조용히 틀린 값을 낸다.
 *
 * 변화 감지(watchApp)는 `~/.mimi-seed/market-watch/<country>-<appId>.json` 의 기준점과 비교한다.
 * 기준점은 market_save_baseline(save: true)일 때만 바뀐다 — 확인만 한 호출이 기준점을 덮으면, 아무도 읽지 않은 실행이
 * 그 사이의 변화를 지워 버린다.
 */

import { writeJsonAtomic } from '#core/atomic-write.js';
import { lookupApp, type AppSnapshot } from './apps.js';
import { baselinePath, diffSnapshots, readBaseline, toBaselineSnapshot, type FieldChange, type WatchBaseline } from './baseline.js';
import { collectReviews, type MarketReview } from './reviews.js';
import { marketMessages as M } from './messages.js';

export { ITUNES_BASE, APP_ID_RE, COUNTRY_RE, COUNTRY_INPUT_RE } from './client.js';
export { lookupApp, searchApps, toSnapshot, SEARCH_MAX_LIMIT, type AppSnapshot, type SearchHit } from './apps.js';
export { listReviews, parseReviewFeed, REVIEW_PAGE_SIZE, REVIEW_MAX_PAGE, type MarketReview } from './reviews.js';
export { baselinePath, diffSnapshots, watchDir, type FieldChange, type WatchBaseline } from './baseline.js';

export interface WatchResult {
  app: { appId: number; name: string; country: string; url: string };
  baselineSavedAt: string | null;
  changes: FieldChange[];
  /** 기준점 이후 새로 달린 리뷰 — 이미 본 리뷰에 닿을 때까지 페이지를 넘겨 모은다. */
  newReviews: MarketReview[];
  /** 새 리뷰를 끝까지 모으지 못했다 — 피드가 주는 최근 500개가 전부 새 리뷰였거나, 2페이지 이후를 읽다 실패했다. */
  newReviewsMayBeTruncated: boolean;
  /** 2페이지 이후를 읽다 난 오류 (없으면 null). 이때 market_save_baseline 은 저장하지 않고 실패한다. */
  reviewPageError: string | null;
  current: AppSnapshot;
  saved: boolean;
  baselineFile: string;
}

export async function watchApp(opts: {
  appId?: string;
  bundleId?: string;
  country: string;
  save: boolean;
  home?: string;
}): Promise<WatchResult> {
  const current = await lookupApp(opts);
  const file = baselinePath(opts.country, current.appId, opts.home);
  const baseline = readBaseline(file, opts.country, current.appId);
  const since = baseline?.latestReviewId ?? null;
  const { newReviews, latestReviewId, truncated, pageFailure } = await collectReviews(
    String(current.appId), opts.country, since, baseline === null,
  );

  const snap = toBaselineSnapshot(current);
  const changes = baseline ? diffSnapshots(baseline.snapshot, snap) : [];

  if (opts.save) {
    // 읽지 못한 페이지가 있으면 저장하지 않는다 — 최신 id 로 기준점을 옮기면 그 페이지의 새 리뷰는 영영 보고되지 않는다.
    if (pageFailure) throw new Error(M().saveRefused(pageFailure.page, pageFailure.reason, file));
    const next: WatchBaseline = { savedAt: new Date().toISOString(), country: opts.country, snapshot: snap, latestReviewId };
    writeJsonAtomic(file, next);
  }

  return {
    app: { appId: current.appId, name: current.name, country: opts.country, url: current.url },
    baselineSavedAt: baseline?.savedAt ?? null,
    changes,
    newReviews,
    newReviewsMayBeTruncated: truncated,
    reviewPageError: pageFailure ? M().reviewPageFailed(pageFailure.page, pageFailure.reason) : null,
    current,
    saved: opts.save,
    baselineFile: file,
  };
}
