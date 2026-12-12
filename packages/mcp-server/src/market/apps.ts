import { APP_ID_RE, ITUNES_BASE, assertAppId, assertCountry, getJson, str, type Raw } from './client.js';
import { marketMessages as M } from './messages.js';

export const SEARCH_MAX_LIMIT = 50;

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
      APP_ID_RE.test(String((x as Raw).trackId)),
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
  const app = appRows(body).find((row) => opts.appId !== undefined
    ? String(row.trackId) === opts.appId
    : row.bundleId === opts.bundleId);
  if (!app) throw new Error(M().notFound(opts.appId ?? (opts.bundleId as string), opts.country));
  return toSnapshot(app);
}
