import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listTracks: vi.fn(),
  requirePlayStoreAuth: vi.fn(async () => ({})),
  getReleaseStatus: vi.fn(),
}));

vi.mock('../playstore/tools.js', () => ({ listTracks: mocks.listTracks }));
vi.mock('../helpers.js', () => ({ requirePlayStoreAuth: mocks.requirePlayStoreAuth }));
vi.mock('../checks/release-status.js', () => ({ getReleaseStatus: mocks.getReleaseStatus }));

import { checkAppStoreFix, checkPlayFix, judgePlayFix } from '../ai/review-evidence.js';

const track = (name: string, releases: Array<{ status: string; versionCodes: string[] }>) =>
  ({ track: name, releases: releases.map((r) => ({ name: undefined, releaseNotes: undefined, ...r })) });

beforeEach(() => vi.clearAllMocks());

// 답글이 "수정됨"이라고 말해도 되는지는 이 판정이 정한다. 근거가 모자라면 언제나 'none' 쪽으로 기운다.
describe('judgePlayFix', () => {
  it('프로덕션에 수정 버전 이상이 배포 완료면 shipped', () => {
    expect(judgePlayFix([track('production', [{ status: 'completed', versionCodes: ['374'] }])], 373).claim).toBe('shipped');
  });

  it('단계적 배포 중이면 rolling_out', () => {
    expect(judgePlayFix([track('production', [
      { status: 'completed', versionCodes: ['372'] },
      { status: 'inProgress', versionCodes: ['373'] },
    ])], 373).claim).toBe('rolling_out');
  });

  it('내부 · 테스트 트랙에만 있거나 중단(halted)됐으면 none', () => {
    expect(judgePlayFix([
      track('internal', [{ status: 'completed', versionCodes: ['373'] }]),
      track('production', [{ status: 'halted', versionCodes: ['373'] }, { status: 'completed', versionCodes: ['372'] }]),
    ], 373).claim).toBe('none');
  });

  it('리뷰어가 이미 수정 버전 이상을 쓰고 있으면 reviewer_has_fix', () => {
    expect(judgePlayFix([track('production', [{ status: 'completed', versionCodes: ['380'] }])], 373, 375).claim).toBe('reviewer_has_fix');
  });

  it('리뷰어 빌드가 수정 전이면 스토어 상태대로 판정한다', () => {
    expect(judgePlayFix([track('production', [{ status: 'completed', versionCodes: ['373'] }])], 373, 372).claim).toBe('shipped');
  });
});

describe('checkPlayFix', () => {
  it('스토어 조회가 실패하면 근거 없음(none)으로 닫는다', async () => {
    mocks.listTracks.mockRejectedValue(new Error('403'));
    const r = await checkPlayFix('com.example.app', 373);
    expect(r).toMatchObject({ claim: 'none', store: 'playstore', fixedIn: '373' });
    expect(r.observed).toContain('403');
  });

  it('리뷰어가 이미 수정 버전을 쓰면 스토어를 조회하지 않는다', async () => {
    const r = await checkPlayFix('com.example.app', 373, 373);
    expect(r.claim).toBe('reviewer_has_fix');
    expect(mocks.listTracks).not.toHaveBeenCalled();
  });
});

describe('checkAppStoreFix', () => {
  it('판매 중(READY_FOR_SALE)일 때만 shipped', async () => {
    mocks.getReleaseStatus.mockResolvedValue({ appStore: { state: 'READY_FOR_SALE' } });
    expect((await checkAppStoreFix('123', '1.4.9')).claim).toBe('shipped');
    mocks.getReleaseStatus.mockResolvedValue({ appStore: { state: 'PENDING_DEVELOPER_RELEASE' } });
    expect((await checkAppStoreFix('123', '1.4.9')).claim).toBe('none');
  });

  it('버전이 없거나 조회가 모호 · 실패하면 none', async () => {
    mocks.getReleaseStatus.mockResolvedValue({ appStore: { found: false } });
    expect((await checkAppStoreFix('123', '9.9.9')).claim).toBe('none');
    mocks.getReleaseStatus.mockResolvedValue({ appStore: { error: 'ambiguous' } });
    expect((await checkAppStoreFix('123', '1.4.9')).claim).toBe('none');
    mocks.getReleaseStatus.mockRejectedValue(new Error('401'));
    expect((await checkAppStoreFix('123', '1.4.9')).claim).toBe('none');
  });
});
