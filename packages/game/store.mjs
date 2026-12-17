// Opt-in host adapter. No listener or credentials are created on import.
import {createHash} from 'node:crypto';
import {catalogLedger} from './sandbox.mjs';
import {transaction, boundReversal} from './dist/postgres.js';
import {economy} from './dist/economy.js';

const hash = id => createHash('sha256').update(id).digest('hex');
const reject = (status=422) => { throw new Response('Store validation failed',{status}); };

export function configureCatalog(game, pool, config, key, send=fetch) {
  const {schema,origin,products}=config;
  if (config.enabled !== true || config.reversalsReady !== true || game.store ||
      game.ONESUB_GATEWAY_TOKEN || game.ONESUB_TENANT_KEY || Object.keys(game.PRODUCTS).length ||
      !/^[a-z][a-z0-9_]{0,47}$/.test(game.APP_ID) || schema !== 'game_'+game.APP_ID ||
      typeof key !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(key) ||
      !Array.isArray(products) || typeof origin !== 'string' || !origin.startsWith('https://') ||
      origin !== new URL(origin).origin+'/api/'+game.APP_ID) throw Error('Invalid catalog binding');
  boundReversal(game.DB,pool); // Require the same pool as the authenticated game.
  const verify = async (platform, productId, kind, receipt, userId) => {
    if (!userId) reject(403);
    const sub = kind === 'subscription';
    const url = new URL(origin + (sub ? '/onesub/validate' : '/onesub/purchase/validate'));
    const request = {platform, productId, receipt, userId, appId:game.APP_ID, ...(!sub && {type:kind})};
    const res = await send(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json','X-OneSub-Api-Key':key},
      body:JSON.stringify(request)}).catch(()=>reject(503));
    if (res.status !== 200) reject([400,409,422].includes(res.status)?422:503);
    const data = await res.json().catch(()=>reject(503));
    const row = sub ? data?.subscription : data?.purchase;
    if (data?.valid !== true || row?.userId !== userId || row.platform !== platform ||
        row.productId !== productId || typeof row.purchasedAt !== 'string') reject();
    const bought = Date.parse(row.purchasedAt);
    if (!sub && (!['new','restored'].includes(data.action) || row.type !== kind || row.quantity !== 1)) reject();
    const raw = sub ? row.originalTransactionId : row.transactionId;
    if (typeof raw !== 'string' || !raw.trim() || raw.length>4096) reject();
    const proof = {platform,sku:productId,bought,customer:userId,test:false,revoked:false,
      id:hash(sub ? JSON.stringify([raw,bought]) : raw)};
    if (sub) {
      if (!['active','grace_period'].includes(row.status)) reject();
      proof.expires = Date.parse(row.status === 'grace_period' ?
        row.gracePeriodExpiresAt ?? row.expiresAt : row.expiresAt);
      if (!(proof.expires > Date.now())) reject();
    }
    return proof;
  };
  const store = catalogLedger(pool,products,verify,schema);
  async function reverse({platform,transactionId}) {
    if (!['google','apple'].includes(platform) || typeof transactionId !== 'string' || !transactionId.trim())
      throw Error('Invalid reversal');
    const id = JSON.stringify(['paid',platform,hash(transactionId)]);
    await transaction(pool,async DB=>{
      const sql=(q,...args)=>DB.prepare(q).bind(...args);
      if ((await sql('SELECT current_schema AS name').first())?.name !== schema) reject(503);
      await sql('SELECT pg_advisory_xact_lock(hashtext(?))',id).run();
      await sql('INSERT INTO paid_reversals(id) VALUES(?) ON CONFLICT DO NOTHING',id).run();
      const row=await sql('UPDATE paid_orders SET revoked=true WHERE id=? AND NOT revoked RETURNING uid,sku,granted',id).first();
      if (!row) return;
      const purchase=JSON.parse(row.granted);
      if (Object.keys(purchase).length) await economy({DB,PRODUCTS:{}},row.uid,{
        id:'revoke:'+id,product:row.sku,purchase,reverse:true});
    });
  }
  return {...game,ONESUB_TENANT_KEY:key,ONESUB_ORIGIN:origin,store,reverse};
}
