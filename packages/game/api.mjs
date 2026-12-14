import { createServer } from 'node:http';
import { makeWorker } from './dist/worker.js';

export const routes = new Map([
  ['session',['POST']], ['save',['GET','POST']], ['economy',['GET']], ['wallet',['GET']],
  ['mail',['GET']], ['mail/claim',['POST']], ['daily',['GET','POST']], ['coupon',['POST']],
  ['exchange',['POST']], ['energy',['POST']], ['purchase',['POST']],
]);

export function gameApi(games, ready, worker = makeWorker(), routeTable = routes) {
  const limits = new Map();
  let active = 0;
  const server = createServer({ requestTimeout: 12000, headersTimeout: 6000 }, async (req,res) => {
    const reply = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(JSON.stringify(body));
    };
    const peer = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
    const minute = Math.floor(Date.now()/60000);
    if (limits.get(peer)?.minute !== minute) {
      if (limits.size >= 2048) limits.delete(limits.keys().next().value);
      limits.set(peer, { minute, hits: 0 });
    }
    if (++limits.get(peer).hits > 120) return reply(429,{error:'rate_limit'});
    if (active >= 12) return reply(503,{error:'busy'});
    active++;
    try {
      if (req.method === 'GET' && ['/api/','/api/health'].includes(req.url))
        return reply(200,{service:'game',version:'v1',ok:true});
      if (req.method === 'GET' && req.url === '/api/ready') {
        await ready();
        return reply(200,{ok:true});
      }
      const match = /^\/api\/([a-z][a-z0-9_]{0,47})\/v1\/([a-z]+(?:\/[a-z]+)?)$/.exec(req.url);
      const game = match && games.get(match[1]);
      if (!game) return reply(404,{error:'not_found'});
      const op = match[2];
      const methods = routeTable.get(op);
      if (!methods) return reply(404,{error:'not_found'});
      if (!methods.includes(req.method))
        return reply(405,{error:'method'});
      if (op === 'purchase' && !game.ONESUB_TENANT_KEY) return reply(503,{error:'sales_disabled'});
      if (Number(req.headers['content-length']) > 262144) return reply(413,{error:'size'});
      const authorization = req.headers.authorization ?? '';
      if (!/^Bearer \S+$/.test(authorization)) return reply(401,{error:'unauthorized'});
      if (req.method === 'POST' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? ''))
        return reply(415,{error:'json_required'});
      const response = await worker.fetch(new Request('https://game.invalid/v1/' + op,{
        method:req.method, headers:{ authorization },
        ...(req.method === 'POST' ? {body:req, duplex:'half'} : {}),
      }), game);
      if (!response.ok) return reply(response.status,{error:await response.text()});
      reply(response.status,await response.json());
    } catch (e) {
      console.error('api failure',e?.code ?? 'unavailable');
      reply(503,{error:'unavailable'});
    } finally { active--; }
  });
  server.maxConnections = 48;
  server.setTimeout(16000, socket => socket.destroy());
  return server;
}
