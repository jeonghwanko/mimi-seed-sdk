import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeJsonAtomic } from '#core/atomic-write.js';
import { catalog } from '#core/lang.js';
import { fetchWithTimeout } from '../lib/http.js';
import { encodePathSegment } from '../lib/url-path.js';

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

export const ITUNES_BASE = 'https://itunes.apple.com';
export const COUNTRY_RE = /^[a-z]{2}$/;
/** 도구 입력용 — 대소문자를 받고 register 가 소문자로 바꾼다. */
export const COUNTRY_INPUT_RE = /^[A-Za-z]{2}$/;
export const APP_ID_RE = /^[1-9][0-9]{0,14}$/;
/** 리뷰 RSS 는 페이지당 50개, 최대 10페이지(최근 500개)까지만 준다. */
export const REVIEW_MAX_PAGE = 10;
export const REVIEW_PAGE_SIZE = 50;
export const SEARCH_MAX_LIMIT = 50;

const M = catalog(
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
    reviews: 'Reviews RSS',
  },
);

export interface AppSnapshot {
  appId: number;
  bundleId: string;
  name: string;
  developer: string;
  url: string;
  version: string;
  currentVersionReleaseDate: string | null;
  releaseNotes: string;
  firstReleaseDate: string | null;
  price: number;
  formattedPrice: string | null;
  currency: string | null;
  averageUserRating: number | null;
  userRatingCount: number | null;
  averageUserRatingForCurrentVersion: number | null;
  userRatingCountForCurrentVersion: number | null;
  primaryGenre: string | null;
  contentRating: string | null;
  fileSizeBytes: number | null;
  minimumOsVersion: string | null;
  screenshotCount: number;
  description: string;
}

export interface MarketReview {
  id: string;
  author: string;
  rating: number;
  version: string | null;
  title: string;
  content: string;
  updated: string | null;
  voteSum: number;
  voteCount: number;
}

function assertCountry(country: string): void {
  if (!COUNTRY_RE.test(country)) throw new Error(M().badCountry(country));
}

function assertAppId(appId: string): void {
  if (!APP_ID_RE.test(appId)) throw new Error(M().badAppId(appId));
}

async function getJson(url: string, what: string): Promise<unknown> {
  const res = await fetchWithTimeout(url, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(M().httpFailed(what, res.status));
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(M().badJson(what), { cause: error });
  }
}

type Raw = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const numOrNull = (v: unknown): number | null => {
  // Number('') 과 Number('  ') 은 0 이다 — 빈 값을 0 으로 기록하면 다음 비교가 가짜 변화를 낸다.
  const n = typeof v === 'string' ? (v.trim() === '' ? null : Number(v)) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

export function toSnapshot(r: Raw): AppSnapshot {
  const shots = [r.screenshotUrls, r.ipadScreenshotUrls].reduce<number>(
    (n, list) => n + (Array.isArray(list) ? list.length : 0),
    0,
  );
  return {
    appId: numOrNull(r.trackId) ?? 0,
    bundleId: str(r.bundleId),
    name: str(r.trackName),
    developer: str(r.artistName) || str(r.sellerName),
    url: str(r.trackViewUrl),
    version: str(r.version),
    currentVersionReleaseDate: strOrNull(r.currentVersionReleaseDate),
    releaseNotes: str(r.releaseNotes),
    firstReleaseDate: strOrNull(r.releaseDate),
    price: numOrNull(r.price) ?? 0,
    formattedPrice: strOrNull(r.formattedPrice),
    currency: strOrNull(r.currency),
    averageUserRating: numOrNull(r.averageUserRating),
    userRatingCount: numOrNull(r.userRatingCount),
    averageUserRatingForCurrentVersion: numOrNull(r.averageUserRatingForCurrentVersion),
    userRatingCountForCurrentVersion: numOrNull(r.userRatingCountForCurrentVersion),
    primaryGenre: strOrNull(r.primaryGenreName),
    contentRating: strOrNull(r.contentAdvisoryRating) ?? strOrNull(r.trackContentRating),
    fileSizeBytes: numOrNull(r.fileSizeBytes),
    minimumOsVersion: strOrNull(r.minimumOsVersion),
    screenshotCount: shots,
    description: str(r.description),
  };
}

/** 앱(software) 행만 — entity=software 여도 개발자(artist) 행 등이 섞일 수 있다. */
function appRows(body: unknown): Raw[] {
  const list = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (x): x is Raw =>
      typeof x === 'object' && x !== null &&
      ((x as Raw).wrapperType === 'software' || (x as Raw).kind === 'software') &&
      numOrNull((x as Raw).trackId) !== null,
  );
}

