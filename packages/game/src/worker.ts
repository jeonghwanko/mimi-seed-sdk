import { createRemoteJWKSet, jwtVerify } from 'jose';

interface Statement {
  bind(...values: (string | number)[]): Statement;
  first<T>(): Promise<T | null>;
  run(): Promise<unknown>;
}
interface Env {
  DB: { prepare(sql: string): Statement };
  FIREBASE_PROJECT: string;
  ONESUB_GATEWAY_TOKEN: string;
  APP_ID: string;
  ONESUB_ORIGIN: string;
  PRODUCTS: Record<string, number>;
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
  const amount = env.PRODUCTS[productId];
  if (!Number.isSafeInteger(amount) || amount <= 0) fail(422, 'Unknown product');
  const player = await env.DB.prepare('SELECT customer FROM players WHERE uid=?')
    .bind(uid).first<{ customer: string }>() ?? fail(404, 'Start session');
  if (!env.APP_ID || !env.ONESUB_GATEWAY_TOKEN || !env.ONESUB_ORIGIN)
    fail(503, 'Purchase service not configured');
  const url = new URL('/onesub/purchase/validate', env.ONESUB_ORIGIN);
  if (url.protocol !== 'https:') fail(503, 'HTTPS required');
  const body = { platform, receipt, userId: player.customer, productId, type: 'consumable', appId: env.APP_ID };
  const response = await send(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.ONESUB_GATEWAY_TOKEN },
    body: JSON.stringify(body),
  }).catch(() => fail(503, 'OneSub unavailable'));
  if (!response.ok) fail([400,409,422].includes(response.status) ? 422 : 503, 'Validation failed');
  const result = await response.json().catch(() => null) as {
    valid?: boolean; purchase?: Record<string, unknown>
  } | null;
  const order = result?.purchase;
  if (result?.valid !== true || !order || order.userId !== player.customer ||
      order.platform !== platform || order.productId !== productId || order.type !== body.type ||
      order.quantity !== 1 || !validId(order.transactionId)) fail(422, 'Invalid purchase result');
  // Both new and restored receipts can recover an interrupted first write.
  const id = JSON.stringify(['purchase', platform, order.transactionId]);
  await env.DB.prepare(`INSERT INTO ledger(id,uid,product,diamonds,energy)
    VALUES(?,?,?,?,0) ON CONFLICT(id) DO NOTHING`).bind(id, uid, productId, amount).run();
  const row = await env.DB.prepare('SELECT uid,product FROM ledger WHERE id=?')
    .bind(id).first<{ uid: string; product: string }>();
  if (row?.uid !== uid || row.product !== productId) fail(409, 'Transaction conflict');
  return Response.json({ recorded: true });
}

export function makeWorker(authenticate = verify, send = fetch) {
  async function route(req: Request, env: Env) {
    const path = req.method + ' ' + new URL(req.url).pathname;
    const token = req.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (!token) fail(401, 'Unauthorized');
    const uid = await authenticate(token, env.FIREBASE_PROJECT).catch(() => fail(401, 'Unauthorized'));
    if (path === 'POST /v1/purchase') return purchase(req, env, uid, send);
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
    if (path === 'POST /v1/energy') {
      const { requestId } = await read(req);
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId))
        fail(400, 'Invalid request ID');
      const id = JSON.stringify(['energy', uid, requestId]);
      // Balance check and debit share a single SQLite write statement.
      await db.prepare(`INSERT INTO ledger(id,uid,product,diamonds,energy)
        SELECT ?,?,'energy_100',-10,100 WHERE
        (SELECT SUM(diamonds) FROM ledger WHERE uid=?) >= 10
        ON CONFLICT(id) DO NOTHING`).bind(id, uid, uid).run();
      if (!await db.prepare('SELECT id FROM ledger WHERE id=?').bind(id).first())
        fail(409, 'Insufficient diamonds');
    } else if (path !== 'GET /v1/wallet') fail(404, 'Not found');
    return Response.json(await db.prepare(`SELECT COALESCE(SUM(diamonds),0) AS diamonds,
      COALESCE(SUM(energy),0) AS energy FROM ledger WHERE uid=?`).bind(uid).first());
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
