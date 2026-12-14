import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { generateKeyPair, SignJWT } from 'jose';
import { makeWorker, verify } from './dist/worker.js';
import { createGame } from './dist/client.js';

function setup(validate = body => ({ valid: true, action: 'new', purchase: {
  ...body, transactionId: 'test-order', quantity: 1,
} })) {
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
    assert.equal(url.href, 'https://example.invalid/onesub/purchase/validate');
    assert.equal(options.headers.Authorization, 'Bearer test');
    return Response.json(validate(JSON.parse(options.body)));
  });
  function client(uid) {
    return createGame('https://game.invalid', async () => uid,
      (url, options) => worker.fetch(new Request(url, options), env));
  }
  return { a: client('alpha'), b: client('beta'), db };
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
  assert.deepEqual(await a.wallet(), { diamonds: 0, energy: 100 });
  assert.equal((await b.wallet()).diamonds, 0);
});

test('OneSub 검증 후 로컬 지급 실패 시 복원 응답으로 복구', async () => {
  let sent;
  const { a } = setup(body => {
    sent = body;
    return { valid: true, action: 'restored', purchase: { ...body, transactionId: 'order', quantity: 1 } };
  });
  const { customer } = await a.session();
  await a.validatePurchase('apple', 'gems', 'signed');
  assert.deepEqual(sent, { platform: 'apple', userId: customer, type: 'consumable',
    productId: 'gems', receipt: 'signed', appId: 'example' });
  assert.equal((await a.wallet()).diamonds, 10);
});

test('검증 거절, 상품 불일치 및 서비스 오류 시 미지급', async () => {
  for (const [validate, status] of [
    [() => ({ valid: false }), 422],
    [body => ({ valid: true, purchase: { ...body, transactionId: 'order', quantity: 1, productId: 'other' } }), 422],
    [() => { throw Error('offline'); }, 503],
  ]) {
    const { a } = setup(validate);
    await a.session();
    await assert.rejects(a.validatePurchase('apple', 'gems', 'test'), { status });
    await assert.rejects(a.validatePurchase('apple', 'unknown', 'test'), { status: 422 });
    assert.equal((await a.wallet()).diamonds, 0);
  }
});
