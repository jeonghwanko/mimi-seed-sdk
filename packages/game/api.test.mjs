import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { gameApi } from './api.mjs';
import { createGame } from './dist/client.js';

test('isolates game paths and blocks invalid player requests before DB writes', async t => {
  const server = gameApi(new Map([['alpha', {SUPABASE_URL:'https://example.invalid'}]]), async()=>{});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  for (const [path,status] of [['/',404],['/api/',200],['/api/ready',200],
      ['/api/beta/v1/save',404],['/api/v1/alpha/save',404],['/api/alpha/v1/save',401],['/api/alpha/v1/session',405]]) {
    assert.equal((await fetch(root+path)).status,status);
  }
  const game = createGame('https://example.invalid/api/alpha/',async()=>'invalid',
    (url,options)=>fetch(root+url.pathname,options));
  await assert.rejects(game.session(),{ status:401 });
  await assert.rejects(game.validatePurchase('google','demo','test'),{ status:503 });
  await assert.rejects(game.save({revision:0,state:'x'.repeat(262145)}),{ status:413 });
});

test('documented method/path pairs match the public router', async () => {
  const { readFileSync } = await import('node:fs');
  const { routes } = await import('./api.mjs');
  const actual = Array.from(routes, ([op,methods]) => methods.map(m=>m+' /v1/'+op)).flat();
  const docs = [...readFileSync('API.md','utf8').matchAll(/^\| (GET|POST) \| (\/v1\/\S+) \|/gm)];
  assert.deepEqual(docs.map(m=>m[1]+' '+m[2]).sort(),actual.sort());
});
