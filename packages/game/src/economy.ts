import type { Env } from './worker.js';

export type Assets = Record<string, number>;
export interface Offer {
  id: string;
  cost: Assets;
  rewards: Assets;
  limit?: number;
  startsAt?: number;
  endsAt?: number;
}
interface State {
  assets: Assets;
  debt?: Assets;
  counts: Record<string, number>;
  tick: number;
  day: number;
  charges: number;
}
export interface Economy {
  assets: Assets;
  capacity: number;
  serverTime: number;
  nextEnergyAt: number | null;
  offers: (Offer & { purchased: number })[];
  purchases: { productId: string; rewards: Assets }[];
}

const cap = 100;
const interval = 120;
const prices = [10, 20, 40, 80, 160];
const asset = /^(gold|paidDiamonds|freeDiamonds|mana|cores|energy|slots|item:[a-z0-9_-]{1,64})$/;
const invalid = () => { throw new Response('Invalid catalog', { status: 503 }); };
function conflict(message: string): never { throw new Response(message, { status: 409 }); }

export function validate(values: Assets, cost = false) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) invalid();
  for (const [key, n] of Object.entries(values)) {
    if (!(cost && key === 'diamonds') && !asset.test(key)) invalid();
    if (cost && ['paidDiamonds','freeDiamonds','slots'].includes(key)) invalid();
    if (!cost && key === 'paidDiamonds') invalid();
    if (!Number.isSafeInteger(n) || n <= 0) invalid();
  }
}

export function sku(env: Env, id: string): Assets {
  if (!Object.hasOwn(env.PRODUCTS, id)) throw new Response('Unknown product', { status: 422 });
  const value = env.PRODUCTS[id];
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) invalid();
    return { paidDiamonds: value };
  }
  if (!value || !Object.keys(value).length) invalid();
  const { paidDiamonds, ...rest } = value;
  if (paidDiamonds !== undefined && (!Number.isSafeInteger(paidDiamonds) || paidDiamonds <= 0)) invalid();
  validate(rest);
  return value;
}

function catalog(env: Env, s: State, now: number) {
  const result: Offer[] = [{
    id: 'energy_100', cost: { diamonds: prices[Math.min(s.charges, prices.length - 1)] },
    rewards: { energy: 100 },
  }];
  const ids = new Set(['energy_100']);
  for (const o of env.OFFERS ?? []) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(o.id) || ids.has(o.id) || Object.hasOwn(Object.prototype, o.id)) invalid();
    ids.add(o.id);
    validate(o.cost, true);
    validate(o.rewards);
    if (!Object.keys(o.rewards).length || (!Object.keys(o.cost).length && !o.limit)) invalid();
    if (o.limit !== undefined && (!Number.isSafeInteger(o.limit) || o.limit < 1)) invalid();
    for (const time of [o.startsAt, o.endsAt]) if (time !== undefined && !Number.isSafeInteger(time)) invalid();
    if (now >= (o.startsAt ?? 0) && now < (o.endsAt ?? Infinity)) result.push(o);
  }
  return result.map(o => ({ ...o, purchased: o.id === 'energy_100' ? s.charges : s.counts[o.id] ?? 0 }));
}

function apply(s: State, cost: Assets, rewards: Assets, now: number) {
  const a = s.assets;
  const before = a.energy;
  for (const [key, amount] of Object.entries(cost)) {
    if (key === 'diamonds') {
      const free = Math.min(a.freeDiamonds, amount);
      a.freeDiamonds -= free;
      a.paidDiamonds -= amount - free;
      if (a.paidDiamonds < 0) conflict('Insufficient diamonds');
    } else {
      if ((a[key] ?? 0) < amount) conflict('Insufficient ' + key);
      a[key] -= amount;
      if (key.startsWith('item:') && !a[key]) delete a[key];
    }
  }
  for (const [key, n] of Object.entries(rewards)) {
    const offset = Math.min(s.debt?.[key] ?? 0, n);
    if (offset && s.debt) s.debt[key] -= offset;
    if (offset === n) continue;
    a[key] = (a[key] ?? 0) + (n - offset);
    if (!Number.isSafeInteger(a[key])) conflict('Balance overflow');
  }
  if (before >= cap || a.energy >= cap) s.tick = now;
  // Paid bundles must remain claimable even when the bag is full.
  const stacks = (values: Assets) => Object.keys(values).filter(k => k.startsWith('item:')).length;
  return stacks(a);
}

