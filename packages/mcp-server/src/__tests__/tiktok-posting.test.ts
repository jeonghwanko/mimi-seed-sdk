import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __testing, checkPublishStatus, listPublishAudits, planVideoPost, preflightPlannedVideo, publishPlannedVideo,
} from '../tiktok-business/posting.js';

const fixture = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await vi.importActual<typeof import('node:os')>('node:os');
  const paths = await import('node:path');
  return { home: fs.mkdtempSync(paths.join(os.tmpdir(), 'mimi-tiktok-')), openId: 'example-account', accessToken: 'example' };
});
vi.mock('node:os', async (original) => {
  const actual = await original<typeof import('node:os') & { default: typeof import('node:os') }>();
  return { ...actual, default: { ...actual.default, homedir: () => fixture.home } };
});
vi.mock('../tiktok-business/auth.js', () => ({ ensureTikTokPublishConfig: async () => fixture }));
vi.mock('../tiktok-business/config.js', () => ({ requireTikTokBusinessConfig: () => fixture }));
vi.mock('../video/render.js', () => ({
  validateVideo: async () => ({
    streams: [{ codec_type: 'video', width: 720, height: 1280, r_frame_rate: '30/1' }],
    format: { duration: '12' },
  }),
}));

const fetchMock = vi.fn<typeof fetch>();
const stateDir = path.join(fixture.home, '.mimi-seed', 'tiktok-business');
const input = {
  sourceFilePath: path.join(fixture.home, 'example.mp4'),
  videoUrl: 'https://cdn.example.test/example.mp4?signature=example',
  caption: 'example post',
};
const response = (data: unknown, code = 0, status = 200) =>
  new Response(JSON.stringify({ code, data, request_id: 'example-request' }), { status });

