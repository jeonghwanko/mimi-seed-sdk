import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { postgres, reversalHandler } from './dist/postgres.js';
import { makeWorker, supabaseSession, verifySupabase } from './dist/worker.js';
import { createGame } from './dist/client.js';

test('ES256 Supabase sessions require the configured issuer and a linked identity', async () => {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const origin = 'https://example.invalid';
  const sub = crypto.randomUUID();
  const sign = anonymous => new SignJWT({ role: 'authenticated', session_id: crypto.randomUUID(), is_anonymous: anonymous })
    .setProtectedHeader({ alg: 'ES256' }).setAudience('authenticated').setSubject(sub)
    .setIssuedAt().setExpirationTime('1m').setIssuer(origin + '/auth/v1').sign(privateKey);
  const token = await sign(false);
  const resolver = async () => publicKey;
  assert.equal(await verifySupabase(token, origin, resolver), 'supabase:example.invalid:' + sub);
  await assert.rejects(verifySupabase(token, 'https://other.invalid', resolver));
  await assert.rejects(verifySupabase(await sign(true), origin, resolver));
  assert.deepEqual(await supabaseSession(token, origin, resolver), { uid: 'supabase:example.invalid:' + sub, guest: false });
  assert.deepEqual(await supabaseSession(await sign(true), origin, resolver), { uid: 'supabase:example.invalid:' + sub, guest: true });
  await assert.rejects(supabaseSession(await sign(undefined), origin, resolver));
  await assert.rejects(supabaseSession(await sign('false'), origin, resolver));
});

test('guest sessions are an opt-in limited to session, economy and purchase', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  await pg.exec('CREATE SCHEMA game_guest; SET search_path TO game_guest,pg_catalog');
  await pg.exec(readFileSync('postgres.sql','utf8'));
  const pool = { query: (sql, args) => pg.query(sql, args), connect: async () => ({ query: pool.query, release() {} }) };
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const origin = 'https://example.invalid';
  const sub = crypto.randomUUID();
  const sign = anonymous => new SignJWT({ role: 'authenticated', session_id: crypto.randomUUID(), is_anonymous: anonymous })
    .setProtectedHeader({ alg: 'ES256' }).setAudience('authenticated').setSubject(sub)
    .setIssuedAt().setExpirationTime('1m').setIssuer(origin + '/auth/v1').sign(privateKey);
  const worker = makeWorker(jwt => supabaseSession(jwt, origin, async () => publicKey));
  const env = { DB: postgres(pool), PRODUCTS: {}, APP_ID: 'test', ONESUB_ORIGIN: '' };
  const call = async (game, jwt, method, path) => worker.fetch(new Request('https://game.invalid/v1/' + path, {
    method, headers: { authorization: 'Bearer ' + jwt, 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: '{}' } : {}),
  }), game);
  const guest = await sign(true);
  // Off unless the game opts in: the same answer as a bad token.
  assert.equal((await call(env, guest, 'POST', 'session')).status, 401);
  const open = { ...env, GUESTS: true };
  const first = await call(open, guest, 'POST', 'session');
  assert.equal(first.status, 200);
  const { customer } = await first.json();
  assert.match(customer, /^[0-9a-f-]{36}$/);
  assert.equal((await call(open, guest, 'GET', 'economy')).status, 200);
  for (const [method, path] of [['GET','save'],['POST','save'],['GET','mail'],['POST','coupon'],['GET','wallet'],['POST','energy']])
    assert.equal((await call(open, guest, method, path)).status, 403, method + ' ' + path);
  // Past the guest gate: refused by the purchase service, which is not configured here.
  assert.equal((await call(open, guest, 'POST', 'purchase')).status, 400);
  // Linking an identity keeps the user ID, so the same player and customer continue with every route.
  const linked = await sign(false);
  assert.equal((await (await call(open, linked, 'POST', 'session')).json()).customer, customer);
  assert.equal((await call(open, linked, 'GET', 'save')).status, 200);
});

