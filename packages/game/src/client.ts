export interface Snapshot { revision: number; state: unknown }
export interface Wallet { diamonds: number; energy: number }

export class GameError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function createGame(origin: string, getToken: () => Promise<string>, send = fetch) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw Error('HTTPS required');
  async function request<T>(path: string, body?: object): Promise<T> {
    const response = await send(new URL('/v1/' + path, url), {
      method: body ? 'POST' : 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new GameError(response.status, await response.text());
    return response.json() as Promise<T>;
  }
  return {
    session: () => request<{ customer: string }>('session', {}),
    validatePurchase: (platform: 'apple' | 'google', productId: string, receipt: string) =>
      request<{ recorded: boolean }>('purchase', { platform, productId, receipt }),
    load: () => request<Snapshot>('save'),
    save: (snapshot: Snapshot) => request<{ revision: number }>('save', snapshot),
    wallet: () => request<Wallet>('wallet'),
    buyEnergy: (requestId: string) => request<Wallet>('energy', { requestId }),
  };
}
