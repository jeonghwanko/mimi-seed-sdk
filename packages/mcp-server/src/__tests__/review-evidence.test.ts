import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listTracks: vi.fn(),
  requirePlayStoreAuth: vi.fn(async () => ({})),
  getReleaseStatus: vi.fn(),
}));

// 서버 전체를 띄우는 테스트도 있어 나머지 export 는 원본을 쓴다.
vi.mock('../playstore/tools.js', async (orig) => ({ ...(await orig<object>()), listTracks: mocks.listTracks }));
vi.mock('../helpers.js', async (orig) => ({ ...(await orig<object>()), requirePlayStoreAuth: mocks.requirePlayStoreAuth }));
vi.mock('../checks/release-status.js', async (orig) => ({ ...(await orig<object>()), getReleaseStatus: mocks.getReleaseStatus }));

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
  it.each(['READY_FOR_SALE', 'READY_FOR_DISTRIBUTION', 'REPLACED_WITH_NEW_VERSION'])('%s 면 shipped, 플랫폼을 넘긴다', async (state) => {
    mocks.getReleaseStatus.mockResolvedValue({ appStore: { state } });
    expect((await checkAppStoreFix('123', '1.4.9', 'IOS')).claim).toBe('shipped');
    expect(mocks.getReleaseStatus).toHaveBeenCalledWith({ appId: '123', version: '1.4.9', appStorePlatform: 'IOS' });
  });

  it('판매 중이 아니면 none', async () => {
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

// 서버 전체를 띄워 첫 호출이 느리다 — 전체 스위트를 병렬로 돌릴 때 기본 5초에 걸리지 않게 한다.
describe('generate_review_reply 인자 짝', { timeout: 30_000 }, () => {
  // 짝이 안 맞는 인자를 조용히 무시하면, 호출자는 근거를 확인했다고 믿고 근거 없는 답글을 받는다.
  it.each([
    [{ packageName: 'com.example.app' }],
    [{ fixedInVersionCode: 373 }],
    [{ reviewVersionCode: 372 }],
    [{ appId: '123' }],
    [{ fixedInVersion: '1.4.9' }],
    [{ appId: '123', appStorePlatform: 'IOS' }],
    [{ packageName: 'com.example.app', fixedInVersionCode: 373, appId: '123', fixedInVersion: '1.4.9' }],
  ])('%j 는 생성 전에 오류', async (args) => {
    const { withClient } = await import('./helpers.js');
    await withClient(async (client) => {
      const result = await client.callTool({ name: 'generate_review_reply', arguments: { reviewText: 'crash', ...args } });
      expect(result.isError).toBe(true);
    });
    expect(mocks.listTracks).not.toHaveBeenCalled();
    expect(mocks.getReleaseStatus).not.toHaveBeenCalled();
  });

  it('versionCode 를 release_status 처럼 숫자 문자열로 줘도 받는다', async () => {
    const { withClient } = await import('./helpers.js');
    mocks.listTracks.mockResolvedValue([]);
    await withClient(async (client) => {
      // ANTHROPIC_API_KEY 가 없어 생성 단계에서 멈추지만, 그 전에 스토어 확인까지는 간다.
      await client.callTool({ name: 'generate_review_reply', arguments: { reviewText: 'crash', packageName: 'com.example.app', fixedInVersionCode: '373' } });
    });
    expect(mocks.listTracks).toHaveBeenCalled();
  });
});
