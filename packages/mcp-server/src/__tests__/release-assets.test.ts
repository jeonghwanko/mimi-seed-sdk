import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runReleaseAssets } from '../release-assets.js';

const api = vi.hoisted(() => ({
  insert: vi.fn(), commit: vi.fn(), delete: vi.fn(),
  tracks: { list: vi.fn(), get: vi.fn(), update: vi.fn() },
  images: { list: vi.fn(), upload: vi.fn() },
  risks: vi.fn(), select: vi.fn(), build: vi.fn(), patch: vi.fn(), upload: vi.fn(),
}));
vi.mock('../auth/playstore-auth.js', () => ({ getServiceAccountClient: () => ({}) }));
vi.mock('../lib/googleapis-lite.js', () => ({ google: { androidpublisher: () => ({ edits: api }) } }));
vi.mock('../checks/playstore-risks.js', async importOriginal => ({
  ...await importOriginal<typeof import('../checks/playstore-risks.js')>(), checkPlayStoreRisksInEdit: api.risks,
}));
vi.mock('../appstore/release-target.js', async importOriginal => ({
  ...await importOriginal<typeof import('../appstore/release-target.js')>(),
  selectEditableAppStoreVersion: api.select, resolveAppStoreVersionBuild: api.build,
}));
vi.mock('../checks/appstore-risks.js', () => ({ checkAppStoreVersionRisks: api.risks }));
vi.mock('../appstore/versions.js', () => ({
  getVersionLocalizations: async () => [{ id: 'example-locale', locale: 'ko' }], updateVersionLocalization: api.patch,
}));
vi.mock('../appstore/screenshots.js', () => ({ listScreenshotSets: async () => [], uploadScreenshot: api.upload }));

const android = ['android', '1.2.0', '123'];
const ios = ['ios', '1.2.0', '124'];
const cwd = process.cwd();
let root: string;
let output: string[];
function writeManifest(file = 'example.png') {
  const stores = {
    android: { packageName: 'com.example.game', locale: 'ko-KR', versionCode: 123, images: [{ type: 'phoneScreenshots', file }] },
    ios: { appId: '123456789', locale: 'ko', versionCode: 124, images: [{ type: 'APP_IPHONE_69', file }] },
  };
  fs.writeFileSync('docs/releases.json', JSON.stringify({ versions: {
    '1.2.0': { android: 'Android update', ios: 'iOS update', stores },
  } }));
}

async function preview(args: string[]) {
  if (args === ios) {
    const png = fs.readFileSync('example.png');
    png.writeUInt32BE(2868, 16);
    png.writeUInt32BE(1320, 20);
    fs.writeFileSync('example.png', png);
  }
  await runReleaseAssets(args);
  const digest = output.join('\n').match(/--apply-assets ([a-f0-9]{64}) --yes/)?.[1];
  expect(digest).toBeTruthy();
  return [...args, '--apply-assets', digest!, '--yes'];
}

beforeEach(() => {
  vi.resetAllMocks();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'example-release-'));
  process.chdir(root);
  fs.mkdirSync('docs');
  writeManifest();
  const png = Buffer.alloc(24);
  png.set([0x89, 0x50, 0x4e, 0x47]);
  png.writeUInt32BE(1080, 16);
  png.writeUInt32BE(1920, 20);
  fs.writeFileSync('example.png', png);
  output = [];
  vi.spyOn(console, 'log').mockImplementation(line => { output.push(String(line)); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  api.risks.mockResolvedValue([]);
  api.insert.mockResolvedValue({ data: { id: 'example-edit' } });
  const track = { track: 'internal', releases: [{ versionCodes: ['123'], releaseNotes: [{ language: 'en-US', text: 'Original' }] }] };
  api.tracks.list.mockResolvedValue({ data: { tracks: [track] } });
  api.tracks.get.mockResolvedValue({ data: track });
  api.tracks.update.mockResolvedValue({ data: track });
  api.images.list.mockResolvedValue({ data: { images: [] } });
  api.images.upload.mockImplementation(async ({ media }) => {
    for await (const chunk of media.body) expect(chunk.length).toBeGreaterThan(0);
    return { data: { image: { id: 'example' } } };
  });
  api.select.mockResolvedValue({ status: 'selected', version: { id: 'example-version', platform: 'IOS', versionString: '1.2.0' } });
  api.build.mockResolvedValue({ status: 'ready', id: 'example-build', buildNumber: '124' });
  api.upload.mockResolvedValue({ id: 'example-upload' });
});

afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('로컬 스토어 자료 승인', () => {
  it('Play 미리보기는 쓰지 않고 승인 후 동일 edit에서 다른 언어를 보존한다', async () => {
    const args = await preview(android);
    expect(api.delete).toHaveBeenCalledOnce();
    expect(api.commit).not.toHaveBeenCalled();
    expect(api.tracks.update).not.toHaveBeenCalled();
    expect(api.images.upload).not.toHaveBeenCalled();
    await runReleaseAssets(args);
    expect(api.commit).toHaveBeenCalledOnce();
    expect(api.tracks.update).toHaveBeenCalledWith(expect.objectContaining({
      track: 'internal', editId: 'example-edit', requestBody: { track: 'internal', releases: [
        { versionCodes: ['123'], releaseNotes: [{ language: 'en-US', text: 'Original' }, { language: 'ko-KR', text: 'Android update' }] },
      ] },
    }));
    expect(api.images.upload).toHaveBeenCalledWith(expect.objectContaining({ editId: 'example-edit', imageType: 'phoneScreenshots' }), expect.anything());
  });

  it('iOS에서 선택한 앱 버전과 연결된 빌드와 로캘만 변경한다', async () => {
    const args = await preview(ios);
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.upload).not.toHaveBeenCalled();
    await runReleaseAssets(args);
    expect(api.select).toHaveBeenCalledWith('123456789', { versionString: '1.2.0', platform: 'IOS' });
    expect(api.patch).toHaveBeenCalledWith('example-locale', { whatsNew: 'iOS update' });
    expect(api.upload).toHaveBeenCalledWith('example-locale', 'APP_IPHONE_69', expect.any(String));
    expect(fs.existsSync(api.upload.mock.calls[0][2])).toBe(false);
  });

  it('검토 후 파일 변경, 점검 미완료, 빌드 변경, 승인 누락은 쓰기 전에 거부한다', async () => {
    const args = await preview(ios);
    await expect(runReleaseAssets(args.slice(0, -1))).rejects.toThrow();
    api.build.mockResolvedValueOnce({ status: 'ready', buildNumber: '125' });
    await expect(runReleaseAssets(args)).rejects.toThrow();
    api.risks.mockResolvedValueOnce([{ level: 'warning', code: 'API_ERROR_TEST' }]);
    await expect(runReleaseAssets(args)).rejects.toThrow(/API_ERROR_TEST/);
    fs.appendFileSync('example.png', 'changed');
    await expect(runReleaseAssets(args)).rejects.toThrow();
    expect(api.upload).not.toHaveBeenCalled();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('버전 불일치 또는 잘못된 이미지 경로는 API를 호출하지 않는다', async () => {
    await expect(runReleaseAssets(['android', '1.2.0', '124'])).rejects.toThrow(/versionCode/);
    writeManifest('../other.png');
    await expect(runReleaseAssets(android)).rejects.toThrow();
    expect(api.insert).not.toHaveBeenCalled();
  });

  it('Play 이미지 실패는 릴리스 노트도 커밋하지 않는다', async () => {
    const args = await preview(android);
    api.images.upload.mockImplementationOnce(async ({ media }) => {
      for await (const chunk of media.body) expect(chunk.length).toBeGreaterThan(0);
      throw new Error('upload failed');
    });
    await expect(runReleaseAssets(args)).rejects.toThrow('upload failed');
    expect(api.commit).not.toHaveBeenCalled();
    expect(api.delete).toHaveBeenCalledTimes(2);
  });
});
