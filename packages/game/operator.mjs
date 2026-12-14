// No listener. Run locally through a privileged OS identity, one request per process.
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { validate } from './dist/economy.js';
import { makeWorker } from './dist/worker.js';

export async function operate(games, input) {
  const {game, action, body, confirm} = input;
  const env = games.get(game);
  if (!env || !['grant','mail','player'].includes(action)) throw Error('Unknown operation');
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      typeof body.uid !== 'string' || !body.uid.startsWith('supabase:'+new URL(env.SUPABASE_URL).host+':') ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(body.uid.split(':').at(-1)) ||
      body.uid.split(':').length !== 3) throw Error('Invalid account');
  if (action !== 'player') {
    if (typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(body.id) ||
        !body.rewards || !Object.keys(body.rewards).length) throw Error('Invalid reward');
    try { validate(body.rewards); } catch { throw Error('Invalid reward'); }
    if (action === 'mail' && (typeof body.title !== 'string' || !body.title.trim() ||
        body.title.length > 120 || !Number.isSafeInteger(body.expires) ||
        body.expires <= Math.floor(Date.now()/1000))) throw Error('Invalid mail');
  }
  const payload = JSON.stringify({game,action,body});
  if (Buffer.byteLength(payload)>16384) throw Error('Oversized command');
  const digest = createHash('sha256').update(payload).digest('hex');
  if (action !== 'player' && confirm !== digest) {
    if (confirm !== undefined) throw Error('Confirmation mismatch');
    return {preview:JSON.parse(payload),confirm:digest};
  }
  const key = randomBytes(32).toString('hex');
  const response = await makeWorker().fetch(new Request('https://local.invalid/v1/admin/'+action,{
    method:'POST', headers:{authorization:'Bearer '+key},body:JSON.stringify(body),
  }),{...env,ADMIN_TOKEN:key});
  if (!response.ok) throw Error('Operation rejected '+response.status);
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GAME_SCOPE !== 'operator') throw Error('Operator scope required');
  const {games,pools,connections} = await import('./runtime.mjs');
  try {
    const chunks=[];
    let n=0;
    for await (const chunk of process.stdin) {
      if ((n+=chunk.length)>20000) throw Error('Too large');
      chunks.push(chunk);
    }
    const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const pool=connections.get(input.game);
    if (!pool) throw Error('Unknown game');
    const {rows:[rights]}=await pool.query("SELECT has_table_privilege('reward_mail','INSERT') AS mail, has_table_privilege('economy_events','INSERT') AS grant_enabled");
    if (input.action==='check') console.log(JSON.stringify(rights));
    else {
      if (input.action==='mail' && !rights.mail) throw Error('Mail disabled');
      const result=await operate(games,input);
      console.log(JSON.stringify(result));
    }
  } catch (e) {
    console.error(e instanceof SyntaxError ? 'Invalid JSON' : e.code ?? (/^Operation rejected [0-9]{3}$/.test(e.message) ? e.message : 'Command rejected'));
    process.exitCode=1;
  } finally { await Promise.all(pools.map(p=>p.end())); }
}
