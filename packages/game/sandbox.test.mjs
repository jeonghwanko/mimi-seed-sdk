import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {sandboxLedger,sandboxServer} from './sandbox.mjs';
import {routes} from './api.mjs';

const products = [
  {id:'coin',kind:'consumable',limit:'none',grant:{gold:10}},
  {id:'start',kind:'consumable',limit:'account',level:5,grant:{energy:200}},
  {id:'store',kind:'non_consumable',limit:'account',grant:{slots:4}},
  {id:'weekly',kind:'consumable',limit:'week',count:2,grant:{'item:token':1}},
  {id:'pass',kind:'consumable',limit:'active',days:30,daily:{gold:10},grant:{gold:5},bonusDays:[7,14,21,28],bonus:{'item:box':1}},
  {id:'ads',kind:'subscription',limit:'none'}
].map(p=>({level:1,...p}));

test('QA ledger isolates accounts, eligibility, reversals and subscription renewal', async t => {
  const pg = new PGlite();
  t.after(()=>pg.close());
  await pg.exec('CREATE SCHEMA game_qa_demo; SET search_path TO game_qa_demo');
  for (const file of ['postgres.sql','sandbox.sql']) await pg.exec(readFileSync(file,'utf8'));
  const pool = {query:(sql,args)=>pg.query(sql,args),connect:async()=>({query:pool.query,release(){}})};
  const day = 86400000;
  let now = Date.UTC(2026,0,5);
  const proofs = new Map();
  let lookups = 0;
  const verify = async (_,sku,kind,receipt)=>{ lookups++; return proofs.get(receipt); };
  const run = sandboxLedger(pool,products,verify,()=>now);
  const {customer} = await run('u','session');
  await run('v','session');
  const buy = (sku,id,extra={},uid='u')=>{
    proofs.set(id,{customer,platform:'google',test:true,bought:now,id,sku,revoked:false,...extra});
    return run(uid,'verify',{productId:sku,receipt:id,platform:'google'});
  };
  const state = ()=>run('u','economy');
  const denied = status => e=>e.status===status;
  await assert.rejects(buy('coin','1',{},'no-session'),denied(401));
  await assert.rejects(buy('coin','fake token'),denied(400));
  assert.equal(lookups,0);
  await assert.rejects(buy('coin','1',{test:false}),denied(422));
  await assert.rejects(buy('coin','1',{},'v'),denied(403));
  await assert.rejects(buy('start','start'),denied(409));
  await pg.exec("INSERT INTO sandbox_levels VALUES('u',5)");
  await buy('start','start');
  await buy('coin','1');
  await buy('coin','1');
  assert.equal((await state()).assets.gold,10);
  await assert.rejects(buy('weekly','1'),denied(409));
  await buy('coin','1',{revoked:true});
  assert.equal((await buy('coin','1')).revoked,true);
  assert.equal((await state()).assets.gold,0);
  proofs.set('2',{customer,platform:'google',test:true,bought:now,id:'2',sku:'coin',revoked:true});
  await run(null,'reconcile',{platform:'google',productId:'coin',receipt:'2'});
  await assert.rejects(run('u','reconcile',{platform:'google',productId:'coin',receipt:'2'}),denied(403));
  assert.equal((await buy('coin','2')).revoked,true);
  await buy('store','3');
  await buy('store','3');
  await assert.rejects(buy('store','4'),denied(409));
  assert.equal((await state()).assets.slots,4);
  await buy('store','3',{revoked:true});
  assert.equal((await state()).assets.slots,0);
  await buy('weekly','5');
  await buy('weekly','6');
  await assert.rejects(buy('weekly','7'),denied(409));
  const bought=now;
  await buy('pass','8');
  await assert.rejects(buy('pass','9'),denied(409));
  await buy('ads','a',{expires:now+day});
  assert.equal((await state()).adFree,true);
  now+=day;
  assert.equal((await state()).adFree,false);
  await buy('ads','a',{bought,expires:now+day});
  assert.equal((await state()).adFree,true);
  await buy('ads','a',{bought,expires:now});
  assert.equal((await state()).adFree,true);
  await buy('ads','a',{bought,expires:now+day,revoked:true});
  assert.equal((await buy('ads','a',{bought,expires:now+day})).revoked,true);
  assert.equal((await state()).adFree,false);
  now+=30*day;
  await buy('weekly','7');
  assert.equal((await state()).assets.gold,305);
  assert.equal((await state()).assets['item:box'],4);
  await buy('pass','8',{bought,revoked:true});
  await buy('pass','8',{bought,revoked:true});
  assert.equal((await state()).assets.gold,0);
  assert.equal((await state()).assets['item:box'],undefined);
  assert.equal((await run('v','economy')).assets.gold,0);
  await pg.exec('SET search_path TO game_qa_demo,public');
  await assert.rejects(state(),denied(503));
  await pg.exec('SET search_path TO public');
  await assert.rejects(state(),denied(503));
});

test('sandbox server cannot activate real purchase or change shared routes',async t=>{
  const server=sandboxServer({id:'sample_qa',issuer:'https://example.invalid',pool:{},products,verify:async()=>null});
  assert.equal(routes.has('google/test'),false);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  for (const [path,status] of [['purchase',503],['google/test',401],['apple/test',401]]) {
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/sample_qa/v1/'+path,{method:'POST'});
    assert.equal(res.status,status);
    if(status===503) assert.equal((await res.json()).error,'sales_disabled');
  }
});

test('misconfigured limits cannot silently disable checks or pay duplicate bonuses',()=>{
  for (const bad of [{...products[3],count:undefined},{...products[4],bonusDays:[7,7]},
    {...products[2],limit:'none'},{...products[0],grant:{}},{...products[4],daily:{},grant:{}}])
    assert.throws(()=>sandboxLedger({},[bad],async()=>null));
});
