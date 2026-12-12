import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  baselinePath,
  listReviews,
  lookupApp,
  parseReviewFeed,
  searchApps,
  watchApp,
} from '../market/tools.js';
import { withClient } from './helpers.js';

/**
 * 경쟁 앱 관찰 (market_*) — App Store 공개 엔드포인트만 쓴다. 지키는 것:
 *  - 국가·앱 ID 는 네트워크 전에 검증하고, 경로 세그먼트로 들어가는 값은 인코딩된다.
 *  - lookup 은 앱 행만 고르고, 못 찾으면 이유를 말한다.
 *  - 리뷰 RSS: 항목 1개면 객체로 온다, 평점 없는 항목(옛 앱 정보 행)은 리뷰가 아니다, lastPage 는 10 을 넘지 않는다.
 *  - watch: 기준점은 save:true(market_save_baseline)일 때만 바뀐다. 첫 실행은 변화 0, 그다음은 바뀐 필드와 더 새 리뷰만.
 *    새 리뷰가 한 페이지를 넘으면 이미 본 리뷰에 닿을 때까지 다음 페이지를 읽는다.
 *    last 링크가 없으면 꽉 찬 페이지 뒤를 더 읽고, 읽는 사이 밀려 온 중복 리뷰는 한 번만 센다.
 *    2페이지 이후를 못 읽으면 비교는 결과를 돌려주며 알리고, 저장은 기준점을 옮기지 않고 탈출구를 안내하며 실패한다.
 *    10페이지가 덜 찼으면 피드가 스스로 끝난 것이라 잘린 게 아니다.
 *  - 비교 도구는 읽기 전용으로 표시되고, 공개 스키마의 국가 pattern 은 대문자도 받는다. 앞뒤 공백은 서버가 지운다.
 */

const APP = {
  wrapperType: 'software',
  kind: 'software',
  trackId: 1000000001,
  bundleId: 'com.example.app',
  trackName: 'Example App',
  artistName: 'Example Developer',
  trackViewUrl: 'https://apps.apple.com/us/app/example/id1000000001',
  version: '1.0.0',
  currentVersionReleaseDate: '2026-11-01T00:00:00Z',
  releaseNotes: 'Bug fixes.',
  releaseDate: '2025-01-01T00:00:00Z',
  price: 0,
  formattedPrice: 'Free',
  currency: 'USD',
  averageUserRating: 4.512345,
  userRatingCount: 100,
  averageUserRatingForCurrentVersion: 4.5,
  userRatingCountForCurrentVersion: 10,
  primaryGenreName: 'Productivity',
  contentAdvisoryRating: '4+',
  fileSizeBytes: '12345678',
  minimumOsVersion: '16.0',
  screenshotUrls: ['a', 'b'],
  ipadScreenshotUrls: ['c'],
  description: 'An example app.',
};

function review(id: string, rating = 5) {
  return {
    id: { label: id },
    author: { name: { label: 'reviewer' } },
    'im:rating': { label: String(rating) },
    'im:version': { label: '1.0.0' },
    title: { label: `title ${id}` },
    content: { label: `content ${id}`, attributes: { type: 'text' } },
    updated: { label: '2026-11-30T00:00:00-07:00' },
    'im:voteSum': { label: '0' },
    'im:voteCount': { label: '0' },
  };
}

