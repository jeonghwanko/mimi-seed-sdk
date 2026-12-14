import type { Env } from './worker.js';
import { economy, validate, type Assets } from './economy.js';

export interface RewardsConfig {
  ADMIN_TOKEN?: string;
  AD_TOKEN?: string;
  DAILY?: Assets[];
  COUPONS?: Record<string, { rewards: Assets; expires: number }>;
  ADS?: Record<string, Assets>;
}
type Body = Record<string, unknown>;
const now = () => Math.floor(Date.now() / 1000);
function fail(status = 400): never { throw new Response('Reward request rejected', { status }); }
function id(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(value)) fail();
  return value;
}
function bundle(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) fail();
  const assets = value as Assets;
  try { validate(assets); } catch { fail(); }
  return Object.fromEntries(Object.entries(assets).sort(([a],[b]) => a.localeCompare(b)));
}
async function grant(env: Env, uid: string, key: string[], rewards: unknown, product: string) {
  const purchase = bundle(rewards);
  await economy(env, uid, { id: JSON.stringify(key), product, purchase });
  return Response.json({ recorded: true });
}
async function inbox(env: Env, uid: string) {
  if (env.DB.inbox) return env.DB.inbox(uid, now());
  const row = await env.DB.prepare(`SELECT json_group_array(json_object(
    'id',id,'title',title,'rewards',json(rewards),'expires',expires)) AS data
    FROM (SELECT * FROM reward_mail m WHERE uid=? AND expires>?
    AND NOT EXISTS (SELECT 1 FROM economy_events e WHERE e.id=json_array('mail',m.id))
    ORDER BY expires,id LIMIT 100)`).bind(uid,now()).first<{data:string}>();
  return JSON.parse(row?.data ?? '[]');
}
async function attendance(env: Env, uid: string) {
  const day = Math.floor(now()/86400);
  const previous = await env.DB.prepare(`SELECT product FROM economy_events
    WHERE uid=? AND product LIKE 'daily:%' AND id LIKE '["daily",%' ORDER BY version DESC LIMIT 1`)
    .bind(uid).first<{product:string}>();
  const [,last,count] = previous?.product.split(':').map(Number) ?? [];
  const claimed = day === last;
  const streak = claimed ? count : last === day-1 ? count+1 : 1;
  return { day, claimed, streak, rewards: env.DAILY?.[(streak-1) % env.DAILY.length] ?? null };
}

export async function privileged(env: Env, path: string, auth: string | null, read: () => Promise<Body>) {
  const ad = path === 'POST /v1/ads/verified';
  const secret = ad ? env.AD_TOKEN : env.ADMIN_TOKEN;
  if (typeof secret !== 'string' || !secret || /\s/.test(secret) || secret === (ad ? env.ADMIN_TOKEN : env.AD_TOKEN) || auth !== 'Bearer '+secret) fail(403);
  const body = await read();
  if (ad) {
    const { placement, customer, transaction } = body;
    if (typeof placement !== 'string' || !Object.hasOwn(env.ADS ?? {}, placement) ||
        typeof customer !== 'string' || typeof transaction !== 'string' || !transaction.trim() || transaction !== transaction.trim() || transaction.length > 512) fail();
    const user = await env.DB.prepare('SELECT uid FROM players WHERE customer=?')
      .bind(customer).first<{uid:string}>() ?? fail(404);
    return grant(env,user.uid,['ad',transaction],env.ADS![placement],'ad:'+placement);
  }
  const { uid, title, expires } = body;
  if (typeof uid !== 'string' || !uid || uid.length > 128) fail();
  if (!await env.DB.prepare('SELECT uid FROM players WHERE uid=?').bind(uid).first()) fail(404);
  if (path === 'POST /v1/admin/player') return Response.json({
    economy: await economy(env,uid), attendance: await attendance(env,uid), mail: await inbox(env,uid),
  });
  const key = id(body.id);
  const rewards = bundle(body.rewards);
  const raw = JSON.stringify(rewards);
  if (path === 'POST /v1/admin/grant') return grant(env,uid,['admin',key],rewards,'admin:'+raw);
  if (path !== 'POST /v1/admin/mail') fail(404);
  if (typeof title !== 'string' || !title.trim() || title.length > 120 ||
      typeof expires !== 'number' || !Number.isSafeInteger(expires) || expires <= now()) fail();
  await env.DB.prepare('INSERT INTO reward_mail(id,uid,title,rewards,expires) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
    .bind(key,uid,title,raw,expires).run();
  if (!await env.DB.prepare('SELECT id FROM reward_mail WHERE id=? AND uid=? AND title=? AND rewards=? AND expires=?')
    .bind(key,uid,title,raw,expires).first()) fail(409);
  return Response.json({ recorded: true });
}

export async function rewardsRoute(env: Env, uid: string, path: string, read: () => Promise<Body>) {
  if (!['GET /v1/mail','POST /v1/mail/claim','GET /v1/daily','POST /v1/daily','POST /v1/coupon'].includes(path)) fail(404);
  if (!await env.DB.prepare('SELECT uid FROM players WHERE uid=?').bind(uid).first()) fail(404);
  switch (path) {
    case 'GET /v1/mail': return Response.json(await inbox(env,uid));
    case 'POST /v1/mail/claim': {
      const key = id((await read()).id);
      const mail = await env.DB.prepare('SELECT rewards FROM reward_mail WHERE uid=? AND id=? AND expires>?')
        .bind(uid,key,now()).first<{rewards:string}>() ?? fail(404);
      return grant(env,uid,['mail',key],JSON.parse(mail.rewards),'mail:'+key);
    }
    case 'GET /v1/daily': return Response.json(await attendance(env,uid));
    case 'POST /v1/daily': {
      await read();
      const { day, streak, rewards } = await attendance(env,uid);
      if (!rewards) fail(404);
      return grant(env,uid,['daily',uid,String(day)],rewards,`daily:${day}:${streak}`);
    }
    case 'POST /v1/coupon': {
      const { code } = await read();
      if (typeof code !== 'string' || code.length > 128 || !Object.hasOwn(env.COUPONS ?? {}, code)) fail(404);
      const coupon = env.COUPONS![code];
      if (!Number.isSafeInteger(coupon.expires) || coupon.expires <= now()) fail(404);
      return grant(env,uid,['coupon',uid,code],coupon.rewards,'coupon');
    }
  }
  return fail(404);
}
