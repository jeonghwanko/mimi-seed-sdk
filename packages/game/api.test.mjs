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

test('Supabase account handle follows rotation and blocks account swaps and late reads', async () => {
  const { connectGame } = await import('./dist/client.js');
  const origin = 'https://example.invalid/api/demo';
  let session = { user:{id:'a'}, access_token:'first' };
  const auth = { getSession:async()=>({data:{session},error:null}) };
  let calls = 0;
  const send = async (url,init) => {
    calls++;
    if (url.pathname.endsWith('/session')) return Response.json({customer:'c'});
    assert.equal(init.headers.Authorization,'Bearer next');
    return Response.json({revision:0,state:null});
  };
  const account = await connectGame(origin,auth,send);
  assert.equal(account.storageKey,origin+'/c');
  session.access_token='next';
  await account.game.load();
  session.user.id='b';
  await assert.rejects(account.game.save({revision:0,state:{}}),{status:401});
  assert.equal(calls,2);
  const other = await connectGame(origin,auth,async (url,init)=>{
    const result=await send(url,init);
    if (url.pathname.endsWith('/save')) session=null;
    return result;
  });
  await assert.rejects(other.game.load(),{status:401});
  await assert.rejects(connectGame(origin,auth,send),{status:401});
  session={user:{id:'b',is_anonymous:true},access_token:'next'};
  await assert.rejects(connectGame(origin,auth,send),{status:401});
  assert.throws(()=>createGame(origin+'/../..',async()=>''), /Invalid game origin/);
});

test('sign-out permanently closes the handle even when the same user returns', async () => {
  const {connectGame}=await import('./dist/client.js');
  let notify, unsubscriptions=0;
  const session={access_token:'fixture', user:{id:'a'}};
  const auth={
    getSession:async()=>({data:{session},error:null}),
    onAuthStateChange(fn) {
      notify=fn;
      return {data:{subscription:{unsubscribe(){unsubscriptions++;}}}};
    },
  };
  const root='https://example.invalid/api/demo';
  const current=await connectGame(root,auth,async()=>Response.json({customer:'c'}));
  notify('SIGNED_OUT',null);
  notify('SIGNED_IN',session);
  await assert.rejects(current.game.wallet(),{status:401});
  current.close();
  assert.equal(unsubscriptions,1);
  await assert.rejects(connectGame(root,auth,async()=>Response.json({})),{status:502});
  assert.equal(unsubscriptions,2);
});
