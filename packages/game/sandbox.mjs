import { randomUUID } from 'node:crypto';
import { transaction } from './dist/postgres.js';
import { economy, validate } from './dist/economy.js';
import { verifySupabase } from './dist/worker.js';
import { gameApi, routes } from './api.mjs';

const day = 86400000;
const monday = ms => (Math.floor((ms / day + 3) / 7) * 7 - 3) * day;
function reject(status = 422) { throw new Response('Rejected', {status}); }
function plus(total, grant, count = 1) {
  if (!count) return;
  for (const [k, n] of Object.entries(grant)) total[k] = (total[k] ?? 0) + n * count;
}

// Only mounted by a separate QA process. The verifier receives opaque store evidence.
export function sandboxLedger(pool, products, verify, clock = Date.now) {
  return orderLedger(pool, products, verify, clock, null);
}

// Only a trusted Node host can select an exact private schema. QA never switches
// scope based on a header, an environment flag or an incoming store payload.
export function catalogLedger(pool, products, verify, schema) {
  if (!/^game_(?!qa_)[a-z0-9_]{1,54}$/.test(schema)) throw Error('Invalid store schema');
  return orderLedger(pool, products, verify, Date.now, schema);
}

function orderLedger(pool, products, verify, clock, schema) {
  const sandbox = schema === null;
  const catalog = new Map(structuredClone(products).map(p => [p.id, p]));
  if (!catalog.size || catalog.size !== products.length || typeof verify !== 'function') throw Error('Invalid QA catalog');
  for (const p of catalog.values()) {
    if (!['consumable','non_consumable','subscription'].includes(p.kind) ||
        !['none','week','account','active'].includes(p.limit) ||
        !Number.isSafeInteger(p.level) || p.level < 1) throw Error('Invalid QA policy');
    if (typeof p.id !== 'string' || !/^[a-zA-Z0-9._-]{1,160}$/.test(p.id) ||
        (p.limit === 'week' && (!Number.isSafeInteger(p.count) || p.count < 1)) ||
        (p.kind === 'subscription' && p.limit !== 'none') ||
        (p.kind === 'non_consumable' && p.limit !== 'account')) throw Error('Invalid QA policy');
    if (p.kind !== 'subscription') {
      validate(p.grant);
      if (p.limit !== 'active' && !Object.keys(p.grant).length) throw Error('Empty grant');
    }
    if (p.limit === 'active') {
      validate(p.daily);
      validate(p.bonus);
      if (p.kind !== 'consumable' || !Object.keys(p.daily).length || !Number.isSafeInteger(p.days) || p.days < 1 || !Array.isArray(p.bonusDays) ||
          new Set(p.bonusDays).size !== p.bonusDays.length ||
          p.bonusDays.some(d => !Number.isSafeInteger(d) || d < 1 || d > p.days)) throw Error('Invalid pass');
    }
  }
  async function assertScope(DB) {
    const scope = await DB.prepare('SELECT current_schema AS name, cardinality(current_schemas(false)) AS count').first();
    if (sandbox ? scope.count !== 1 || !/^game_qa_[a-z0-9_]+$/.test(scope.name) : scope.name !== schema) reject(503);
  }
  async function run(uid, operation, body) {
    if (!['session','economy','verify','reconcile'].includes(operation)) reject(404);
    const product = catalog.get(body?.productId);
    let proof;
    if (operation === 'verify' || operation === 'reconcile') {
      if (!product || !['google','apple'].includes(body.platform) || typeof body.receipt !== 'string' ||
          !body.receipt || /\s/.test(body.receipt) || body.receipt.length > 20000 || Object.keys(body).length !== 3) reject(400);
      // Reject missing sessions before performing network I/O. Recheck ownership
      // under the player lock after verification, without holding it over the network.
      let owner;
      if (operation === 'verify') {
        await transaction(pool, async DB => {
          await assertScope(DB);
          owner = (await DB.prepare('SELECT customer FROM players WHERE uid=?').bind(uid).first())?.customer;
          if (!owner) reject(401);
        });
      }
      proof = await verify(body.platform, product.id, product.kind, body.receipt, owner);
      if (typeof proof?.customer !== 'string' || !proof.customer || proof.test !== sandbox || proof.platform !== body.platform || proof.sku !== product.id ||
          typeof proof.id !== 'string' || !/^[A-Za-z0-9._-]{1,180}$/.test(proof.id) ||
          typeof proof.revoked !== 'boolean' || !Number.isSafeInteger(proof.bought) ||
          proof.bought < 1 || proof.bought > clock() + 60000 ||
          (product.kind === 'subscription' && (!Number.isSafeInteger(proof.expires) ||
            proof.expires <= proof.bought))) reject();
    }
    let result;
    await transaction(pool, async DB => {
      const sql = (query, ...args) => DB.prepare(sandbox ? query :
        query.replaceAll('sandbox_orders','paid_orders').replaceAll('sandbox_levels','paid_levels')).bind(...args);
      await assertScope(DB);
      // Trusted jobs may replay signed revocations or query Play after a notification.
      // Never derive a player from the notification envelope or expose this via HTTP.
      if (operation === 'reconcile') {
        if (uid != null || typeof proof.customer !== 'string') reject(403);
        uid = (await sql('SELECT uid FROM players WHERE customer=?',proof.customer).first())?.uid;
        if (!uid) reject(404);
      }
      if (operation === 'session') {
        await sql('INSERT INTO players(uid,customer) VALUES(?,?) ON CONFLICT DO NOTHING', uid, randomUUID()).run();
      }
      const player = await sql('SELECT customer FROM players WHERE uid=? FOR UPDATE',uid).first();
      if (!player) reject(401);
      const { customer } = player;
      const now = clock();
      if (operation === 'session') { result = {sandbox,customer}; return; }
      const level = (await sql('SELECT level FROM sandbox_levels WHERE uid=?',uid).first())?.level ?? 1;
      const env = { DB, PRODUCTS:{} };
      // Completed repeatable consumables do not affect future eligibility or accrual.
      const orders = async () => (await sql(
        "SELECT * FROM sandbox_orders WHERE uid=? AND NOT revoked AND " +
        "(days=0 OR policy::jsonb->>'limit' <> 'none') ORDER BY id",uid
      ).run()).rows;
      const eligible = (p, rows, time) => {
        const prior = rows.filter(r => !r.revoked && r.sku === p.id);
        if (level < p.level) return false;
        if (p.kind === 'subscription') return !prior.some(r => Number(r.expires) > time);
        if (p.limit === 'account') return !prior.length;
        if (p.limit === 'week') return prior.filter(r => monday(Number(r.bought)) === monday(time)).length < p.count;
        if (p.limit === 'active') return !prior.some(r =>
          Number(r.bought) < time + p.days * day && Number(r.bought) + JSON.parse(r.policy).days * day > time);
        return true;
      };
      if (proof) {
        if (proof.customer !== customer) reject(403);
        const id = JSON.stringify([sandbox ? 'qa' : 'paid',proof.platform,proof.id]);
        if (!sandbox) {
          await sql('SELECT pg_advisory_xact_lock(hashtext(?))',id).run();
          if (await sql('SELECT id FROM paid_reversals WHERE id=?',id).first()) reject(409);
        }
        if (operation === 'reconcile' && !proof.revoked && product.kind !== 'subscription') reject();
        const expires = product.kind === 'subscription' ? proof.expires : 0;
        const fresh = await sql('INSERT INTO sandbox_orders(id,uid,sku,bought,expires,revoked,policy) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id',
          id,uid,product.id,proof.bought,expires,proof.revoked,JSON.stringify(product)).first();
        const row = await sql('SELECT * FROM sandbox_orders WHERE id=? FOR UPDATE',id).first();
        if (row.uid !== uid || row.sku !== product.id || Number(row.bought) !== proof.bought) reject(409);
        if (fresh && !proof.revoked && product.kind !== 'subscription' &&
            !eligible(product,(await orders()).filter(r => r.id !== id),proof.bought)) reject(409);
        if (proof.revoked && !row.revoked) {
          const purchase = JSON.parse(row.granted);
          if (Object.keys(purchase).length) await economy(env,uid,{
            id:'revoke:'+id,product:row.sku,purchase,reverse:true
          });
          await sql('UPDATE sandbox_orders SET revoked=true WHERE id=?',id).run();
        }
        if (!row.revoked && !proof.revoked && expires > Number(row.expires))
          await sql('UPDATE sandbox_orders SET expires=? WHERE id=?',expires,id).run();
        result = {sandbox,customer,productId:product.id,recorded:true,revoked:proof.revoked || row.revoked};
      }
      const rows = await orders();
      let adFreeUntil = 0;
      for (const row of rows) {
        const p = JSON.parse(row.policy);
        if (p.kind === 'subscription') {
          adFreeUntil = Math.max(adFreeUntil,Number(row.expires));
          continue;
        }
        const days = p.limit === 'active' ? Math.min(p.days,1 + Math.max(0,Math.floor((now-Number(row.bought))/day))) : 1;
        if (days <= row.days || Number(row.bought) > now) continue;
        const delta = row.days ? {} : {...p.grant};
        if (p.limit === 'active') {
          plus(delta,p.daily,days-row.days);
          plus(delta,p.bonus,p.bonusDays.filter(d => d > row.days && d <= days).length);
        }
        validate(delta);
        await economy(env,uid,{id:row.id+':'+days,product:row.sku,purchase:delta});
        const granted = JSON.parse(row.granted);
        plus(granted,delta);
        await sql('UPDATE sandbox_orders SET days=?,granted=? WHERE id=?',days,JSON.stringify(granted),row.id).run();
      }
      if (!proof) {
        const wallet = await economy(env,uid);
        const available = [...catalog.values()].filter(p=>eligible(p,rows,now)).map(p=>p.id);
        result = {sandbox,customer,adFreeUntil,adFree:adFreeUntil>now,assets:wallet.assets,available};
        if (!sandbox) {
          result = {...wallet,...result,purchases:[...catalog.values()].map(p=>({
            ...p, productId:p.id, enabled:true, eligible:available.includes(p.id),
            rewards:p.kind === 'subscription' ? {ad_free:1} : p.grant,
            limit:p.kind === 'subscription' ? 'active' : p.limit
          }))};
        }
      }
    });
    return result;
  }
  return run;
}

