// Local only. Each round uses a new HTTP server and its unmodified rate limiter.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { generateKeyPair, SignJWT } from 'jose';
import { PGlite } from '@electric-sql/pglite';
import { gameApi } from './api.mjs';
import { postgres } from './dist/postgres.js';
import { makeWorker, verifySupabase } from './dist/worker.js';
import { connectGame } from './dist/client.js';

const pg=new PGlite();
const origin='https://example.invalid';
const {publicKey,privateKey}=await generateKeyPair('ES256');
const worker=makeWorker(token=>verifySupabase(token,origin,async()=>publicKey));
try {
  await pg.exec('CREATE SCHEMA game_load; SET search_path TO game_load');
  await pg.exec(readFileSync('postgres.sql','utf8'));
  await pg.exec('CREATE ROLE game_load_api LOGIN');
  await pg.exec(readFileSync('permissions.sql','utf8'));
  await pg.exec('SET ROLE game_load_api');
  for (const concurrency of [1,4,8]) {
    const server=gameApi(new Map([['demo',{DB:postgres(pg),PRODUCTS:{}}]]),async()=>{},worker);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    try {
      const base='http://127.0.0.1:'+server.address().port;
      const clients=await Promise.all(Array.from({length:concurrency},async()=>{
        const id=crypto.randomUUID();
        const access_token=await new SignJWT({role:'authenticated',session_id:crypto.randomUUID(),is_anonymous:false})
          .setProtectedHeader({alg:'ES256'}).setSubject(id).setAudience('authenticated')
          .setIssuedAt().setExpirationTime('5m').setIssuer(origin+'/auth/v1').sign(privateKey);
        const getSession=async()=>({data:{session:{user:{id},access_token}},error:null});
        const {game}=await connectGame(origin+'/api/demo',{getSession},(url,init)=>fetch(base+url.pathname,init));
        return game;
      }));
      const ms=[], start=performance.now();
      await Promise.all(clients.map(async(game,index)=>{
        for(let i=0;i<96/concurrency;i++) {
          const t=performance.now(),revision=Math.floor(i/3);
          if(i%3===0) assert.equal((await game.save({revision,state:{index}})).revision,revision+1);
          if(i%3===1) assert.deepEqual(await game.load(),{revision:revision+1,state:{index}});
          if(i%3===2) assert.equal((await game.wallet()).diamonds,0);
          ms.push(performance.now()-t);
        }
      }));
      ms.sort((a,b)=>a-b);
      console.log(JSON.stringify({concurrency,requests:ms.length,rps:+(96000/(performance.now()-start)).toFixed(1),
        p50ms:+ms[47].toFixed(1),p95ms:+ms[91].toFixed(1),maxMs:+ms.at(-1).toFixed(1)}));
    } finally {server.close();server.closeAllConnections();}
  }
} finally {await pg.close();}
