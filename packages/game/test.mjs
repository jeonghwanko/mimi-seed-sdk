import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { generateKeyPair, SignJWT } from 'jose';
import { makeWorker, verify } from './dist/worker.js';
import { createGame } from './dist/client.js';

function setup(validate = body => ({ valid: true, action: 'new', purchase: {
  ...body, transactionId: 'test-order', quantity: 1,
} }), expectedBase = 'https://example.invalid') {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('schema.sql', 'utf8'));
  const env = {
    DB: { prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({
        first: async () => stmt.get(...args) ?? null,
        run: async () => stmt.run(...args),
      }) };
    } },
    PRODUCTS: { gems: 10 }, APP_ID: 'example',
    ONESUB_ORIGIN: 'https://example.invalid', ONESUB_GATEWAY_TOKEN: 'test',
  };
  const worker = makeWorker(async token => token, async (url, options) => {
    assert.equal(url.href, expectedBase + '/onesub/purchase/validate');
    assert.equal(options.headers.Authorization, 'Bearer test');
    return Response.json(validate(JSON.parse(options.body)));
  });
  function client(uid) {
    return createGame('https://game.invalid', async () => uid,
      (url, options) => worker.fetch(new Request(url, options), env));
  }
  return { a: client('alpha'), b: client('beta'), db, env, worker };
}

test('Firebase 서명, 프로젝트, 만료 검사', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const sign = exp => new SignJWT({ auth_time: 1 }).setProtectedHeader({ alg: 'RS256' })
    .setIssuedAt().setExpirationTime(exp).setSubject('test')
    .setAudience('demo').setIssuer('https://securetoken.google.com/demo').sign(privateKey);
  const token = await sign('5m');
  const resolver = async () => publicKey;
  assert.equal(await verify(token, 'demo', resolver), 'test');
  await assert.rejects(verify(token, 'wrong', resolver));
  await assert.rejects(verify(await sign(1), 'demo', resolver));
  await assert.rejects(verify(token, 'demo', async () => (await generateKeyPair('RS256')).publicKey));
});

test('계정 분리, 동시 저장 충돌 및 잔액 분리', async () => {
  const { a, b } = setup();
  assert.deepEqual(await a.session(), await a.session());
  await b.session();
  const results = await Promise.allSettled([1,2].map(i => a.save({ revision: 0, state: { i, diamonds: 999 } })));
  assert.deepEqual(results.map(r => r.reason?.status ?? 200).sort(), [200,409]);
  assert.equal((await a.load()).revision, 1);
  assert.equal((await a.wallet()).diamonds, 0);
  assert.equal((await b.load()).state, null);
  await assert.rejects(a.save({ revision: 1, state: 'a'.repeat(262145) }), { status: 413 });
});

test('OneSub 복원 재시도, 타 계정 중복 지급, 이중 차감 방지', async () => {
  const { a, b } = setup();
  await a.session();
  await b.session();
  const buy = client => client.validatePurchase('google', 'gems', 'test-receipt');
  await Promise.all([buy(a), buy(a)]);
  assert.equal((await a.wallet()).diamonds, 10);
  await assert.rejects(buy(b), { status: 409 });
  await Promise.all([a.buyEnergy('request-1'), a.buyEnergy('request-1')]);
  await assert.rejects(a.buyEnergy('request-2'), { status: 409 });
  assert.deepEqual(await a.wallet(), { diamonds: 0, energy: 200 });
  assert.equal((await b.wallet()).diamonds, 0);
});