function feed(entries: unknown, lastPage = 1) {
  return {
    feed: {
      entry: entries,
      link: [{ attributes: { rel: 'last', href: `https://itunes.apple.com/us/rss/customerreviews/page=${lastPage}/id=1000000001/sortby=mostrecent/xml` } }],
    },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
let state: {
  app: Record<string, unknown>;
  reviews: unknown[];
  noLastLink?: boolean;
  failPage?: number;
  beforePage?: (page: number) => void;
};
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'market-'));
  state = { app: { ...APP }, reviews: [review('300'), review('200', 2)] };
  fetchMock = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/lookup' || url.pathname === '/search') return json({ resultCount: 1, results: [{ wrapperType: 'artist', artistId: 1 }, state.app] });
    if (url.pathname.includes('/rss/customerreviews/')) {
      // 실제 피드처럼 페이지당 50개, 최대 10페이지
      const page = Number(/\/page=(\d+)\//.exec(url.pathname)?.[1] ?? '1');
      if (state.failPage === page) return json({}, 400);
      state.beforePage?.(page);
      const last = Math.min(Math.max(Math.ceil(state.reviews.length / 50), 1), 10);
      const body = feed(state.reviews.slice((page - 1) * 50, page * 50), last) as { feed: Record<string, unknown> };
      if (state.noLastLink) delete body.feed.link;
      return json(body);
    }
    return json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('lookup / search', () => {
  it('조회 결과가 여러 개면 요청한 앱 ID 또는 번들 ID와 일치하는 행만 고른다', async () => {
    const other = { ...APP, trackId: 1000000002, bundleId: 'com.example.other' };
    const rows = { results: [other, APP] };
    fetchMock.mockResolvedValueOnce(json(rows)).mockResolvedValueOnce(json(rows));
    expect((await lookupApp({ appId: '1000000001', country: 'us' })).bundleId).toBe(APP.bundleId);
    expect((await lookupApp({ bundleId: APP.bundleId, country: 'us' })).appId).toBe(APP.trackId);
    await expect(lookupApp({ appId: '1000000002', country: 'us' })).rejects.toThrow(/1000000002/);
  });

  it('빈 숫자 문자열은 0 이 아니라 null 이다', async () => {
    state.app = { ...APP, fileSizeBytes: '', averageUserRating: ' ' };
    const s = await lookupApp({ appId: '1000000001', country: 'us' });
    expect(s.fileSizeBytes).toBeNull();
    expect(s.averageUserRating).toBeNull();
  });

  it('lookup 은 앱 행만 골라 스냅샷으로 바꾼다', async () => {
    const s = await lookupApp({ appId: '1000000001', country: 'us' });
    expect(s).toMatchObject({ appId: 1000000001, bundleId: 'com.example.app', version: '1.0.0', screenshotCount: 3, fileSizeBytes: 12345678, contentRating: '4+' });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get('id')).toBe('1000000001');
    expect(url.searchParams.get('country')).toBe('us');
  });

  it('bundleId 로도 찾고, 둘 다 주거나 둘 다 없으면 네트워크 전에 거절한다', async () => {
    await lookupApp({ bundleId: 'com.example.app', country: 'kr' });
    expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get('bundleId')).toBe('com.example.app');
    fetchMock.mockClear();
    await expect(lookupApp({ country: 'us' })).rejects.toThrow();
    await expect(lookupApp({ appId: '1', bundleId: 'com.example.app', country: 'us' })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('국가 코드·앱 ID 형식이 틀리면 네트워크 전에 거절한다', async () => {
    await expect(lookupApp({ appId: '1', country: 'USA' })).rejects.toThrow();
    await expect(listReviews({ appId: '../x', country: 'us', page: 1 })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('결과가 없으면 나라·ID 를 말하는 오류를 낸다', async () => {
    fetchMock.mockResolvedValueOnce(json({ resultCount: 0, results: [] }));
    await expect(lookupApp({ appId: '1000000002', country: 'jp' })).rejects.toThrow(/1000000002/);
  });

  it('HTTP 실패와 JSON 이 아닌 응답을 구분해 알린다', async () => {
    fetchMock.mockResolvedValueOnce(new Response('nope', { status: 403 }));
    await expect(lookupApp({ appId: '1000000001', country: 'us' })).rejects.toThrow(/403/);
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 200 }));
    await expect(lookupApp({ appId: '1000000001', country: 'us' })).rejects.toThrow(/JSON/);
  });

  it('search 는 entity=software 로 보내고 limit 을 50 으로 자른다', async () => {
    const hits = await searchApps({ term: 'example', country: 'us', limit: 999 });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get('entity')).toBe('software');
    expect(url.searchParams.get('limit')).toBe('50');
    expect(hits.map((h) => h.appId)).toEqual([1000000001]); // artist 행은 빠진다
  });
});

describe('reviews RSS', () => {
  it('항목이 하나면 객체로 와도 받고, 평점 없는 항목은 버린다', () => {
    expect(parseReviewFeed(feed(review('7'))).reviews.map((r) => r.id)).toEqual(['7']);
    const appRow = { id: { label: 'app' }, title: { label: 'Example App' } };
    expect(parseReviewFeed(feed([appRow, review('8', 3)])).reviews).toEqual([
      expect.objectContaining({ id: '8', rating: 3, version: '1.0.0' }),
    ]);
  });

  it('평점이 1–5 정수가 아닌 항목은 리뷰로 치지 않는다', () => {
    const odd = { ...review('9'), 'im:rating': { label: 'n/a' } };
    const zero = { ...review('10'), 'im:rating': { label: '0' } };
    expect(parseReviewFeed(feed([odd, zero, review('11', 4)])).reviews.map((r) => r.id)).toEqual(['11']);
  });

  it('lastPage 는 last 링크에서 읽고 10 을 넘지 않는다. 리뷰가 없으면 0', () => {
    expect(parseReviewFeed(feed([review('1')], 4)).lastPage).toBe(4);
    expect(parseReviewFeed(feed([review('1')], 40)).lastPage).toBe(10);
    expect(parseReviewFeed({ feed: {} })).toEqual({ reviews: [], lastPage: 0 });
  });

  it('페이지는 1–10 으로 자르고 경로에 국가·ID 를 넣는다', async () => {
    const r = await listReviews({ appId: '1000000001', country: 'kr', page: 99 });
    expect(r.page).toBe(10);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://itunes.apple.com/kr/rss/customerreviews/page=10/id=1000000001/sortby=mostrecent/json',
    );
  });
});

