import { fetchWithTimeout } from '../lib/http.js';
export async function gameAdmin(action: 'player' | 'mail' | 'grant', input: object) {
  const origin = process.env.MIMI_GAME_ORIGIN;
  const token = process.env.MIMI_GAME_ADMIN_TOKEN;
  if (!origin || !token) throw new Error('Set MIMI_GAME_ORIGIN and MIMI_GAME_ADMIN_TOKEN');
  const url = new URL(origin);
  if (origin !== url.origin + (url.pathname === '/' && !origin.endsWith('/') ? '' : url.pathname) ||
      url.username || url.password || url.search || url.hash ||
      !/^(?:\/api\/[a-z][a-z0-9_]{0,47})?\/?$/.test(url.pathname))
    throw new Error('Invalid game origin');
  url.pathname = url.pathname.replace(/\/$/, '') + '/v1/admin/' + action;
  if (url.protocol !== 'https:') throw new Error('Game API requires HTTPS');
  const response = await fetchWithTimeout(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error('Game API HTTP ' + response.status);
  return response.json();
}
