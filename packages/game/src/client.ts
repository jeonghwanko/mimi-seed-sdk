import type { Economy } from './economy.js';
export type { Economy, Assets, Offer } from './economy.js';
export interface Snapshot { revision: number; state: unknown }
export interface Wallet { diamonds: number; energy: number }

export class GameError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function createGame(origin: string, getToken: () => Promise<string>, send = fetch) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw Error('HTTPS required');
  const base = url.pathname.replace(/\/+$/, '');
  if (base && !/^\/api\/[a-z][a-z0-9_]{0,47}$/.test(base)) throw Error('Expected /api/{game_id} or a bare Worker origin');
  const prefix = base + '/v1';
  async function request<T>(path: string, body?: object): Promise<T> {
    const response = await send(new URL(prefix + '/' + path, url), {
      method: body ? 'POST' : 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new GameError(response.status, await response.text());
    return response.json() as Promise<T>;
  }
  return {
    mail: () => request<{ id: string; title: string; expires: number; rewards: Economy["assets"] }[]>("mail"),
    claimMail: (id: string) => request<{ recorded: boolean }>("mail/claim", { id }),
    attendance: () => request<{ day: number; claimed: boolean; streak: number; rewards: Economy["assets"] | null }>("daily"),
    claimDaily: () => request<{ recorded: boolean }>("daily", {}),
    redeemCoupon: (code: string) => request<{ recorded: boolean }>("coupon", { code }),
    session: () => request<{ customer: string }>('session', {}),
    validatePurchase: (platform: 'apple' | 'google', productId: string, receipt: string) =>
      request<{ recorded: boolean }>('purchase', { platform, productId, receipt }),
    load: () => request<Snapshot>('save'),
    save: (snapshot: Snapshot) => request<{ revision: number }>('save', snapshot),
    economy: () => request<Economy>('economy'),
    exchange: (productId: string, requestId: string, price?: number) =>
      request<Economy>('exchange', { productId, requestId, price }),
    wallet: () => request<Wallet>('wallet'),
    buyEnergy: (requestId: string, price = 10) => request<Wallet>('energy', { requestId, price }),
  };
}
