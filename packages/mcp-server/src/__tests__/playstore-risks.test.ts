import { beforeEach, expect, it, vi } from 'vitest';
import type { OAuth2Client } from 'google-auth-library';

const mocks = vi.hoisted(() => ({
  withEdit: vi.fn(),
  publisher: vi.fn(),
  requirePlayStoreAuth: vi.fn(),
}));

vi.mock('../playstore/tools.js', async (original) => ({
  ...(await original<typeof import('../playstore/tools.js')>()),
  withEdit: mocks.withEdit,
  publisher: mocks.publisher,
}));

vi.mock('../helpers.js', async (original) => ({
  ...(await original<typeof import('../helpers.js')>()),
  requirePlayStoreAuth: mocks.requirePlayStoreAuth,
  requireAuth: () => { throw new Error('OAuth unavailable'); },
}));

import { checkPlayStoreRisks, checkPlayStoreRisksInEdit } from '../checks/risks.js';
import { withClient } from './helpers.js';

beforeEach(() => vi.resetAllMocks());

it('Play 제출 점검은 해당 앱의 서비스 계정을 사용할 수 있다', async () => {
  const serviceAccount = {};
  mocks.requirePlayStoreAuth.mockResolvedValue(serviceAccount);
  mocks.withEdit.mockResolvedValue([]);

  await withClient(async (client) => {
    const result = await client.callTool({
      name: 'playstore_check_submission_risks',
      arguments: { packageName: 'com.example.app' },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      target: { store: 'playstore', packageName: 'com.example.app' },
      targetVerified: false, checkStatus: 'complete', canSubmit: false, blockingCodes: [],
    });
  }, { env: { MIMI_SEED_TOOLSETS: 'playstore' } });

  expect(mocks.requirePlayStoreAuth).toHaveBeenCalledWith('com.example.app');
  expect(mocks.withEdit).toHaveBeenCalledWith(serviceAccount, 'com.example.app', expect.any(Function));
});

it('Play 출시 점검은 다른 트랙의 같은 코드와 같은 트랙의 다른 코드를 허용하지 않는다', async () => {
  const tracks = vi.fn().mockResolvedValue({
    data: { tracks: [
      { track: 'production', releases: [{ versionCodes: ['40'] }] },
      { track: 'beta', releases: [{ versionCodes: ['42'] }] },
    ] },
  });
  mocks.publisher.mockReturnValue({ edits: {
    listings: { get: vi.fn().mockResolvedValue({ data: { title: 'Sample App', shortDescription: 'Short description', fullDescription: 'A'.repeat(60) } }) },
    images: { list: vi.fn().mockResolvedValue({ data: { images: [{}, {}] } }) },
    details: { get: vi.fn().mockRejectedValue(new Error('contact lookup failed')) },
    tracks: { list: tracks },
  } });
  mocks.requirePlayStoreAuth.mockResolvedValue({});
  mocks.withEdit.mockImplementation(async (_auth, _pkg, run: (editId: string) => Promise<unknown>) => run('edit-1'));
  await withClient(async (client) => {
    const args = { packageName: 'com.example.app', track: 'production', versionCode: '42' };
    const partialArgs = await client.callTool({
      name: 'playstore_check_submission_risks',
      arguments: { packageName: args.packageName, versionCode: args.versionCode },
    });
    expect(partialArgs.isError).toBe(true);
    expect(tracks).not.toHaveBeenCalled();
    const result = await client.callTool({ name: 'playstore_check_submission_risks', arguments: args });
    const text = JSON.stringify(result.content);
    expect(text).toContain('production/42');
    expect(text).toContain('TARGET_BUILD_NOT_FOUND');
    expect(text).toContain('점검 미완료');
    expect(text).toContain('contact lookup failed');
    expect(text).not.toContain('NO_CONTACT_EMAIL');
    expect(text).not.toContain('경고 항목 검토 후 제출 가능');
    expect(result.structuredContent).toMatchObject({
      target: { store: 'playstore', ...args },
      targetVerified: false, checkStatus: 'incomplete', canSubmit: false,
      blockingCodes: expect.arrayContaining(['TARGET_BUILD_NOT_FOUND', 'API_ERROR_DETAILS']),
    });

    const matching = await client.callTool({
      name: 'playstore_check_submission_risks', arguments: { ...args, track: 'beta' },
    });
    expect(JSON.stringify(matching.content)).not.toContain('TARGET_BUILD_NOT_FOUND');
    expect(matching.structuredContent).toMatchObject({
      targetVerified: true, checkStatus: 'incomplete', canSubmit: false, blockingCodes: ['API_ERROR_DETAILS'],
    });

    tracks.mockRejectedValueOnce(new Error('track lookup failed'));
    const incomplete = await client.callTool({ name: 'playstore_check_submission_risks', arguments: args });
    expect(JSON.stringify(incomplete.content)).toContain('API_ERROR_TRACKS');
    expect(JSON.stringify(incomplete.content)).not.toContain('TARGET_BUILD_NOT_FOUND');

    tracks.mockClear();
    mocks.withEdit.mockClear();
    const plan = await client.callTool({
      name: 'playstore_plan_release',
      arguments: { packageName: args.packageName, track: 'beta' },
    });
    expect(plan.isError).toBeFalsy();
    expect(JSON.stringify(plan.content)).toContain('beta 트랙에 versionCode 42 도착 확인');
    expect(plan.structuredContent).toEqual(matching.structuredContent);
    expect(mocks.withEdit).toHaveBeenCalledTimes(1);
    expect(tracks).toHaveBeenCalledTimes(1);
  }, { env: { MIMI_SEED_TOOLSETS: 'playstore' } });
});