describe('watch', () => {
  const run = (save: boolean) => watchApp({ appId: '1000000001', country: 'us', save, home });

  it('리뷰 응답이 잘못되면 기존 기준점을 유지한다', async () => {
    const { baselineFile } = await run(true);
    const original = fs.readFileSync(baselineFile, 'utf8');
    for (const invalid of [{}, { feed: { entry: 'error' } }, feed([review('')])]) {
      fetchMock.mockResolvedValueOnce(json({ results: [APP] })).mockResolvedValueOnce(json(invalid));
      await expect(run(true)).rejects.toThrow(/RSS/);
      expect(fs.readFileSync(baselineFile, 'utf8')).toBe(original);
    }
  });

  it('다른 앱이나 국가의 기준점은 비교하거나 덮어쓰지 않는다', async () => {
    const { baselineFile } = await run(true);
    const original = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
    for (const patch of [{ country: 'kr' }, { snapshot: { ...original.snapshot, appId: 1000000002 } }]) {
      const saved = JSON.stringify({ ...original, ...patch });
      fs.writeFileSync(baselineFile, saved);
      await expect(run(false)).rejects.toThrow(/market_save_baseline/);
      await expect(run(true)).rejects.toThrow(/market_save_baseline/);
      expect(fs.readFileSync(baselineFile, 'utf8')).toBe(saved);
    }
  });

  it('기준점 없이 save:false 면 아무것도 쓰지 않는다', async () => {
    const r = await run(false);
    expect(r).toMatchObject({ baselineSavedAt: null, changes: [], newReviews: [], saved: false });
    expect(fs.existsSync(baselinePath('us', 1000000001, home))).toBe(false);
  });

  it('저장 후에는 바뀐 필드와 더 새 리뷰만 돌려주고, save:false 는 기준점을 그대로 둔다', async () => {
    await run(true);
    const file = baselinePath('us', 1000000001, home);
    const saved = fs.readFileSync(file, 'utf8');
    expect(JSON.parse(saved)).toMatchObject({ latestReviewId: '300', snapshot: { version: '1.0.0' } });
    expect(saved).not.toContain('An example app.'); // 설명 전문 대신 해시·길이만

    state.app = { ...APP, version: '1.1.0', releaseNotes: 'New things.', averageUserRating: 4.514, description: 'Changed.' };
    // 길이가 다른 숫자 id — 사전순이면 '1000' < '300' 으로 틀린다
    state.reviews = [review('1000', 1), review('300'), review('200', 2)];

    const r = await run(false);
    expect(r.changes.map((c) => c.field)).toEqual(['version', 'releaseNotes', 'description']); // 평점 4.51 → 4.51 은 잡음
    expect(r.changes[0]).toEqual({ field: 'version', before: '1.0.0', after: '1.1.0' });
    // 설명 변화는 언어와 무관한 길이 값으로만
    expect(r.changes[2]).toEqual({ field: 'description', before: { length: 15 }, after: { length: 8 } });
    expect(r.newReviews.map((x) => x.id)).toEqual(['1000']);
    expect(r.newReviewsMayBeTruncated).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);

    await run(true);
    const again = await run(false);
    expect(again.changes).toEqual([]);
    expect(again.newReviews).toEqual([]);
  });

  const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => review(String(from - i)));
  const reviewPages = () =>
    fetchMock.mock.calls.filter(([u]) => String(u).includes('/rss/')).map(([u]) => /page=(\d+)/.exec(String(u))?.[1]);

  it('새 리뷰가 한 페이지를 넘으면 이미 본 리뷰까지 다음 페이지를 읽는다', async () => {
    await run(true); // 기준점 latestReviewId = 300
    state.reviews = [...many(1120, 120), review('300'), review('200', 2)];
    const r = await run(true);
    expect(r.newReviews).toHaveLength(120);
    expect(r.newReviewsMayBeTruncated).toBe(false);
    expect(reviewPages()).toEqual(['1', '1', '2', '3']); // 첫 저장 1페이지 + 이번 3페이지
    expect(JSON.parse(fs.readFileSync(baselinePath('us', 1000000001, home), 'utf8')).latestReviewId).toBe('1120');
  });

  it('피드의 최근 500개가 모두 새 리뷰면 잘렸다고 알린다', async () => {
    await run(true);
    state.reviews = many(5000, 600);
    const r = await run(false);
    expect(r.newReviews).toHaveLength(500);
    expect(r.newReviewsMayBeTruncated).toBe(true);
  });

  it('10페이지가 덜 찼으면 피드가 스스로 끝난 것이라 잘린 게 아니다', async () => {
    await run(true);
    state.reviews = many(5000, 470);
    const r = await run(false);
    expect(r.newReviews).toHaveLength(470);
    expect(r.newReviewsMayBeTruncated).toBe(false);
  });

  it('새 리뷰가 한 페이지를 꽉 채워도 피드가 거기서 끝나면 잘린 게 아니다', async () => {
    await run(true);
    state.reviews = many(900, 50);
    const r = await run(false);
    expect(r.newReviews).toHaveLength(50);
    expect(r.newReviewsMayBeTruncated).toBe(false);
    expect(reviewPages()).toEqual(['1', '1']);
  });

  it('last 링크가 없으면 꽉 찬 페이지를 피드 끝으로 보지 않고 다음 페이지를 읽는다', async () => {
    await run(true);
    state.noLastLink = true;
    state.reviews = [...many(1120, 120), review('300')];
    const r = await run(false);
    expect(r.newReviews).toHaveLength(120);
    expect(reviewPages()).toEqual(['1', '1', '2', '3']);
  });

  it('last 링크 없이 꽉 찬 페이지 다음이 비어 있으면 거기서 멈추고 잘린 게 아니다', async () => {
    await run(true);
    state.noLastLink = true;
    state.reviews = many(900, 50);
    const r = await run(false);
    expect(r.newReviews).toHaveLength(50);
    expect(r.newReviewsMayBeTruncated).toBe(false);
    expect(reviewPages()).toEqual(['1', '1', '2']);
  });

  it('읽는 사이 새 리뷰가 달려 페이지가 밀려도 같은 리뷰를 두 번 세지 않는다', async () => {
    await run(true);
    state.reviews = [...many(1120, 120), review('300')];
    state.beforePage = (page) => {
      if (page === 2) state.reviews = [review('1121'), ...state.reviews]; // 1페이지 마지막 리뷰가 2페이지 첫머리로 밀린다
    };
    const r = await run(false);
    const ids = r.newReviews.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(120);
  });

  it('2페이지 이후를 못 읽으면 비교는 변화를 돌려주며 알리고, 저장은 기준점을 옮기지 않는다', async () => {
    await run(true);
    const file = baselinePath('us', 1000000001, home);
    const saved = fs.readFileSync(file, 'utf8');
    state.app = { ...APP, version: '1.1.0' };
    state.reviews = [...many(1120, 120), review('300')];
    state.failPage = 2;

    const r = await run(false);
    expect(r.changes.map((c) => c.field)).toContain('version');
    expect(r.newReviews).toHaveLength(50);
    expect(r.newReviewsMayBeTruncated).toBe(true);
    expect(r.reviewPageError).toMatch(/2/);
    // 비교만 했으니 "저장하지 않았다"는 말은 없다
    expect(r.reviewPageError).not.toMatch(/baseline|기준점/);

    // 저장 거부는 계속 실패할 때의 탈출구(기준점 파일을 지우고 다시 저장)까지 알린다
    const err = await run(true).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/2/);
    expect((err as Error).message).toContain(file);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
  });

  it('1페이지를 못 읽으면 실패한다', async () => {
    await run(true);
    state.failPage = 1;
    await expect(run(false)).rejects.toThrow();
  });

  it('깨진 기준점 파일은 다른 값으로 덮지 않고, 저장 도구 이름으로 복구를 안내한다', async () => {
    const file = baselinePath('us', 1000000001, home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{broken');
    await expect(run(true)).rejects.toThrow(/market_save_baseline/);
    await expect(run(true)).rejects.not.toThrow(/save: true/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{broken');
  });
});

describe('MCP 표면', () => {
  it('market_watch_app 은 설명 전문을 빼고 돌려준다', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    await withClient(async (client) => {
      const res = await client.callTool({ name: 'market_watch_app', arguments: { appId: '1000000001' } });
      const body = JSON.parse((res.content as Array<{ text: string }>)[0].text);
      expect(body.current.description).toBeUndefined();
      expect(body.app).toMatchObject({ appId: 1000000001, country: 'us' });
      expect(fs.existsSync(baselinePath('us', 1000000001, home))).toBe(false);
    });
  });

  it('market_save_baseline 은 승인 대화상자 없이 기준점을 쓰고, 대문자 국가 코드도 받는다', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    await withClient(async (client) => {
      const res = await client.callTool({ name: 'market_save_baseline', arguments: { appId: '1000000001', country: 'KR' } });
      expect(res.isError).toBeFalsy();
      expect(fs.existsSync(baselinePath('kr', 1000000001, home))).toBe(true);
      // 앞뒤 공백은 서버가 지운다
      const spaced = await client.callTool({ name: 'market_lookup_app', arguments: { appId: '1000000001', country: ' jp ' } });
      expect(spaced.isError).toBeFalsy();
      expect(JSON.parse((spaced.content as Array<{ text: string }>)[0].text)).toMatchObject({ appId: 1000000001 });
    });
  });

  it('비교 도구는 읽기 전용, 저장 도구만 쓰기로 표시되고 공개 국가 pattern 은 대문자를 받는다', async () => {
    await withClient(async (client) => {
      const { tools } = await client.listTools();
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      expect(byName.market_watch_app.annotations?.readOnlyHint).toBe(true);
      // 쓰기 도구는 readOnlyHint 를 생략한다 — 명세상 기본값 false 와 같다
      expect(byName.market_save_baseline.annotations?.readOnlyHint ?? false).toBe(false);
      expect(byName.market_watch_app.inputSchema.properties).not.toHaveProperty('save');
      const props = byName.market_lookup_app.inputSchema.properties as Record<string, { pattern?: string }>;
      expect(props.country.pattern).toBeDefined();
      expect(new RegExp(props.country.pattern as string).test('KR')).toBe(true);
    });
  });

  it('잘못된 appId 는 스키마에서 막힌다', async () => {
    await withClient(async (client) => {
      const res = await client.callTool({ name: 'market_list_reviews', arguments: { appId: '../tokens' } });
      expect(res.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
