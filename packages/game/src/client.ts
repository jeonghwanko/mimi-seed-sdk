import type { Economy } from './economy.js';
export type { Economy, Assets, Offer } from './economy.js';
export interface Snapshot { revision: number; state: unknown }
export interface Wallet { diamonds: number; energy: number }

export class GameError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function createGame(origin: string, getToken: () => Promise<string>, send = fetch) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost')) throw Error('HTTPS required');
  const base = url.pathname.replace(/\/+$/, '');
  if (base && !/^\/api\/[a-z][a-z0-9_]{0,47}$/.test(base)) throw Error('Expected /api/{game_id} or a bare Worker origin');
  if (url.username || url.password || url.search || url.hash ||
      (origin !== url.origin + base && origin !== url.origin + base + '/')) throw Error('Invalid game origin');
  const prefix = base + '/v1';
  async function request<T>(path: string, body?: object): Promise<T> {
    const response = await send(new URL(prefix + '/' + path, url), {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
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

/** One account per handle. The host Supabase SDK owns login and token rotation. */
export async function connectGame(origin: string, auth: {
  onAuthStateChange?(callback: (event: string, session: {user:{id:string}} | null) => void):
    { data: { subscription: { unsubscribe(): void } } };
  getSession(): Promise<{ data: { session: null | {
    access_token: string; user: { id: string; is_anonymous?: boolean }
  } }, error: unknown }>
}, send = fetch) {
  let closed = false;
  let uid: string | undefined;
  const pending = new Set<AbortController>();
  let subscription: { unsubscribe(): void } | undefined;
  function close() {
    if (closed) return;
    closed = true;
    for (const controller of pending) controller.abort();
    subscription?.unsubscribe();
  }
  function invalid(): never {
    close();
    throw new GameError(401, 'Session changed, reconnect');
  }
  async function token() {
    if (closed) invalid();
    const { data, error } = await auth.getSession().catch(invalid);
    const session = data?.session;
    if (closed || error || !session?.user?.id || session.user.is_anonymous ||
        !session.access_token || /\s/.test(session.access_token)) invalid();
    uid ??= session.user.id;
    if (uid !== session.user.id) invalid();
    return session.access_token;
  }
  const game = createGame(origin, token, async (url, init) => {
    if (closed) invalid();
    const controller = new AbortController();
    pending.add(controller);
    try {
      const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
      const response = await send(url, { ...init, signal });
      if (response.status === 401 || closed) invalid();
      const body = await response.text();
      await token();
      return new Response(body, { status: response.status });
    } finally { pending.delete(controller); }
  });
  subscription = auth.onAuthStateChange?.((event, session) => {
    if (event === 'SIGNED_OUT' || (uid && session?.user.id !== uid)) close();
  }).data.subscription;
  if (closed) {
    subscription?.unsubscribe();
    invalid();
  }
  try {
    const { customer } = await game.session();
    if (closed) invalid();
    if (typeof customer !== 'string' || !customer) throw new GameError(502, 'Invalid session');
    return { game, customer, storageKey: new URL(origin).href.replace(/\/$/, '') + '/' + customer, close };
  } catch (err) {
    close();
    throw err;
  }
}
