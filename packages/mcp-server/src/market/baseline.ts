import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppSnapshot } from './apps.js';
import { marketMessages as M } from './messages.js';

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

export function toBaselineSnapshot(s: AppSnapshot): WatchBaseline['snapshot'] {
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

export function readBaseline(file: string, country: string, appId: number): WatchBaseline | null {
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
    if (parsed?.country !== country || parsed.snapshot?.appId !== appId ||
        !Number.isFinite(Date.parse(parsed.savedAt)) ||
        (parsed.latestReviewId !== null && typeof parsed.latestReviewId !== 'string') ||
        !WATCHED_FIELDS.every((field) => Object.hasOwn(parsed.snapshot, field))) {
      throw new Error('Invalid baseline');
    }
    return parsed;
  } catch (error) {
    throw new Error(M().badBaseline(file), { cause: error });
  }
}
