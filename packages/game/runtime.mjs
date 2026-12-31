import { readFileSync } from 'node:fs';
import pg from 'pg';
import { configureSales } from './billing.mjs';
import { postgres } from './dist/postgres.js';

const secret = name => {
  const value = readFileSync(process.env.CREDENTIALS_DIRECTORY + '/' + name,'utf8').trim();
  if (!value) throw Error('Empty credential');
  return value;
};
export const games = new Map(), pools = [];
export const connections = new Map();
const accounts = new Set();
const operator = process.env.GAME_SCOPE === 'operator';
for (const cfg of JSON.parse(secret('games'))) {
  const { id, project, role, host, schema } = cfg;
  if (id === 'games' || typeof id !== 'string' || typeof project !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/.test(id) || !/^[a-z]{20}$/.test(project) ||
      !/^game_[a-z0-9_]{1,54}$/.test(schema) || (operator && schema.length > 54) || role !== schema + '_api' ||
      !/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host) ||
      games.has(id) || accounts.has(project + '/' + schema) ||
      (cfg.guests !== undefined && typeof cfg.guests !== 'boolean')) throw Error('Invalid game config');
  accounts.add(project + '/' + schema);
  const login = operator ? schema + "_operator" : role;
  const pool = new pg.Pool({ host, port:5432, database:'postgres', user:login + '.' + project,
    password:secret(operator ? 'operator-'+id : id), max:2, connectionTimeoutMillis:5000, idleTimeoutMillis:30000, statement_timeout:8000,
    ssl:{ ca:readFileSync('supabase.crt','utf8'), rejectUnauthorized:true },
    async onConnect(client) {
      await client.query('SET search_path TO ' + schema + ',pg_catalog');
      const row = (await client.query('SELECT current_user AS role, current_schema AS schema')).rows[0];
      if (row.role !== login || row.schema !== schema) throw Error('Database scope mismatch');
    }
  });
  pool.on('error',e=>console.error('db unavailable',e.code));
  pools.push(pool);
  connections.set(id,pool);
  games.set(id,{ DB:postgres(pool), APP_ID:id, SUPABASE_URL:'https://' + project + '.supabase.co', GUESTS:cfg.guests === true,
    DAILY:cfg.daily ?? [], COUPONS:cfg.coupons ?? {}, PRODUCTS:{}, OFFERS:[], ONESUB_ORIGIN:'' });
  if (!operator && cfg.billing?.enabled===true) {
    const key = secret('tenant-'+id);
    if (cfg.billing.catalogVersion === 1) {
      const {configureCatalog} = await import('./store.mjs');
      games.set(id,configureCatalog(games.get(id),pool,{...cfg.billing,schema},key));
    } else games.set(id,configureSales(games.get(id),cfg.billing,key));
  }
}
if (!games.size) throw Error('Missing game');
