import { privileged, rewardsRoute, type RewardsConfig } from './rewards.js';
import { economy, sku, type Assets, type Offer } from './economy.js';
import { createRemoteJWKSet, jwtVerify } from 'jose';

interface Statement {
  bind(...values: (string | number)[]): Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}
export interface Env extends RewardsConfig {
  DB: {
    prepare(sql: string): Statement;
    inbox?(uid: string, now: number): Promise<unknown[]>;
    grant?(env: Env, uid: string, id: string, product: string, rewards: Assets): Promise<void>;
  };
  FIREBASE_PROJECT?: string;
  SUPABASE_URL?: string;
  /** Opt-in: anonymous Supabase sessions may open a session, read the economy and purchase. Nothing else. */
  GUESTS?: boolean;
  ONESUB_GATEWAY_TOKEN?: string;
  ONESUB_TENANT_KEY?: string;
  APP_ID: string;
  ONESUB_ORIGIN: string;
  PRODUCTS: Record<string, number | Assets>;
  OFFERS?: Offer[];
  store?: (uid: string, action: 'verify'|'economy', body?: Record<string,unknown>) => Promise<unknown>;
}

const keys = createRemoteJWKSet(new URL(
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
));

export async function verify(token: string, project: string, resolver = keys) {
  if (!project) throw Error('Missing Firebase project');
  const { payload } = await jwtVerify(token, resolver, {
    algorithms: ['RS256'], issuer: 'https://securetoken.google.com/' + project,
    audience: project, requiredClaims: ['exp', 'iat', 'auth_time', 'sub'],
  });
  const now = Date.now() / 1000;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128 ||
      typeof payload.auth_time !== 'number' || payload.auth_time > now ||
      typeof payload.iat !== 'number' || payload.iat > now) throw Error('Invalid claims');
  return payload.sub;
}

const issuers = new Map<string, typeof keys>();
/** A verified Supabase session. `guest` is an anonymous sign-in: its user ID stays when an identity is linked later. */
export interface Session { uid: string; guest: boolean }
export async function supabaseSession(token: string, origin: string, resolver?: typeof keys): Promise<Session> {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin) throw Error('Invalid Supabase origin');
  const issuer = origin + '/auth/v1';
  if (!resolver) {
    resolver = issuers.get(issuer);
    if (!resolver) {
      resolver = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), { timeoutDuration: 3500 });
      issuers.set(issuer, resolver);
    }
  }
  const { payload } = await jwtVerify(token, resolver, {
    issuer, algorithms: ['ES256'], audience: 'authenticated', requiredClaims: ['exp','iat','sub','session_id'],
  });
  if (payload.role !== 'authenticated' || typeof payload.is_anonymous !== 'boolean' ||
      typeof payload.iat !== 'number' || payload.iat > Date.now() / 1000 ||
      typeof payload.sub !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(payload.sub) ||
      typeof payload.session_id !== 'string' || !payload.session_id) throw Error('Invalid session');
  return { uid: 'supabase:' + url.host + ':' + payload.sub, guest: payload.is_anonymous };
}
/** Linked accounts only. */
export async function verifySupabase(token: string, origin: string, resolver?: typeof keys) {
  const session = await supabaseSession(token, origin, resolver);
  if (session.guest) throw Error('Invalid session');
  return session.uid;
}
// A guest buys and reads what was bought. Saves, mail and every other route need a linked account.
const guestPaths = new Set(['POST /v1/session', 'GET /v1/economy', 'POST /v1/purchase']);

function fail(status: number, message: string): never { throw new Response(message, { status }); }
function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512;
}
async function read(req: Request) {
  const reader = req.body?.getReader() ?? fail(400, 'Missing body');
  const decoder = new TextDecoder();
  let raw = '', size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 262144) fail(413, 'Body too large');
    raw += decoder.decode(value, { stream: true });
  }
  try {
    const body: unknown = JSON.parse(raw + decoder.decode());
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch { /* malformed JSON */ }
  return fail(400, 'Invalid JSON object');
}

