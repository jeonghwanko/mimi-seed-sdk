import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('private ranks only count a trusted completed action once', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const setup = readFileSync(new URL('rankings.sql', import.meta.url), 'utf8');
  await assert.rejects(db.exec(setup), /private game schema/);
  await db.exec('ROLLBACK; CREATE SCHEMA game_test; SET search_path TO game_test;');
  await db.exec(readFileSync(new URL('../postgres.sql', import.meta.url), 'utf8'));
  await db.exec(setup);
  await db.exec("INSERT INTO players(uid,customer,snapshot) VALUES ('a','1','{\"crafts\":9999}'),('b','2','{}')");
  const scores = async () => (await db.query('SELECT * FROM verified_game_scores ORDER BY uid')).rows;
  assert.deepEqual(await scores(), []);
  const add = (id, uid, kind, fame) => db.query(
    'INSERT INTO verified_game_actions VALUES ($1,$2,$3,$4) ON CONFLICT(action_id) DO NOTHING',
    [id, uid, kind, fame]);
  const id = crypto.randomUUID();
  await add(id, 'a', 'craft', 5);
  await add(id, 'b', 'delivery', 10);
  await add(crypto.randomUUID(), 'a', 'delivery', 7);
  await assert.rejects(add(crypto.randomUUID(), 'a', 'craft', -1));
  await assert.rejects(add(crypto.randomUUID(), 'a', 'craft', 100000000));
  await assert.rejects(add(crypto.randomUUID(), 'a', 'save', 50));
  await assert.rejects(add(crypto.randomUUID(), 'unknown', 'craft', 1));
  await db.exec('BEGIN');
  await add(crypto.randomUUID(), 'b', 'craft', 20);
  await db.exec('ROLLBACK');
  assert.deepEqual(await scores(), [{ uid:'a', crafts:1, deliveries:1, fame:12 }]);
  await db.exec('CREATE ROLE player_test; GRANT USAGE ON SCHEMA game_test TO player_test; SET ROLE player_test;');
  await assert.rejects(add(crypto.randomUUID(), 'a', 'craft', 1), /permission denied/);
  await assert.rejects(scores(), /permission denied/);
});
