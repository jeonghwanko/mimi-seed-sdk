import { readFileSync } from 'node:fs';
import pg from 'pg';
import { boundReversal } from './dist/postgres.js';
import { sku } from './dist/economy.js';

// Call in the trusted OneSub host when registering the matching tenant.
// Deliberately no HTTP endpoint that accepts raw reversal commands.
export function bindTenant(app, game, pool) {
  if (app.id !== game.APP_ID || !game.ONESUB_TENANT_KEY || app.apiKey !== game.ONESUB_TENANT_KEY ||
      app.onPurchaseReversal) throw Error('OneSub tenant mismatch');
  const legacy = boundReversal(game.DB, pool);
  return {...app, onPurchaseReversal: game.store ? game.reverse : legacy};
}
export function configureSales(game, config, key) {
  const base=new URL(config.origin);
  if (config.enabled !== true || typeof key !== 'string' || game.ONESUB_GATEWAY_TOKEN ||
      !/^[a-z][a-z0-9_]{0,47}$/.test(game.APP_ID) || base.protocol!=='https:' || config.origin!==base.origin+'/api/'+game.APP_ID ||
      !/^[A-Za-z0-9_-]{32,128}$/.test(key) || config.reversalsReady!==true ||
      !config.products || typeof config.products!=='object' || Array.isArray(config.products) ||
      !Object.keys(config.products).length) throw Error('Invalid OneSub configuration');
  const candidate={...game,PRODUCTS:config.products,ONESUB_ORIGIN:config.origin,ONESUB_TENANT_KEY:key};
  for (const product of Object.keys(config.products)) {
    if (!product.trim() || product.trim() !== product || product.length > 512) throw Error('Invalid product ID');
    sku(candidate,product);
  }
  return candidate;
}
// Run as a separate, short-lived process. No OneSub DB secrets in the player service.
export async function checkBilling(cfg,password) {
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(cfg.id) || !/^[a-z]{20}$/.test(cfg.project) ||
      !/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(cfg.host)) throw Error('Invalid tenant configuration');
  const role='onesub_app_'+cfg.id;
  const db=new pg.Client({host:cfg.host,user:role+'.'+cfg.project,database:'postgres',password,port:5432,
    ssl:{ca:readFileSync('supabase.crt','utf8'),rejectUnauthorized:true},connectionTimeoutMillis:5000,statement_timeout:5000});
  try {
    await db.connect();
    await db.query('BEGIN READ ONLY');
    const {rows:[row]}=await db.query("SELECT current_user AS login, count(*)::int AS tables FROM pg_class WHERE relnamespace='onesub_mt'::regnamespace AND relname IN ('onesub_subscriptions','onesub_purchases','onesub_google_jobs') AND relrowsecurity AND has_table_privilege(oid,'SELECT')");
    if(row.login!==role || row.tables!==3) throw Error('Billing scope mismatch');
    await db.query('SELECT app_id,transaction_id FROM onesub_mt.onesub_purchases WHERE app_id=$1 LIMIT 0',[cfg.id]);
    await db.query('ROLLBACK');
    return {database:true};
  } finally { await db.end(); }
}