beforeEach(() => {
  fixture.openId = 'example-account';
  vi.stubGlobal('fetch', fetchMock);
  writeFileSync(input.sourceFilePath, 'mock video');
  fetchMock.mockResolvedValueOnce(response({ max_video_post_duration_sec: 30 }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  rmSync(stateDir, { recursive: true, force: true });
});
afterAll(() => { rmSync(fixture.home, { recursive: true, force: true }); });

describe('TikTok 게시 계획과 감사 기록', () => {
  it('첫 게시 전에는 빈 목록을 반환하고 잘못된 감사 경로는 오류로 알린다', async () => {
    await planVideoPost(input);
    expect(listPublishAudits()).toEqual([]);
    writeFileSync(path.join(stateDir, 'audit'), 'not a directory');
    expect(() => listPublishAudits()).toThrow();
  });

  it('승인 및 계정 검사 후에만 전송하고 감사 기록에는 서명 쿼리를 남기지 않는다', async () => {
    const plan = await planVideoPost(input);
    expect(preflightPlannedVideo(plan.planId)).toEqual(plan);
    const started = vi.fn();
    await expect(publishPlannedVideo(plan.planId, false, { onPublishStart: started })).rejects.toThrow();
    fixture.openId = 'other-account';
    await expect(publishPlannedVideo(plan.planId, true, { onPublishStart: started })).rejects.toThrow();
    expect(started).not.toHaveBeenCalled();
    fixture.openId = plan.openId;
    fetchMock.mockResolvedValueOnce(response({ share_id: 'example-post' }));
    const result = await publishPlannedVideo(plan.planId, true, { onPublishStart: started });
    expect(started).toHaveBeenCalledOnce();
    expect(result.audit).toMatchObject({ state: 'pending', videoUrl: input.videoUrl.split('?')[0] });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual(plan.request);
    await expect(publishPlannedVideo(plan.planId, true)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['요청', { request: { business_id: 'example-account', video_url: 'https://example.test/other', post_info: {} } }],
    ['만료 시각', { expiresAt: 'not-a-date' }],
    ['계획 ID', { planId: '0'.repeat(32) }],
    ['영상 해시', { contentHash: '0'.repeat(64) }],
  ] as const)('저장된 계획의 %s 손상을 사전 검사와 게시에서 거절한다', async (_, change) => {
    const plan = await planVideoPost(input);
    writeFileSync(path.join(stateDir, 'plans', plan.planId + '.json'), JSON.stringify({ ...plan, ...change }));
    expect(() => preflightPlannedVideo(plan.planId)).toThrow();
    await expect(publishPlannedVideo(plan.planId, true)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('예약 후 감사 파일을 쓰기 전에도 교차 게시 사전 검사가 차단된다', async () => {
    const plan = await planVideoPost(input);
    __testing.acquirePublishLock(plan.openId, plan.contentHash);
    expect(() => preflightPlannedVideo(plan.planId)).toThrow(/예약/);
    await expect(publishPlannedVideo(plan.planId, true)).rejects.toThrow(/예약/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('전송 직전 콜백이 중단되면 전송하지 않고 예약을 해제한다', async () => {
    const { planId } = await planVideoPost(input);
    const onPublishStart = () => { throw new Error('cancelled'); };
    await expect(publishPlannedVideo(planId, true, { onPublishStart })).rejects.toThrow('cancelled');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(listPublishAudits()[0].state).toBe('failed');
    expect(preflightPlannedVideo(planId).planId).toBe(planId);
  });

  it.each([
    ['서버 오류', () => response({}, 50001, 503)],
    ['시간 초과', () => response({}, 40800, 408)],
    ['잘린 응답', () => new Response('{')],
    ['응답 코드 누락', () => new Response('{}')],
    ['게시 ID 누락', () => response(undefined)],
    ['응답 유실', () => { throw new Error('connection lost'); }],
  ] as const)('%s인 경우 결과 불명으로 잠그고 같은 영상을 다시 전송하지 않는다', async (_, reply) => {
    const { planId } = await planVideoPost(input);
    fetchMock.mockImplementationOnce(async () => reply());
    await expect(publishPlannedVideo(planId, true)).rejects.toThrow(/자동 재시도/);
    expect(listPublishAudits()[0].state).toBe('unknown');
    expect(() => preflightPlannedVideo(planId)).toThrow();
    await expect(publishPlannedVideo(planId, true)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('명시적 거절은 자동 재시도 없이 잠금을 해제해 다음 승인으로 게시할 수 있다', async () => {
    const { planId } = await planVideoPost(input);
    fetchMock.mockResolvedValueOnce(response({}, 42900, 429));
    await expect(publishPlannedVideo(planId, true)).rejects.toMatchObject({ outcomeUnknown: false });
    expect(listPublishAudits()[0]).toMatchObject({ state: 'failed', requestId: 'example-request' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockResolvedValueOnce(response({ publish_id: 'next-post' }));
    await expect(publishPlannedVideo(planId, true)).resolves.toMatchObject({ publishId: 'next-post' });
  });

  it('다른 계정에서 같은 게시 ID를 조회해도 원래 계정의 잠금은 유지한다', async () => {
    const plan = await planVideoPost(input);
    fetchMock.mockResolvedValueOnce(response({ share_id: 'example-post' }));
    const { publishId } = await publishPlannedVideo(plan.planId, true);
    fixture.openId = 'other-account';
    fetchMock.mockResolvedValueOnce(response({ status: 'FAILED' }));
    expect((await checkPublishStatus(publishId)).audit).toBeNull();
    fixture.openId = plan.openId;
    expect(listPublishAudits()[0].state).toBe('pending');
    expect(() => preflightPlannedVideo(plan.planId)).toThrow();
  });

  it('상태 문자열의 일부만으로 완료나 실패를 판단하지 않고 완료한 게시를 다시 열지 않는다', async () => {
    const { planId } = await planVideoPost(input);
    fetchMock.mockResolvedValueOnce(response({ share_id: 'example-post' }));
    const { publishId } = await publishPlannedVideo(planId, true);
    for (const [status, state] of [
      ['INCOMPLETE', 'pending'], ['NOT_FAILED', 'pending'], ['PUBLISH_COMPLETE', 'published'], ['FAILED', 'published'],
    ]) {
      fetchMock.mockResolvedValueOnce(response({ status }));
      expect((await checkPublishStatus(publishId)).audit?.state).toBe(state);
    }
    expect(() => preflightPlannedVideo(planId)).toThrow();
  });

  it('조회에서 실패가 확정된 경우에만 예약을 해제한다', async () => {
    const { planId } = await planVideoPost(input);
    fetchMock.mockResolvedValueOnce(response({ publish_id: 'first' }));
    await publishPlannedVideo(planId, true);
    fetchMock.mockResolvedValueOnce(response({ publish_status: 'FAILED' }));
    expect((await checkPublishStatus('first')).audit?.state).toBe('failed');
    fetchMock.mockResolvedValueOnce(response({ share_id: 'next' }));
    await expect(publishPlannedVideo(planId, true)).resolves.toMatchObject({ publishId: 'next' });
  });
});