type Exchange = { id: string; product: string; price?: number; purchase?: never };
type Grant = { id: string; product: string; purchase: Assets; reverse?: boolean };
export function economy(env: Env, uid: string, command: Grant): Promise<void>;
export function economy(env: Env, uid: string, command?: Exchange): Promise<Economy>;
export async function economy(env: Env, uid: string, command?: Grant | Exchange): Promise<Economy | void> {
  const db = env.DB;
  for (let attempt = 0; attempt < 6; attempt++) {
    const now = Math.floor(Date.now() / 1000);
    const day = Math.floor(now / 86400);
    const row = await db.prepare('SELECT version,state FROM economy_events WHERE uid=? ORDER BY version DESC LIMIT 1')
      .bind(uid).first<{ version: number; state: string }>();
    let s: State;
    if (row) s = JSON.parse(row.state);
    else {
      const old = await db.prepare(`SELECT SUM(diamonds) AS paid, SUM(energy) AS energy
        FROM players LEFT JOIN ledger USING(uid) WHERE uid=? GROUP BY uid`)
        .bind(uid).first<{ paid: number | null; energy: number | null }>();
      if (!old) throw new Response('Start session', { status: 404 });
      s = { tick: now, day, charges: 0, counts: {}, assets: {
        gold: 0, paidDiamonds: Number(old.paid ?? 0), freeDiamonds: 0, mana: 0, cores: 0,
        slots: 0, energy: cap + Number(old.energy ?? 0),
      }};
    }
    if (s.day !== day) { s.day = day; s.charges = 0; }
    if (s.assets.energy < cap) {
      const ticks = Math.max(0, Math.floor((now - s.tick) / interval));
      s.assets.energy = Math.min(cap, s.assets.energy + ticks);
      s.tick += ticks * interval;
    }
    // A verified receipt must not depend on unrelated store configuration.
    const purchases = command?.purchase ? [] : Object.keys(env.PRODUCTS)
      .map(productId => ({ productId, rewards: sku(env, productId) }));
    const offers = command?.purchase ? [] : catalog(env, s, now);
    if (command) {
      const { id, product, purchase } = command;
      const prior = await db.prepare(`SELECT uid,product FROM economy_events WHERE id=?
        UNION ALL SELECT uid,product FROM ledger WHERE id=?`).bind(id,id).first<{uid:string;product:string}>();
      if (prior) {
        if (prior.uid !== uid || prior.product !== product) conflict('Transaction conflict');
        if (purchase) return;
        return economy(env, uid);
      }
      if (purchase && command.reverse) {
        const before = s.assets.energy;
        const debt = s.debt ??= {};
        for (const [key, amount] of Object.entries(purchase)) {
          const balance = s.assets[key] ?? 0;
          debt[key] = (debt[key] ?? 0) + Math.max(0, amount - balance);
          if (!Number.isSafeInteger(debt[key])) conflict('Debt overflow');
          s.assets[key] = Math.max(0, balance - amount);
          if (!s.assets[key] && key.startsWith('item:')) delete s.assets[key];
        }
        if (before >= cap && s.assets.energy < cap) s.tick = now;
      } else if (purchase) apply(s, {}, purchase, now);
      else {
        const offer = offers.find(o => o.id === product);
        if (!offer) throw new Response('Offer unavailable', { status: 404 });
        if (offer.purchased >= (offer.limit ?? Infinity)) conflict('Purchase limit');
        if (product === 'energy_100' && offer.cost.diamonds !== (command.price ?? 10))
          conflict('Energy price changed');
        const count = apply(s, offer.cost, offer.rewards, now);
        if (count > 20 + s.assets.slots && Object.keys(offer.rewards).some(k => k.startsWith('item:')))
          conflict('Inventory full');
        if (product === 'energy_100') s.charges++;
        else s.counts[product] = offer.purchased + 1;
      }
      // One insert commits the entire exchange. A racing writer must recompute from the winner.
      const saved = await db.prepare(`INSERT INTO economy_events(id,uid,version,product,state,created)
        VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING version`)
        .bind(id, uid, (row?.version ?? 0) + 1, product, JSON.stringify(s), now).first();
      if (!saved) continue;
      if (purchase) return;
    }
    return { assets: s.assets, capacity: 20 + s.assets.slots, serverTime: now,
      nextEnergyAt: s.assets.energy >= cap ? null : s.tick + interval,
      offers: command ? catalog(env, s, now) : offers, purchases,
    };
  }
  conflict('Retry with same request ID');
}