export interface SearchHit {
  appId: number;
  bundleId: string;
  name: string;
  developer: string;
  version: string;
  averageUserRating: number | null;
  userRatingCount: number | null;
  price: number;
  primaryGenre: string | null;
  url: string;
}

export async function searchApps(opts: { term: string; country: string; limit: number }): Promise<SearchHit[]> {
  assertCountry(opts.country);
  const url = new URL('/search', ITUNES_BASE);
  url.searchParams.set('term', opts.term);
  url.searchParams.set('country', opts.country);
  url.searchParams.set('entity', 'software');
  url.searchParams.set('limit', String(Math.min(Math.max(opts.limit, 1), SEARCH_MAX_LIMIT)));
  const body = await getJson(url.toString(), M().search);
  return appRows(body).map((r) => {
    const s = toSnapshot(r);
    return {
      appId: s.appId,
      bundleId: s.bundleId,
      name: s.name,
      developer: s.developer,
      version: s.version,
      averageUserRating: s.averageUserRating,
      userRatingCount: s.userRatingCount,
      price: s.price,
      primaryGenre: s.primaryGenre,
      url: s.url,
    };
  });
}

export async function lookupApp(opts: { appId?: string; bundleId?: string; country: string }): Promise<AppSnapshot> {
  assertCountry(opts.country);
  if ((opts.appId === undefined) === (opts.bundleId === undefined)) throw new Error(M().needId);
  const url = new URL('/lookup', ITUNES_BASE);
  if (opts.appId !== undefined) {
    assertAppId(opts.appId);
    url.searchParams.set('id', opts.appId);
  } else {
    url.searchParams.set('bundleId', opts.bundleId as string);
  }
  url.searchParams.set('country', opts.country);
  url.searchParams.set('entity', 'software');
  const body = await getJson(url.toString(), M().lookup);
  const app = appRows(body)[0];
  if (!app) throw new Error(M().notFound(opts.appId ?? (opts.bundleId as string), opts.country));
  return toSnapshot(app);
}

const label = (v: unknown): string => str((v as { label?: unknown } | null)?.label);

export function parseReviewFeed(body: unknown): { reviews: MarketReview[]; lastPage: number } {
  const { reviews, lastPage } = parseReviewFeedDetail(body);
  return { reviews, lastPage };
}

/** lastPageKnown: lastPage 를 rel=last 링크에서 읽었는가. 링크가 없으면 lastPage 는 추정(1)일 뿐이다. */
function parseReviewFeedDetail(body: unknown): { reviews: MarketReview[]; lastPage: number; lastPageKnown: boolean } {
  const feed = (body as { feed?: Raw } | null)?.feed ?? {};
  const raw = feed.entry;
  // 항목이 하나뿐이면 RSS→JSON 변환기가 배열 대신 객체 하나를 준다.
  const entries: Raw[] = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw as Raw] : [];
  const reviews = entries
    // 옛 형식은 첫 항목에 앱 자체 정보를 넣었다 — 1–5 정수 평점이 없는 항목은 리뷰가 아니다.
    .filter((e) => /^[1-5]$/.test(label(e['im:rating'])))
    .map((e) => ({
      id: label(e.id),
      author: label((e.author as Raw | undefined)?.name),
      rating: Number(label(e['im:rating'])),
      version: label(e['im:version']) || null,
      title: label(e.title),
      content: label(e.content),
      updated: label(e.updated) || null,
      voteSum: Number(label(e['im:voteSum'])) || 0,
      voteCount: Number(label(e['im:voteCount'])) || 0,
    }));
  let lastPage = reviews.length > 0 ? 1 : 0;
  let lastPageKnown = false;
  const links = Array.isArray(feed.link) ? (feed.link as Raw[]) : [];
  for (const l of links) {
    const attrs = (l.attributes ?? {}) as Raw;
    if (attrs.rel !== 'last') continue;
    const m = /\/page=(\d+)\//.exec(str(attrs.href));
    if (m) {
      lastPage = Math.min(Number(m[1]), REVIEW_MAX_PAGE);
      lastPageKnown = true;
    }
  }
  return { reviews, lastPage, lastPageKnown };
}

