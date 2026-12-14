import { afterEach, expect, it, vi } from 'vitest';
import { gameAdmin } from '../game/tools.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('게임 관리자 요청은 고정된 HTTPS 서버로만 전송한다', async () => {
  const send = vi.fn().mockResolvedValue(Response.json({ recorded: true }));
  vi.stubGlobal('fetch', send);
  const token = crypto.randomUUID();
  vi.stubEnv('MIMI_GAME_ADMIN_TOKEN', token);
  vi.stubEnv('MIMI_GAME_ORIGIN', 'http://game.invalid');
  await expect(gameAdmin('player', { uid: 'test' })).rejects.toThrow('HTTPS');
  expect(send).not.toHaveBeenCalled();
  vi.stubEnv('MIMI_GAME_ORIGIN', 'https://game.invalid');
  await expect(gameAdmin('mail', { uid: 'test' })).resolves.toEqual({ recorded: true });
  expect(String(send.mock.calls[0][0])).toBe('https://game.invalid/v1/admin/mail');
  expect(send.mock.calls[0][1]).toMatchObject({
    method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + token },
  });
});

it('preserves the game prefix and rejects a duplicated version', async () => {
  const send = vi.fn().mockResolvedValue(Response.json({ recorded: true }));
  vi.stubGlobal('fetch', send);
  const token = crypto.randomUUID();
  vi.stubEnv('MIMI_GAME_ADMIN_TOKEN', token);
  vi.stubEnv('MIMI_GAME_ORIGIN', 'https://game.invalid/api/my_game/');
  await gameAdmin('player', { uid: 'test' });
  expect(String(send.mock.calls[0][0])).toBe('https://game.invalid/api/my_game/v1/admin/player');
  vi.stubEnv('MIMI_GAME_ORIGIN', 'https://game.invalid/api/my_game/v1');
  await expect(gameAdmin('player', {})).rejects.toThrow('Invalid game origin');
  vi.stubEnv('MIMI_GAME_ORIGIN', 'https://game.invalid/api/my_game/../..');
  await expect(gameAdmin('player', {})).rejects.toThrow('Invalid game origin');
  expect(send).toHaveBeenCalledTimes(1);
});