test('OneSub 검증 후 로컬 지급 실패 시 복원 응답으로 복구', async () => {
  let sent;
  const { a, db } = setup(body => {
    const action = sent ? 'restored' : 'new';
    sent = body;
    return { valid: true, action, purchase: { ...body, transactionId: 'order', quantity: 1 } };
  });
  const { customer } = await a.session();
  db.exec("CREATE TRIGGER unavailable BEFORE INSERT ON economy_events BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  await assert.rejects(a.validatePurchase('apple', 'gems', 'signed'), /write failed/);
  assert.equal((await a.wallet()).diamonds, 0);
  db.exec('DROP TRIGGER unavailable');
  await a.validatePurchase('apple', 'gems', 'signed');
  assert.deepEqual(sent, { platform: 'apple', userId: customer, type: 'consumable',
    productId: 'gems', receipt: 'signed', appId: 'example' });
  assert.equal((await a.wallet()).diamonds, 10);
});

test('검증 거절, 상품 불일치 및 서비스 오류 시 미지급', async () => {
  for (const [validate, status] of [
    [() => ({ valid: false }), 422],
    [body => ({ valid: true, action: 'pending', purchase: { ...body, transactionId: 'order', quantity: 1 } }), 422],
    [body => ({ valid: true, action: 'new', purchase: { ...body, transactionId: 'order', quantity: 1, productId: 'other' } }), 422],
    [() => { throw Error('offline'); }, 503],
  ]) {
    const { a } = setup(validate);
    await a.session();
    await assert.rejects(a.validatePurchase('apple', 'gems', 'test'), { status });
    await assert.rejects(a.validatePurchase('apple', 'unknown', 'test'), { status: 422 });
    assert.equal((await a.wallet()).diamonds, 0);
  }
});

test('무료 다이아 우선 사용, 묶음 보상, 계정별 한도 및 요청 재사용', async () => {
  const { a, b, env } = setup();
  env.PRODUCTS.gems = { paidDiamonds: 10, slots: 2, 'item:hammer': 1 };
  env.OFFERS = [
    { id: 'gift', limit: 1, cost: {}, rewards: { freeDiamonds: 6, gold: 50, mana: 7, cores: 2 } },
    { id: 'exchange', cost: { diamonds: 8, 'item:hammer': 1 }, rewards: { slots: 1 } },
  ];
  await a.session();
  await b.session();
  await a.validatePurchase('apple', 'gems', 'test');
  const results = await Promise.allSettled(['request-a', 'request-b'].map(id => a.exchange('gift', id)));
  assert.deepEqual(results.map(r => r.reason?.status ?? 200).sort(), [200,409]);
  assert.equal((await b.exchange('gift','request-a')).assets.gold, 50);
  const result = await a.exchange('exchange', 'request-c');
  assert.equal(result.capacity, 23);
  assert.deepEqual(result.assets, { paidDiamonds: 8, freeDiamonds: 0, slots: 3,
    energy: 100, gold: 50, mana: 7, cores: 2 });
  assert.deepEqual((await a.exchange('exchange', 'request-c')).assets, result.assets);
  await assert.rejects(a.exchange('gift', 'request-c'), { status: 409 });
  await assert.rejects(a.exchange('exchange', 'request-d'), { status: 409 });
  assert.equal((await a.wallet()).diamonds, 8);
});

test('서버 시간 기준 회복, 판매 종료, 가격 변경 및 UTC 초기화', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 86400000 });
  const { a, env } = setup();
  env.OFFERS = [{ id: 'mine', cost: { energy: 3 }, rewards: { 'item:ore': 1 },
    startsAt: 86400, endsAt: 86520 }];
  env.PRODUCTS.gems = 100;
  await a.session();
  assert.equal((await a.exchange('mine', 'request-0')).nextEnergyAt, 86520);
  t.mock.timers.tick(119000);
  assert.equal((await a.wallet()).energy, 97);
  t.mock.timers.tick(1000);
  assert.equal((await a.wallet()).energy, 98);
  await assert.rejects(a.exchange('mine', 'request-1'), { status: 404 });
  await a.validatePurchase('google', 'gems', 'test');
  await a.buyEnergy('request-a');
  await assert.rejects(a.buyEnergy('request-b'), { status: 409 });
  assert.equal((await a.buyEnergy('request-b', 20)).diamonds, 70);
  t.mock.timers.tick(86400000);
  assert.deepEqual(await a.buyEnergy('request-c'), { diamonds: 60, energy: 398 });
});

test('보관함 초과 시 비용과 보상을 모두 취소', async () => {
  const { a, env } = setup();
  await a.session();
  env.OFFERS = [{ id: 'large', cost: { energy: 1 },
    rewards: Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['item:stack_' + i, 1])) }];
  await assert.rejects(a.exchange('large', 'request-a'), { status: 409 });
  assert.equal((await a.wallet()).energy, 100);
});

test('기존 원장 잔액 및 지급 기록 승계', async () => {
  const { a, db } = setup();
  await a.session();
  db.prepare("INSERT INTO ledger(id,uid,product,diamonds,energy) VALUES(?,'alpha','gems',10,0)")
    .run(JSON.stringify(['purchase', 'google', 'test-order']));
  await a.validatePurchase('google','gems','test');
  assert.equal((await a.wallet()).diamonds, 10);
  await a.buyEnergy('request-a');
  assert.equal((await a.wallet()).diamonds, 0);
});

test('동시 차감은 잔액 범위 안에서 한 번만 성공', async () => {
  const { a, env } = setup();
  await a.session();
  env.OFFERS = [{ id: 'mine', cost: { energy: 100 }, rewards: { 'item:ore': 1 } }];
  const results = await Promise.allSettled(['request-a','request-b'].map(id => a.exchange('mine',id)));
  assert.deepEqual(results.map(r => r.reason?.status ?? 200).sort(), [200,409]);
  assert.equal((await a.economy()).assets['item:ore'], 1);
});

test('예시 설정으로 환영 보상 → 채광 → 제작 → 창고 확장', async () => {
  const { a, env } = setup();
  Object.assign(env, JSON.parse(readFileSync('wrangler.example.jsonc', 'utf8')).vars);
  await a.session();
  for (const id of ['welcome', 'mine', 'mine', 'forge', 'expand']) {
    await a.exchange(id, crypto.randomUUID());
  }
  const state = await a.economy();
  assert.equal(state.assets['item:ingot'], 1);
  assert.equal(state.assets['item:ore'], undefined);
  assert.equal(state.assets.gold, 95);
  assert.equal(state.assets.energy, 98);
  assert.equal(state.capacity, 21);
});