async function purchase(req: Request, env: Env, uid: string, send: typeof fetch) {
  const { platform, productId, receipt } = await read(req);
  if ((platform !== 'apple' && platform !== 'google') || !validId(productId) ||
      typeof receipt !== 'string' || !receipt || receipt.length > 10000)
    fail(400, 'Invalid purchase');
  const rewards = sku(env, productId);
  const player = await env.DB.prepare('SELECT customer FROM players WHERE uid=?')
    .bind(uid).first<{ customer: string }>() ?? fail(404, 'Start session');
  const key = env.ONESUB_TENANT_KEY;
  if (!env.APP_ID || Boolean(env.ONESUB_GATEWAY_TOKEN) === Boolean(key) || !env.ONESUB_ORIGIN ||
      (key && !/^[A-Za-z0-9_-]{32,128}$/.test(key)))
    fail(503, 'Purchase service not configured');
  let url: URL;
  try { url = new URL(env.ONESUB_ORIGIN); }
  catch { fail(503, 'Invalid purchase gateway'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    fail(503, 'Invalid purchase gateway');
  if (key && url.pathname.split('/').filter(Boolean).at(-1) !== env.APP_ID)
    fail(503, 'Tenant path mismatch');
  url.pathname = url.pathname.replace(/\/+$/, '') + '/onesub/purchase/validate';
  const body = { platform, receipt, userId: player.customer, productId, type: 'consumable', appId: env.APP_ID };
  const response = await send(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', ...(env.ONESUB_TENANT_KEY
      ? { 'X-OneSub-Api-Key': env.ONESUB_TENANT_KEY } : { Authorization: 'Bearer ' + env.ONESUB_GATEWAY_TOKEN }) },
    body: JSON.stringify(body),
  }).catch(() => fail(503, 'OneSub unavailable'));
  if (!response.ok) fail([400,409,422].includes(response.status) ? 422 : 503, 'Validation failed');
  const result = await response.json().catch(() => null) as {
    valid?: boolean; action?: string; purchase?: Record<string, unknown>
  } | null;
  const order = result?.purchase;
  if (result?.valid !== true || (result.action !== 'new' && result.action !== 'restored') ||
      !order || order.userId !== player.customer ||
      order.platform !== platform || order.productId !== productId || order.type !== body.type ||
      order.quantity !== 1 || !validId(order.transactionId)) fail(422, 'Invalid purchase result');
  // Both new and restored receipts can recover an interrupted first write.
  const id = JSON.stringify(['purchase', platform, order.transactionId]);
  if (env.DB.grant) await env.DB.grant(env, uid, id, productId, rewards);
  else await economy(env, uid, { id, product: productId, purchase: rewards });
  return Response.json({ recorded: true });
}

function wallet(a: Assets) {
  return Response.json({ diamonds: a.freeDiamonds + a.paidDiamonds, energy: a.energy });
}

export function makeWorker(
  authenticate: (token: string, project: string) => Promise<string | Session> = verify, send = fetch,
) {
  async function route(req: Request, env: Env) {
    const path = req.method + ' ' + new URL(req.url).pathname;
    if (path.startsWith('POST /v1/admin/') || path === 'POST /v1/ads/verified')
      return privileged(env, path, req.headers.get('authorization'), () => read(req));
    const token = req.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (!token) fail(401, 'Unauthorized');
    if (env.SUPABASE_URL !== undefined && env.FIREBASE_PROJECT !== undefined) fail(503, 'Ambiguous issuer');
    const who = await (env.SUPABASE_URL !== undefined
      ? supabaseSession(token, env.SUPABASE_URL)
      : authenticate(token, env.FIREBASE_PROJECT ?? '')).catch(() => fail(401, 'Unauthorized'));
    const uid = typeof who === 'string' ? who : who.uid;
    if (typeof who !== 'string' && who.guest) {
      if (env.GUESTS !== true) fail(401, 'Unauthorized');
      if (!guestPaths.has(path)) fail(403, 'Linked account required');
    }
    if (path === 'POST /v1/purchase') {
      if (env.store) {
        if (!env.ONESUB_TENANT_KEY) fail(503, 'sales_disabled');
        return Response.json(await env.store(uid, 'verify', await read(req)));
      }
      return purchase(req, env, uid, send);
    }
    const db = env.DB;
    if (path === 'POST /v1/session') {
      await db.prepare('INSERT INTO players(uid,customer) VALUES(?,?) ON CONFLICT(uid) DO NOTHING')
        .bind(uid, crypto.randomUUID()).run();
      return Response.json(await db.prepare('SELECT customer FROM players WHERE uid=?').bind(uid).first());
    }
    if (path === 'GET /v1/save') {
      const row = await db.prepare('SELECT revision,snapshot FROM players WHERE uid=?')
        .bind(uid).first<{ revision: number; snapshot: string }>() ?? fail(404, 'Start session');
      return Response.json({ revision: row.revision, state: JSON.parse(row.snapshot) });
    }
    if (path === 'POST /v1/save') {
      const { revision, state } = await read(req);
      if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || state === undefined)
        fail(400, 'Invalid save');
      const result = await db.prepare(`UPDATE players SET snapshot=?,revision=revision+1
        WHERE uid=? AND revision=? RETURNING revision`).bind(JSON.stringify(state), uid, revision).first();
      return Response.json(result ?? fail(409, 'Reload save'));
    }
    if (path === 'GET /v1/economy') return Response.json(env.store && env.ONESUB_TENANT_KEY
      ? await env.store(uid, 'economy') : await economy(env, uid));
    const exchange = path === 'POST /v1/exchange';
    if (path === 'POST /v1/energy' || exchange) {
      const body = await read(req);
      const { requestId } = body;
      const product = exchange ? body.productId : 'energy_100';
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId) || !validId(product))
        fail(400, 'Invalid exchange');
      const id = JSON.stringify(['energy', uid, requestId]);
      if (body.price !== undefined && typeof body.price !== 'number') fail(400, 'Invalid price');
      const result = await economy(env, uid, { id, product, price: body.price });
      if (exchange) return Response.json(result);
      return wallet(result.assets);
    }
    if (path === 'GET /v1/wallet') return wallet((await economy(env, uid)).assets);
    return rewardsRoute(env, uid, path, () => read(req));
  }
  return { async fetch(req: Request, env: Env) {
    try {
      const response = await route(req, env);
      response.headers.set('Cache-Control', 'no-store');
      return response;
    } catch (error) {
      if (error instanceof Response) return error;
      throw error;
    }
  }};
}
export default makeWorker();
