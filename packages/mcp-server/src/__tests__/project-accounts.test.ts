import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PUBLISHER_SCOPE, YOUTUBE_SCOPES, registryPath } from '#core/project-accounts.js';
import { requireAuth, requirePlayStoreAuth, requireServiceAccountJson } from '../helpers.js';

const mocks = vi.hoisted(() => ({ fresh: vi.fn(), sa: vi.fn(), client: vi.fn() }));
vi.mock('../auth/google-auth.js', () => ({ ensureFreshAccessToken: mocks.fresh, getAuthenticatedClient: mocks.client }));
vi.mock('../auth/playstore-auth.js', () => ({ getServiceAccountClient: mocks.sa, getServiceAccountJson: mocks.sa }));

let home: string;
const channelId = 'UC' + 'a'.repeat(22);
const email = 'creator@example.com';
const pkg = 'com.example.app';
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-project-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(process, 'cwd').mockReturnValue(home);
  fs.mkdirSync(path.join(home, '.mimi-seed'));
  fs.writeFileSync(registryPath(home), JSON.stringify({
    playstore: { release: { profile: 'local-play', email } },
    youtube: { studio: { profile: 'channel-a', email, channelId } },
  }));
  fs.writeFileSync(path.join(home, '.mimi-seed.json'), JSON.stringify({
    googleProfiles: { playstore: { profile: 'release', packageName: pkg }, youtube: { profile: 'studio', channelId } },
  }));
  mocks.sa.mockReturnValue({ legacy: true });
  mocks.client.mockImplementation((profile: string) => ({ profile }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

it('프로젝트 Play 프로필은 기본 서비스 계정보다 우선하고 패키지와 로그인을 검증한다', async () => {
  const tokens = { scope: PUBLISHER_SCOPE, accountEmail: email };
  mocks.fresh.mockResolvedValue({ status: 'fresh', tokens });
  expect(await requirePlayStoreAuth(pkg)).toEqual({ profile: 'local-play' });
  expect(mocks.fresh).toHaveBeenCalledWith(undefined, 'local-play');
  await expect(requirePlayStoreAuth('com.example.other')).rejects.toThrow();
  expect(() => requireServiceAccountJson(pkg)).toThrow();
  tokens.accountEmail = 'different@example.com';
  await expect(requirePlayStoreAuth(pkg)).rejects.toThrow();
  expect(mocks.sa).not.toHaveBeenCalled();
});

it('이메일이 같아도 다른 채널, 다른 프로필, 권한 부족은 모두 거절한다', async () => {
  const tokens = { scope: YOUTUBE_SCOPES[0], accountEmail: email, youtubeChannel: { id: channelId } };
  mocks.fresh.mockResolvedValue({ status: 'fresh', tokens });
  expect(await requireAuth(YOUTUBE_SCOPES[0])).toEqual({ profile: 'channel-a' });
  await expect(requireAuth(YOUTUBE_SCOPES[0], 'channel-b')).rejects.toThrow();
  await expect(requireAuth(YOUTUBE_SCOPES[2])).rejects.toThrow();
  tokens.youtubeChannel.id = 'UC' + 'b'.repeat(22);
  await expect(requireAuth(YOUTUBE_SCOPES[0])).rejects.toThrow();
  expect(mocks.fresh.mock.calls.every(call => call[1] === 'channel-a')).toBe(true);
});

it('로컬 연결이 없거나 깨졌을 때 기존 SA로 넘어가지 않는다', async () => {
  fs.unlinkSync(registryPath(home));
  await expect(requirePlayStoreAuth(pkg)).rejects.toThrow();
  fs.writeFileSync(path.join(home, '.mimi-seed.json'), '{');
  await expect(requirePlayStoreAuth(pkg)).rejects.toThrow();
  expect(mocks.sa).not.toHaveBeenCalled();
  expect(mocks.fresh).not.toHaveBeenCalled();
});