test('OneSub tenant + PostgreSQL grant, spend, reversal, replay and debt settlement', { skip: !process.env.ONESUB_ROOT }, async t => {
  const load = createRequire(join(process.env.ONESUB_ROOT, 'package.json'));
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec('CREATE SCHEMA game_test; SET search_path TO game_test');
  await pg.exec(readFileSync('postgres.sql', 'utf8'));
  const pool = { query: (sql, params) => pg.query(sql, params), connect: async () => ({ query: pool.query, release() {} }) };
  const { createTenantMiddleware, generateTenantKey } = load('@onesub/server');
  const key = generateTenantKey();
  const {bindTenant,configureSales}=await import('./billing.mjs');
  const env=configureSales({DB:postgres(pool),APP_ID:'demo'},{
    enabled:true,origin:'https://example.invalid/api/demo',products:{gems:10},reversalsReady:true
  },key);
  assert.throws(()=>bindTenant({id:'wrong',apiKey:key},env,pool));
  const settings={enabled:true,origin:'https://example.invalid/api/demo',products:{gems:10},reversalsReady:true};
  for (const override of [{enabled:false},{reversalsReady:false},{products:{' ':10}},{origin:'https://example.invalid/api/other'}])
    assert.throws(()=>configureSales(env,{...settings,...override},key));
  assert.throws(()=>bindTenant({id:'demo',apiKey:key},env,{...pool}),/Mismatched reversal pool/);
  const reverse=bindTenant({id:'demo',apiKey:key},env,pool).onPurchaseReversal;
  const service = await createTenantMiddleware({ apps: [{
    id: 'demo', apiKey: key, adminSecret: generateTenantKey(), storage: { kind: 'memory' },
    google: { packageName: 'example.game', mockMode: true }, apple: { bundleId: 'example.game', mockMode: true },
    onPurchaseReversal: reverse,
  }] });
  t.after(() => service.close());
  const api = load('supertest')(load('express')().use('/api', service.router));
  let orderId;
  const worker = makeWorker(async token => token, async (url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    const res = await api.post(url.pathname).set(options.headers).send(JSON.parse(options.body));
    orderId = res.body.purchase?.transactionId;
    return Response.json(res.body, { status: res.status });
  });
  const game = createGame('https://example.invalid', async () => 'alice',
    (url, options) => worker.fetch(new Request(url, options), env));
  const { customer } = await game.session();
  await game.save({ revision: 0, state: { level: 2 } });
  assert.equal((await game.load()).state.level, 2);
  const buy = (platform, receipt) => game.validatePurchase(platform, 'gems', receipt + '#token=' + customer);
  await buy('google', 'first');
  await buy('google', 'first');
  assert.equal((await game.wallet()).diamonds, 10);
  await game.buyEnergy('request-1');
  const refund = () => api.post('/api/demo/onesub/webhook/google').send({ message: {
    messageId: crypto.randomUUID(), data: Buffer.from(JSON.stringify({ packageName: 'example.game',
      eventTimeMillis: String(Date.now()), voidedPurchaseNotification: {
        purchaseToken: 'first', orderId, productType: 2, refundType: 1,
      } })).toString('base64') } }).expect(200);
  await refund();
  await refund();
  await assert.rejects(buy('google', 'first'), { status: 409 });
  await buy('apple', 'second');
  assert.equal((await game.wallet()).diamonds, 0);
  await buy('apple', 'third');
  assert.equal((await game.wallet()).diamonds, 10);
  env.PRODUCTS.gems = 20;
  await reverse({ platform: 'apple', transactionId: orderId });
  assert.equal((await game.wallet()).diamonds, 0);
  await reverse({ platform: 'google', transactionId: 'early' });
  await assert.rejects(env.DB.grant(env, 'alice', JSON.stringify(['purchase','google','early']), 'gems',
    { paidDiamonds: 10 }), { status: 409 });
  assert.equal((await game.wallet()).diamonds, 0);
});

