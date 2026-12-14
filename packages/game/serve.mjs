import { gameApi } from './api.mjs';
import { games, pools } from './runtime.mjs';

if (process.env.GAME_SCOPE) throw Error('Player scope required');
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