export async function listReviews(opts: {
  appId: string;
  country: string;
  page: number;
}): Promise<{ page: number; lastPage: number; reviews: MarketReview[] }> {
  const page = Math.min(Math.max(Math.trunc(opts.page), 1), REVIEW_MAX_PAGE);
  const { reviews, lastPage } = await fetchReviewPage(opts);
  return { page, lastPage, reviews };
}

async function fetchReviewPage(opts: { appId: string; country: string; page: number }) {
  assertCountry(opts.country);
  assertAppId(opts.appId);
  const page = Math.min(Math.max(Math.trunc(opts.page), 1), REVIEW_MAX_PAGE);
  const url =
    `${ITUNES_BASE}/${encodePathSegment(opts.country)}/rss/customerreviews` +
    `/page=${page}/id=${encodePathSegment(opts.appId)}/sortby=mostrecent/json`;
  return parseReviewFeedDetail(await getJson(url, M().reviews));
}

// ─── 변화 감지 ───

export interface WatchBaseline {
  savedAt: string;
  country: string;
  snapshot: Omit<AppSnapshot, 'description'> & { descriptionSha256: string; descriptionLength: number };
  /** 기준점 저장 시점에 본 가장 최근 리뷰 id. 리뷰 id 는 시간순으로 커진다. */
  latestReviewId: string | null;
}

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

/** 비교하는 필드 — 순서가 곧 보고 순서다. 평균 평점은 소수점 둘째 자리에서 반올림해 잡음을 줄인다. */
const WATCHED_FIELDS = [
  'name',
  'developer',
  'version',
  'currentVersionReleaseDate',
  'releaseNotes',
  'price',
  'formattedPrice',
  'averageUserRating',
  'userRatingCount',
  'averageUserRatingForCurrentVersion',
  'userRatingCountForCurrentVersion',
  'primaryGenre',
  'contentRating',
  'minimumOsVersion',
  'fileSizeBytes',
  'screenshotCount',
  'descriptionSha256',
] as const;

export function watchDir(home: string = os.homedir()): string {
  return path.join(home, '.mimi-seed', 'market-watch');
}

export function baselinePath(country: string, appId: number, home?: string): string {
  return path.join(watchDir(home), `${country}-${appId}.json`);
}

function toBaselineSnapshot(s: AppSnapshot): WatchBaseline['snapshot'] {
  const { description, ...rest } = s;
  return {
    ...rest,
    descriptionSha256: createHash('sha256').update(description).digest('hex'),
    descriptionLength: description.length,
  };
}

const round2 = (v: unknown) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

export function diffSnapshots(before: WatchBaseline['snapshot'], after: WatchBaseline['snapshot']): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const field of WATCHED_FIELDS) {
    const rating = field.startsWith('averageUserRating');
    const a = rating ? round2(before[field]) : before[field];
    const b = rating ? round2(after[field]) : after[field];
    if (a === b) continue;
    if (field === 'descriptionSha256') {
      // 전문은 저장하지 않는다 — 길이만 언어와 무관한 값으로 알린다.
      changes.push({ field: 'description', before: { length: before.descriptionLength }, after: { length: after.descriptionLength } });
    } else {
      changes.push({ field, before: a, after: b });
    }
  }
  return changes;
}