test('Godot and SDK share one HTTP contract with atomic PostgreSQL rewards', async t => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { gameApi } = await import('./api.mjs');
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec('CREATE SCHEMA game_test; SET search_path TO game_test');
  await pg.exec(readFileSync('postgres.sql','utf8'));
  await pg.exec('CREATE ROLE game_test_api LOGIN');
  await pg.exec(readFileSync('permissions.sql','utf8'));
  await pg.exec('SET ROLE game_test_api');
  const pool = { query: (sql, args) => pg.query(sql, args), connect: async () => ({ query: pool.query, release() {} }) };
  const env = { DB:postgres(pool), PRODUCTS:{}, DAILY:[{gold:10}],
    COUPONS:{demo:{rewards:{energy:5},expires:4000000000}} };
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const origin = 'https://example.invalid';
  const token = async () => new SignJWT({role:'authenticated',session_id:crypto.randomUUID(),is_anonymous:false})
    .setProtectedHeader({alg:'ES256'}).setAudience('authenticated').setSubject(crypto.randomUUID())
    .setIssuedAt().setExpirationTime('2m').setIssuer(origin+'/auth/v1').sign(privateKey);
  const auth = jwt => verifySupabase(jwt,origin,async()=>publicKey);
  const server = gameApi(new Map([['test',env]]),async()=>{},makeWorker(auth));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const root = 'http://127.0.0.1:'+server.address().port;
  const sdk = jwt => createGame(origin+'/api/test',async()=>jwt,(url,opts)=>fetch(root+url.pathname,opts));
  const bearer = await token();
  const a = sdk(bearer), b = sdk(await token());
  const { customer } = await a.session();
  const {operate} = await import('./operator.mjs');
  const staff = new Map([['test',{...env,SUPABASE_URL:origin}]]);
  const op = { action:'grant',game:'test',body:{uid:await auth(bearer),id:'preview01',rewards:{gold:3}} };
  await assert.rejects(operate(staff,{...op,body:{...op.body,rewards:{paidDiamonds:1}}}),/Invalid reward/);
  await assert.rejects(operate(staff,{...op,action:'mail'}),/Invalid mail/);
  const {confirm}=await operate(staff,op);
  assert.equal((await a.economy()).assets.gold,0);
  await assert.rejects(operate(staff,{...op,confirm,body:{...op.body,id:'different'}}),/Confirmation/);
  await assert.rejects(operate(staff,{...op,game:'missing'}),/Unknown/);
  await assert.rejects(operate(staff,{...op,body:{...op.body,uid:'other'}}),/Invalid/);
  assert.equal((await fetch(root+'/api/test/v1/admin/player',{method:'POST'})).status,404);
  assert.notEqual((await b.session()).customer,customer);
  assert.deepEqual(await a.load(),{revision:0,state:null});
  const state = {version:21,state:{coins:123,energy:7}};
  await a.save({revision:0,state});
  await assert.rejects(a.save({revision:0,state:{}}),{status:409});
  assert.deepEqual((await a.load()).state,state);
  assert.equal((await b.load()).state,null);
  assert.deepEqual(await a.mail(),[]);
  assert.equal((await a.attendance()).claimed,false);
  await Promise.all([a.claimDaily(),a.claimDaily()]);
  assert.equal((await a.attendance()).claimed,true);
  await Promise.all([a.redeemCoupon('demo'),a.redeemCoupon('demo')]);
  const {assets} = await a.economy();
  assert.equal(assets.gold,10);
  assert.equal(assets.energy,105);
  await assert.rejects(b.claimMail('missing1'),{status:404});
  const uid = await auth(bearer);
  await pg.exec("RESET ROLE");
  await pg.query("INSERT INTO reward_mail VALUES('mail_001',$1,'Gift',$2,4000000000)",[uid,JSON.stringify({gold:3})]);
  await pg.exec("SET ROLE game_test_api");
  assert.equal((await a.mail())[0].rewards.gold,3);
  assert.deepEqual(await b.mail(),[]);
  await assert.rejects(b.claimMail('mail_001'),{status:404});
  await a.claimMail('mail_001');
  await a.claimMail('mail_001');
  assert.deepEqual(await a.mail(),[]);
  assert.equal((await a.economy()).assets.gold,13);
  const id = JSON.stringify(['purchase','apple','order']);
  await env.DB.grant(env,uid,id,'gems',{paidDiamonds:5});
  await env.DB.grant(env,uid,id,'gems',{paidDiamonds:5});
  assert.equal((await a.wallet()).diamonds,5);
  const reverse = reversalHandler(pool);
  for (let i=0;i<2;i++) await reverse({platform:'apple',transactionId:'order'});
  await assert.rejects(env.DB.grant(env,uid,id,'gems',{paidDiamonds:5}),{status:409});
  assert.equal((await a.wallet()).diamonds,0);
  const before = (await a.economy()).assets.gold;
  await pg.exec('RESET ROLE; CREATE ROLE game_test_operator LOGIN NOINHERIT');
  await pg.exec(readFileSync('operator.sql','utf8'));
  await pg.exec('SET ROLE game_test_operator');
  await assert.rejects(pg.query('SELECT snapshot FROM players'),{code:'42501'});
  await assert.rejects(pg.query('SELECT * FROM game_orders'),{code:'42501'});
  const gift={game:'test',action:'mail',body:{uid,id:'mail_002',title:'Reward',rewards:{gold:1},expires:4000000000}};
  const mailPreview=await operate(staff,gift);
  await operate(staff,{...gift,confirm:mailPreview.confirm});
  await operate(staff,{...gift,confirm:mailPreview.confirm});
  await operate(staff,{...op,confirm});
  await operate(staff,{...op,confirm});
  await pg.exec('RESET ROLE; SET ROLE game_test_api');
  assert.equal((await a.mail()).length,1);
  assert.equal((await a.economy()).assets.gold,before+3);
  assert.equal((await b.economy()).assets.gold,0);
});