// Keep the normal /purchase gate closed, including in the isolated test process.
export function sandboxServer({ id, issuer, pool, products, verify }) {
  if (!/^[a-z][a-z0-9_]{0,35}_(ios|qa)$/.test(id) || !issuer) throw Error('Invalid QA tenant');
  const run = sandboxLedger(pool,products,verify);
  const paths = new Map([['POST /v1/session','session'],['GET /v1/economy','economy'],
    ['POST /v1/apple/test','verify'],['POST /v1/google/test','verify']]);
  const table = new Map(routes);
  for (const path of ['apple/test','google/test']) table.set(path,['POST']);
  const ready = async () => {
    const {rows:[scope]} = await pool.query(
      'SELECT current_schema AS name, cardinality(current_schemas(false)) AS count');
    if (scope.count !== 1 || !/^game_qa_[a-z0-9_]+$/.test(scope.name)) reject(503);
    await pool.query('SELECT 1 FROM sandbox_orders, sandbox_levels, players, economy_events LIMIT 0');
  };
  return gameApi(new Map([[id,{ APP_ID:id }]]),ready,{
    async fetch(req) {
      try {
        const path = new URL(req.url).pathname;
        const op = paths.get(req.method+' '+path);
        if (!op) reject(404);
        const uid = await verifySupabase(req.headers.get('authorization').slice(7),issuer).catch(()=>reject(401));
        let body;
        if (op === 'verify') {
          const chunks = [];
          let size = 0;
          for await (const chunk of req.body) {
            size += chunk.length;
            if (size > 24576) reject(413);
            chunks.push(chunk);
          }
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { reject(400); }
          if (!body || typeof body.platform !== 'string' || path !== '/v1/'+body.platform+'/test') reject(400);
        }
        return Response.json(await run(uid,op,body));
      } catch (e) {
        return new Response('Rejected',{status:e instanceof Response ? e.status : 503});
      }
    }
  },table);
}