/** id 가 숫자 문자열이라 길이가 다르면 사전순 비교가 틀린다 — BigInt 로 비교한다. */
function isNewer(id: string, than: string | null): boolean {
  if (than === null) return true;
  if (!/^\d+$/.test(id) || !/^\d+$/.test(than)) return id !== than;
  return BigInt(id) > BigInt(than);
}

function readBaseline(file: string): WatchBaseline | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    // 기준점이 아직 없는 것이 정상 첫 실행이다 — "기준점 없음"으로 보고한다. 다른 읽기 오류는 그대로 던진다.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(text) as WatchBaseline;
    if (!parsed || typeof parsed !== 'object' || !parsed.snapshot) throw new Error('shape');
    return parsed;
  } catch (error) {
    throw new Error(M().badBaseline(file), { cause: error });
  }
}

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
  const baseline = readBaseline(file);
  const since = baseline?.latestReviewId ?? null;

  // 새 리뷰가 한 페이지를 꽉 채우면 다음 페이지도 읽는다 — 1페이지만 보고 기준점을 옮기면
  // 그 뒤 페이지의 리뷰는 영영 보고되지 않는다. 피드가 주는 끝(최대 10페이지)에서 멈춘다.
  const newReviews: MarketReview[] = [];
  // 페이지는 위치(offset)로 나뉜다 — 읽는 사이 새 리뷰가 달리면 한 칸씩 밀려 같은 리뷰가 다음 페이지에 또 온다.
  // 거꾸로 읽는 사이 리뷰가 지워지면 한 칸씩 당겨져 다음 페이지 첫 리뷰 하나를 못 본다. 피드에 커서가 없고
  // 빠진 리뷰는 응답 어디에도 흔적이 없어서 감지할 수 없다 — 이 피드로는 지킬 수 없는 한계다.
  const collected = new Set<string>();
  /** 2페이지 이후 읽기 실패 — 비교 결과에는 중립 문구로, 저장은 이것으로 거부한다. */
  let pageFailure: { page: number; reason: string } | null = null;
  let latestReviewId = since;
  /** 새 리뷰를 끝까지 모으지 못했다 (피드 끝까지 전부 새 리뷰였거나, 다음 페이지를 읽지 못했다). */
  let truncated = false;
  for (let page = 1; page <= REVIEW_MAX_PAGE; page += 1) {
    let r: Awaited<ReturnType<typeof fetchReviewPage>>;
    try {
      r = await fetchReviewPage({ appId: String(current.appId), country: opts.country, page });
    } catch (error) {
      // 1페이지가 안 되면 비교할 것이 없다. 그 뒤 페이지는 필드 변화까지 버리지 않고 "잘렸을 수 있음"으로 알린다.
      if (page === 1) throw error;
      pageFailure = { page, reason: error instanceof Error ? error.message : String(error) };
      truncated = true;
      break;
    }
    for (const review of r.reviews) {
      if (isNewer(review.id, latestReviewId)) latestReviewId = review.id;
    }
    if (baseline === null) break; // 첫 기준점: 최신 id 만 있으면 된다
    const fresh = r.reviews.filter((review) => isNewer(review.id, since));
    for (const review of fresh) {
      if (collected.has(review.id)) continue;
      collected.add(review.id);
      newReviews.push(review);
    }
    if (r.reviews.length === 0 || fresh.length < r.reviews.length) break; // 이미 본 리뷰에 닿았다
    if (page >= REVIEW_MAX_PAGE) {
      // 피드가 주는 끝까지 전부 새 리뷰. 마지막 페이지가 덜 찼으면 피드가 스스로 끝난 것이라 놓친 리뷰가 없다.
      truncated = r.reviews.length >= REVIEW_PAGE_SIZE;
      break;
    }
    // last 링크가 없으면 lastPage 는 추정일 뿐이다 — 페이지가 꽉 찼으면 다음 페이지가 있다고 보고 계속 읽는다.
    const feedEnded = r.lastPageKnown ? page >= r.lastPage : r.reviews.length < REVIEW_PAGE_SIZE;
    if (feedEnded) break;
  }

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