test('Gateway path prefixes and unrelated catalog failures do not block paid grants', async () => {
  for (const suffix of ['/api', '/api/']) {
    const { a, env } = setup(undefined, 'https://example.invalid/api');
    env.ONESUB_ORIGIN += suffix;
    env.PRODUCTS.broken = -1;
    env.OFFERS = [{ id: 'bad', cost: {}, rewards: {} }];
    await a.session();
    await a.validatePurchase('google', 'gems', 'receipt');
    await a.validatePurchase('google', 'gems', 'receipt');
    await assert.rejects(a.economy(), { status: 503 });
    delete env.PRODUCTS.broken;
    delete env.OFFERS;
    assert.equal((await a.wallet()).diamonds, 10);
  }
});

function operations() {
  const game = setup();
  const adToken = crypto.randomUUID();
  Object.assign(game.env, { ADMIN_TOKEN: crypto.randomUUID(), AD_TOKEN: adToken,
    ADS: { energy: { energy: 25 } }, DAILY: [{ gold: 5 }, { gold: 10 }] });
  const post = (path, body, token = game.env.ADMIN_TOKEN) => game.worker.fetch(new Request('https://game.invalid/v1/'+path, {
    method: 'POST', headers: { Authorization: 'Bearer '+token }, body: JSON.stringify(body),
  }), game.env);
  return { ...game, post, adToken };
}

test('우편 수신자, 만료, 동시 수령 및 중복 발송', async () => {
  const { a,b,post } = operations();
  await a.session();
  await b.session();
  const msg = { uid: 'alpha', title: 'gift', id: 'message01', expires: Math.floor(Date.now()/1000)+600, rewards: { gold: 5 } };
  assert.equal((await post('admin/mail',msg)).status,200);
  assert.equal((await post('admin/mail',msg)).status,200);
  assert.equal((await post('admin/mail',{ ...msg, uid: 'beta' })).status,409);
  assert.equal((await post('admin/mail',{ ...msg, expires: 10 })).status,400);
  assert.equal((await a.mail()).length,1);
  assert.deepEqual(await b.mail(),[]);
  await assert.rejects(b.claimMail(msg.id),{ status: 404 });
  await Promise.all([a.claimMail(msg.id),a.claimMail(msg.id)]);
  assert.deepEqual(await a.mail(),[]);
  assert.equal((await a.economy()).assets.gold,5);
});

test('출석 연속 보상 및 결석 초기화, 쿠폰 만료와 계정당 1회', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 86400000 });
  const { a,env } = operations();
  await a.session();
  env.COUPONS = { welcome: { expires: 90000, rewards: { energy: 10 } } };
  await Promise.all([a.redeemCoupon('welcome'),a.redeemCoupon('welcome')]);
  assert.equal((await a.wallet()).energy,110);
  await Promise.all([a.claimDaily(),a.claimDaily()]);
  assert.equal((await a.attendance()).claimed,true);
  t.mock.timers.tick(86400000);
  await assert.rejects(a.redeemCoupon('welcome'),{ status: 404 });
  await a.claimDaily();
  assert.equal((await a.economy()).assets.gold,15);
  t.mock.timers.tick(172800000);
  assert.equal((await a.attendance()).streak,1);
});

test('광고 콜백 거래 중복 및 관리자 권한 분리', async () => {
  const { a,b,post,adToken } = operations();
  const { customer } = await a.session();
  const event = { customer, transaction: 'test-id', placement: 'energy', rewards: { energy: 999 } };
  assert.equal((await post('ads/verified',event)).status,403);
  assert.equal((await post('ads/verified',{...event,transaction:' test-id'},adToken)).status,400);
  assert.equal((await post('admin/player',{uid:'missing'})).status,404);
  for (let i=0;i<2;i++) assert.equal((await post('ads/verified',event,adToken)).status,200);
  assert.equal((await post('ads/verified',{...event,...await b.session()},adToken)).status,409);
  const grant = { uid: 'alpha', id: 'request01', rewards: { gold: 2 } };
  assert.equal((await post('admin/grant',grant,adToken)).status,403);
  assert.equal((await post('admin/grant',{...grant,rewards:{paidDiamonds:1}})).status,400);
  for (let i=0;i<2;i++) assert.equal((await post('admin/grant',grant)).status,200);
  assert.equal((await post('admin/grant',{...grant,rewards:{gold:3}})).status,409);
  const { economy } = await (await post('admin/player',{uid:'alpha'})).json();
  assert.equal(economy.assets.energy,125);
  assert.equal(economy.assets.gold,2);
});
