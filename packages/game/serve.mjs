import { readFileSync } from 'node:fs';
import pg from 'pg';
import { gameApi } from './api.mjs';
import { postgres } from './dist/postgres.js';

const secret = name => readFileSync(process.env.CREDENTIALS_DIRECTORY + '/' + name,'utf8').trim();
const games = new Map(), pools = [];
const accounts = new Set();
for (const cfg of JSON.parse(secret('games'))) {
  const { id, project, role, host, schema } = cfg;
  if (id === 'games' || typeof id !== 'string' || typeof project !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/.test(id) || !/^[a-z]{20}$/.test(project) ||
      !/^game_[a-z0-9_]{1,54}$/.test(schema) || role !== schema + '_api' ||
      !/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host) ||
      games.has(id) || accounts.has(project + '/' + schema)) throw Error('Invalid game config');
  accounts.add(project + '/' + schema);
  const pool = new pg.Pool({ host, port:5432, database:'postgres', user:role + '.' + project,
    password:secret(id), max:2, connectionTimeoutMillis:5000, idleTimeoutMillis:30000,
    ssl:{ ca:readFileSync('supabase.crt','utf8'), rejectUnauthorized:true },
    async onConnect(client) {
      await client.query('SET search_path TO ' + schema + ',pg_catalog');
      const row = (await client.query('SELECT current_user AS role, current_schema AS schema')).rows[0];
      if (row.role !== role || row.schema !== schema) throw Error('Database scope mismatch');
    }
  });
  pool.on('error',e=>console.error('db unavailable',e.code));
  pools.push(pool);
  games.set(id,{ DB:postgres(pool), APP_ID:id, SUPABASE_URL:'https://' + project + '.supabase.co',
    DAILY:cfg.daily ?? [], COUPONS:cfg.coupons ?? {}, PRODUCTS:{}, OFFERS:[], ONESUB_ORIGIN:'' });
}
if (!games.size) throw Error('Missing game');
let expires = 0, pending;
async function ready() {
  if (Date.now() < expires) return;
  pending ??= Promise.all(pools.map(p=>p.query('SELECT p.uid FROM players p, ledger l, economy_events e, game_orders g, reward_mail m LIMIT 0')))
    .then(()=>{ expires=Date.now()+15000; }).finally(()=>{ pending=undefined; });
  await pending;
}
// A temporarily unavailable pool must not prevent healthy games from starting.
const server = gameApi(games,ready);
server.listen(14200,'127.0.0.1');
process.on('SIGTERM',()=>server.close(()=>Promise.all(pools.map(p=>p.end()))));
