import { encodePathSegment } from '../lib/url-path.js';
import { ITUNES_BASE, assertAppId, assertCountry, getJson, str, type Raw } from './client.js';
import { marketMessages as M } from './messages.js';

/** 리뷰 RSS 는 페이지당 50개, 최대 10페이지(최근 500개)까지만 준다. */
export const REVIEW_MAX_PAGE = 10;
export const REVIEW_PAGE_SIZE = 50;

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

const label = (v: unknown): string => str((v as { label?: unknown } | null)?.label);

export function parseReviewFeed(body: unknown): { reviews: MarketReview[]; lastPage: number } {
  const { reviews, lastPage } = parseReviewFeedDetail(body);
  return { reviews, lastPage };
}

/** lastPageKnown: lastPage 를 rel=last 링크에서 읽었는가. 링크가 없으면 lastPage 는 추정(1)일 뿐이다. */
function parseReviewFeedDetail(body: unknown): { reviews: MarketReview[]; lastPage: number; lastPageKnown: boolean } {
  const feed = (body as { feed?: Raw } | null)?.feed;
  if (!feed || typeof feed !== 'object' || Array.isArray(feed)) throw new Error(M().invalidFeed);
  const raw = feed.entry;
  // 항목이 하나뿐이면 RSS→JSON 변환기가 배열 대신 객체 하나를 준다.
  const entries: Raw[] = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw as Raw] : [];
  if ((raw != null && typeof raw !== 'object') || entries.some((entry) => !entry || typeof entry !== 'object')) {
    throw new Error(M().invalidFeed);
  }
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
  if (reviews.some((review) => !review.id.trim())) throw new Error(M().invalidFeed);
  let lastPage = reviews.length > 0 ? 1 : 0;
  let lastPageKnown = false;
  const links = Array.isArray(feed.link) ? (feed.link as Raw[]) : [];
  for (const l of links) {
    const attrs = (l?.attributes ?? {}) as Raw;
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
  const { page, reviews, lastPage } = await fetchReviewPage(opts);
  return { page, lastPage, reviews };
}

async function fetchReviewPage(opts: { appId: string; country: string; page: number }) {
  assertCountry(opts.country);
  assertAppId(opts.appId);
  const page = Math.min(Math.max(Math.trunc(opts.page), 1), REVIEW_MAX_PAGE);
  const url =
    `${ITUNES_BASE}/${encodePathSegment(opts.country)}/rss/customerreviews` +
    `/page=${page}/id=${encodePathSegment(opts.appId)}/sortby=mostrecent/json`;
  return { page, ...parseReviewFeedDetail(await getJson(url, M().reviews)) };
}

/** id 가 숫자 문자열이라 길이가 다르면 사전순 비교가 틀린다 — BigInt 로 비교한다. */
function isNewer(id: string, than: string | null): boolean {
  if (than === null) return true;
  if (!/^\d+$/.test(id) || !/^\d+$/.test(than)) return id !== than;
  return BigInt(id) > BigInt(than);
}

/** A missing baseline starts at the newest review without reporting historical reviews. */
export async function collectReviews(appId: string, country: string, since: string | null, firstRun: boolean) {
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
      r = await fetchReviewPage({ appId, country, page });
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
    if (firstRun) break; // 첫 기준점: 최신 id 만 있으면 된다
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
  return { newReviews, latestReviewId, truncated, pageFailure };
}
