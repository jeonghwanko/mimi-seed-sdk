import { requirePlayStoreAuth } from '../helpers.js';
import { listTracks } from '../playstore/tools.js';
import { getReleaseStatus } from '../checks/release-status.js';
import { friendlyPlayError } from '../playstore/errors.js';
import type { AppStorePlatform } from '../appstore/release-target.js';
import { catalog } from '#core/lang.js';

/**
 * 리뷰 답글이 수정에 대해 말해도 되는 수준. 도구가 스토어에서 직접 확인한 것으로만 정한다 — 호출자가 "배포됨"을
 * 넘기는 길은 없다. 수정이 그 버전에 들어갔다는 사실(커밋 ↔ 버전)은 확인할 수 없어 사용자 진술로 표시한다.
 *
 * - `none`: 수정 버전이 스토어에 없거나 확인하지 못했다 → 수정 · 일정을 말하지 않는다.
 * - `rolling_out`: Play 프로덕션에 단계적 배포 중 → "그 버전에 수정이 들어가 순차 배포 중"까지.
 * - `shipped`: 프로덕션에 배포 완료 → "그 버전에 수정이 들어갔다"와 업데이트 권유까지. 해결 단정은 안 된다.
 * - `reviewer_has_fix`: 리뷰어가 이미 수정 버전 이상을 쓰고 있다 → 업데이트로 해결된다고 쓰면 안 된다.
 */
export type FixClaim = 'none' | 'rolling_out' | 'shipped' | 'reviewer_has_fix';

export interface FixEvidence {
  claim: FixClaim;
  store: 'playstore' | 'appstore';
  /** 수정이 들어갔다고 사용자가 말한 버전 (Play 는 versionCode, App Store 는 버전명). */
  fixedIn: string;
  /** 스토어에서 확인한 내용, 또는 확인하지 못한 이유. */
  observed: string;
}

const T = catalog(
  {
    playLive: (code: number) => `Play 프로덕션 트랙에 versionCode ${code} 이상이 배포 완료됨`,
    playRolling: (code: number) => `Play 프로덕션 트랙에 versionCode ${code} 이상이 단계적 배포 중`,
    playAbsent: (code: number) => `Play 프로덕션 트랙에 versionCode ${code} 이상인 배포가 없음`,
    reviewerHasFix: (review: number, code: number) =>
      `리뷰를 쓴 빌드(versionCode ${review})가 이미 수정 버전(${code}) 이상임`,
    appStoreState: (version: string, state: string) => `App Store 버전 ${version} 상태: ${state}`,
    appStoreAbsent: (version: string) => `App Store에 버전 ${version}이 없음`,
    lookupFailed: (reason: string) => `스토어 확인 실패: ${reason}`,
  },
  {
    playLive: (code: number) => `A release with versionCode ${code} or higher is fully rolled out on the Play production track`,
    playRolling: (code: number) => `A release with versionCode ${code} or higher is in a staged rollout on the Play production track`,
    playAbsent: (code: number) => `No release with versionCode ${code} or higher is on the Play production track`,
    reviewerHasFix: (review: number, code: number) =>
      `The review was written on versionCode ${review}, which already includes the fix version (${code})`,
    appStoreState: (version: string, state: string) => `App Store version ${version} state: ${state}`,
    appStoreAbsent: (version: string) => `App Store has no version ${version}`,
    lookupFailed: (reason: string) => `Store lookup failed: ${reason}`,
  },
);

type Tracks = Awaited<ReturnType<typeof listTracks>>;

/** 프로덕션 트랙만 본다 — 내부 · 테스트 트랙 배포는 리뷰를 남긴 일반 사용자에게 닿지 않는다. */
export function judgePlayFix(tracks: Tracks, fixedVersionCode: number, reviewVersionCode?: number): Omit<FixEvidence, 'store' | 'fixedIn'> {
  if (reviewVersionCode !== undefined && reviewVersionCode >= fixedVersionCode) {
    return { claim: 'reviewer_has_fix', observed: T().reviewerHasFix(reviewVersionCode, fixedVersionCode) };
  }
  const production = tracks.find((t) => t.track === 'production');
  const reaches = (status: string) => (production?.releases ?? []).some((r) =>
    r.status === status && (r.versionCodes ?? []).some((code) => Number(code) >= fixedVersionCode));
  if (reaches('completed')) return { claim: 'shipped', observed: T().playLive(fixedVersionCode) };
  if (reaches('inProgress')) return { claim: 'rolling_out', observed: T().playRolling(fixedVersionCode) };
  return { claim: 'none', observed: T().playAbsent(fixedVersionCode) };
}

export async function checkPlayFix(packageName: string, fixedVersionCode: number, reviewVersionCode?: number): Promise<FixEvidence> {
  const base = { store: 'playstore' as const, fixedIn: String(fixedVersionCode) };
  // 리뷰어가 이미 수정 버전을 쓰는 경우는 스토어를 볼 필요가 없다.
  if (reviewVersionCode !== undefined && reviewVersionCode >= fixedVersionCode) {
    return { ...base, ...judgePlayFix([], fixedVersionCode, reviewVersionCode) };
  }
  try {
    const tracks = await listTracks(await requirePlayStoreAuth(packageName), packageName);
    return { ...base, ...judgePlayFix(tracks, fixedVersionCode, reviewVersionCode) };
  } catch (error) {
    // 확인하지 못하면 근거가 없는 것으로 본다 (fail closed).
    return { ...base, claim: 'none', observed: T().lookupFailed(friendlyPlayError(error, packageName).message) };
  }
}

/**
 * App Store 에서 그 버전이 배포된 상태로 보는 값. 판매 중(appStoreState READY_FOR_SALE · appVersionState
 * READY_FOR_DISTRIBUTION)이거나, 이미 배포됐다가 더 새 버전으로 바뀐 경우(REPLACED_WITH_NEW_VERSION —
 * 새 버전이 수정을 이어받았다고 본다). 리뷰에 버전 정보가 없어 리뷰어 비교는 없다.
 */
const APP_STORE_LIVE = new Set(['READY_FOR_SALE', 'READY_FOR_DISTRIBUTION', 'REPLACED_WITH_NEW_VERSION']);

export async function checkAppStoreFix(appId: string, version: string, platform?: AppStorePlatform): Promise<FixEvidence> {
  const base = { store: 'appstore' as const, fixedIn: version };
  try {
    const { appStore } = await getReleaseStatus({ appId, version, appStorePlatform: platform });
    if (!appStore || 'error' in appStore) {
      return { ...base, claim: 'none', observed: T().lookupFailed(appStore && 'error' in appStore ? String(appStore.error) : '-') };
    }
    if ('found' in appStore && appStore.found === false) return { ...base, claim: 'none', observed: T().appStoreAbsent(version) };
    const state = 'state' in appStore ? String(appStore.state ?? '-') : '-';
    return { ...base, claim: APP_STORE_LIVE.has(state) ? 'shipped' : 'none', observed: T().appStoreState(version, state) };
  } catch (error) {
    return { ...base, claim: 'none', observed: T().lookupFailed(error instanceof Error ? error.message : String(error)) };
  }
}