test('typed OneSub catalog, pass accrual, store ownership and irreversible refunds', async t => {
  const {PGlite}=await import('@electric-sql/pglite');
  const {configureCatalog}=await import('./store.mjs');
  const {bindTenant}=await import('./billing.mjs');
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA game_demo; SET search_path TO game_demo');
  for (const file of ['postgres.sql','paid.sql']) await db.exec(readFileSync(file,'utf8'));
  const pool={query:(q,p)=>db.query(q,p),connect:async()=>({query:pool.query,release(){}})};
  const key='x'.repeat(48);
  const products=[
    {id:'pack',kind:'consumable',level:1,grant:{energy:10},limit:'none'},
    {id:'storage',kind:'non_consumable',level:1,grant:{slots:4},limit:'account'},
    {id:'contract',kind:'consumable',level:1,limit:'active',grant:{},days:30,
      daily:{'item:ticket':1},bonusDays:[1,8,15,22],bonus:{'item:box':1}},
    {id:'ads',kind:'subscription',level:1,limit:'none'}
  ];
  const cfg={enabled:true,reversalsReady:true,origin:'https://example.invalid/api/demo',schema:'game_demo',products};
  const base={APP_ID:'demo',DB:postgres(pool),PRODUCTS:{}};
  assert.throws(()=>configureCatalog(base,pool,{...cfg,enabled:false},key));
  const now=Date.now();
  const env=configureCatalog(base,pool,cfg,key,async(url,options)=>{
    const {userId,platform,receipt,productId,type}=JSON.parse(options.body);
    const sub=productId==='ads';
    assert.equal(options.headers['X-OneSub-Api-Key'],key);
    assert.equal(url.pathname,'/api/demo/onesub/'+(sub?'validate':'purchase/validate'));
    assert.equal(type,sub?undefined:products.find(p=>p.id===productId).kind);
    const row={userId:receipt==='foreign'?'other':userId,platform,productId,type,quantity:1,
      purchasedAt:new Date(now-(productId==='contract'?29:0)*86400000).toISOString()};
    return Response.json(sub?{valid:true,subscription:{...row,status:'active',originalTransactionId:receipt,
      expiresAt:new Date(now+60000).toISOString()}}:{valid:true,action:'restored',purchase:{...row,transactionId:receipt}});
  });
  const reverse=bindTenant({id:'demo',apiKey:key},env,pool).onPurchaseReversal;
  const worker=makeWorker(async token=>token);
  const call=(path,body)=>worker.fetch(new Request('https://example.invalid/v1/'+path,{
    headers:{Authorization:'Bearer alice'},method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env);
  const buy=(productId,receipt=productId)=>call('purchase',{productId,platform:'apple',receipt});
  const wallet=async()=> (await call('economy')).json();
  const {customer}=await (await call('session',{})).json();
  assert.equal((await buy('pack','foreign')).status,422);
  for (const p of products) for(let i=0;i<2;i++){
    const ack=await (await buy(p.id)).json();
    assert.equal(ack.customer,customer);
    assert.equal(ack.recorded,true);
    assert.equal(ack.sandbox,false);
  }
  const state=await wallet();
  assert.equal(state.assets.slots,4);
  assert.equal(state.assets.energy,110);
  assert.equal(state.assets['item:ticket'],30);
  assert.equal(state.assets['item:box'],4);
  assert.equal(state.adFree,true);
  assert.deepEqual(state.purchases.filter(p=>p.eligible).map(p=>p.productId),['pack']);
  for (const transactionId of ['contract','contract','early']) await reverse({platform:'apple',transactionId});
  assert.equal((await buy('pack','early')).status,409);
  assert.equal((await buy('contract')).status,409);
  const after=await wallet();
  assert.equal(after.assets['item:ticket'],undefined);
  assert.equal(after.assets['item:box'],undefined);
  assert.equal(after.assets.slots,4);
});

test('typed catalog through OneSub tenant middleware on both stores', {skip:!process.env.ONESUB_ROOT}, async t=>{
  const load=createRequire(join(process.env.ONESUB_ROOT,'package.json'));
  const {PGlite}=await import('@electric-sql/pglite');
  const {configureCatalog}=await import('./store.mjs');
  const {bindTenant}=await import('./billing.mjs');
  const {createTenantMiddleware,generateTenantKey}=load('@onesub/server');
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA game_demo; SET search_path TO game_demo');
  for(const file of ['postgres.sql','paid.sql']) await db.exec(readFileSync(file,'utf8'));
  const pool={query:(q,p)=>db.query(q,p),connect:async()=>({query:pool.query,release(){}})};
  const key=generateTenantKey();
  const products=[
    {id:'potion',kind:'consumable',level:1,limit:'none',grant:{energy:150}},
    {id:'vault',kind:'non_consumable',level:1,limit:'account',grant:{slots:4}},
    {id:'monthly',kind:'subscription',level:1,limit:'none'}
  ];
  let api;
  const env=configureCatalog({APP_ID:'demo',DB:postgres(pool),PRODUCTS:{}},pool,{
    enabled:true,reversalsReady:true,origin:'https://example.invalid/api/demo',schema:'game_demo',products
  },key,async(url,options)=>{
    const res=await api.post(url.pathname).set(options.headers).send(JSON.parse(options.body));
    return Response.json(res.body,{status:res.status});
  });
  const app=bindTenant({id:'demo',apiKey:key,adminSecret:generateTenantKey(),storage:{kind:'memory'},
    google:{packageName:'example.game',mockMode:true},apple:{bundleId:'example.game',mockMode:true}},env,pool);
  const service=await createTenantMiddleware({apps:[app]});
  t.after(()=>service.close());
  api=load('supertest')(load('express')().use('/api',service.router));
  const {customer}=await env.store('alice','session');
  for(const p of products){
    const body={platform:p.id==='vault'?'apple':'google',productId:p.id,receipt:`${p.id}#token=${customer}`};
    const ack=await env.store('alice','verify',body);
    assert.equal(ack.recorded,true);
    if(p.id!=='monthly') assert.equal((await env.store('alice','verify',body)).recorded,true);
  }
  const result=await env.store('alice','economy');
  assert.equal(result.assets.energy,250);
  assert.equal(result.assets.slots,4);
  assert.equal(result.adFree,true);
});