const auth = {} as OAuth2Client;
const target = { track: 'production', versionCode: '42' };

it('Play 병렬 조회가 서로 다른 순서로 실패해도 위험과 제출 차단 코드는 검사 순서를 따른다', async () => {
  mocks.withEdit.mockImplementation(async (_auth, _pkg, run: (id: string) => Promise<unknown>) => run('edit-1'));
  mocks.publisher.mockReturnValue({ edits: {
    listings: { get: vi.fn().mockRejectedValue(new Error('listing unavailable')) },
    images: { list: vi.fn().mockRejectedValue(new Error('images unavailable')) },
    details: { get: vi.fn().mockRejectedValue(new Error('details unavailable')) },
    tracks: { list: vi.fn().mockRejectedValue(new Error('tracks unavailable')) },
  } });

  const result = await checkPlayStoreRisks(auth, 'com.example.app', 'ko-KR', target);
  const codes = ['API_ERROR_LISTING', 'API_ERROR_SCREENSHOTS', 'API_ERROR_ICON', 'API_ERROR_DETAILS', 'API_ERROR_TRACKS'];
  expect(result.risks.map(({ code }) => code)).toEqual(codes);
  expect(result).toMatchObject({ targetVerified: false, checkStatus: 'incomplete', canSubmit: false, blockingCodes: codes });
});

it.each([[404, 'NO_LISTING'], [403, 'API_ERROR_LISTING']] as const)(
  'Play 리스팅 %i와 빈 트랙 스냅샷을 별도로 판정하고 트랙을 다시 조회하지 않는다',
  async (status, listingCode) => {
    const tracks = vi.fn();
    mocks.publisher.mockReturnValue({ edits: {
      listings: { get: vi.fn().mockRejectedValue(Object.assign(new Error('listing'), { status })) },
      images: { list: vi.fn().mockResolvedValue({ data: { images: [{}, {}] } }) },
      details: { get: vi.fn().mockResolvedValue({ data: { contactEmail: 'support@example.com' } }) },
      tracks: { list: tracks },
    } });

    const risks = await checkPlayStoreRisksInEdit(auth, 'com.example.app', 'edit-1', 'ko-KR', target, []);
    expect(risks.map(({ code }) => code)).toEqual([listingCode, 'TARGET_BUILD_NOT_FOUND']);
    expect(tracks).not.toHaveBeenCalled();
  },
);
