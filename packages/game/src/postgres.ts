import { economy, type Assets } from './economy.js';
import type { Env } from './worker.js';

// Supply a dedicated game role with a fixed private search_path.
interface Connection {
  query(sql: string, values: (number | string)[]): Promise<{ rows: unknown[] }>;
}
function statements(pool: Connection): Env['DB'] {
  return { prepare(sql) {
    let index = 0;
    const statement = sql.replaceAll('?', () => '$' + ++index);
    const bind = (...values: (number | string)[]) => ({
      bind,
      run: () => pool.query(statement, values),
      async first<T>() {
        const { rows } = await pool.query(statement, values);
        return (rows[0] ?? null) as T | null;
      },
    });
    return bind();
  } };
}

interface Pool {
  connect(): Promise<Connection & { release(error?: boolean): void }>;
  query: Connection['query'];
}

export async function transaction(pool: Pool, fn: (db: Env['DB']) => Promise<void>) {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN', []);
    await fn(statements(client));
    await client.query('COMMIT', []);
  } catch (err) {
    try { await client.query('ROLLBACK', []); } catch { broken = true; }
    throw err;
  } finally { client.release(broken); }
}

const bindings = new WeakMap<Env['DB'], Pool>();

export function boundReversal(db: Env['DB'], pool: Pool) {
  if (!pool || bindings.get(db) !== pool) throw Error('Mismatched reversal pool');
  return reversalHandler(pool);
}

export function postgres(pool: Pool): Env['DB'] {
  const db: Env['DB'] = {
    ...statements(pool),
    async inbox(uid, now) {
      const { rows } = await pool.query(`SELECT id,title,rewards::json AS rewards,expires::double precision AS expires
        FROM reward_mail m WHERE uid=$1 AND expires>$2
        AND NOT EXISTS (SELECT 1 FROM economy_events e WHERE e.id='["mail","' || m.id || '"]')
        ORDER BY expires,id LIMIT 100`, [uid,now]);
      return rows;
    },
    grant: (env, uid, id, product, rewards) => transaction(pool, async DB => {
      // The same primary key serializes early refunds and delayed grants.
      const inserted = await DB.prepare(
        'INSERT INTO game_orders(id,uid,product,rewards) VALUES(?,?,?,?) ON CONFLICT DO NOTHING RETURNING id'
      ).bind(id, uid, product, JSON.stringify(rewards)).first();
      if (!inserted) {
        const order = await DB.prepare('SELECT uid,product,reversed FROM game_orders WHERE id=? FOR UPDATE')
          .bind(id).first<{ uid: string; product: string; reversed: boolean }>();
        if (!order || order.reversed || order.uid !== uid || order.product !== product)
          throw new Response('Reversed or conflicting purchase', { status: 409 });
        return;
      }
      await economy({ ...env, DB }, uid, { id, product, purchase: rewards });
    }),
  };
  bindings.set(db, pool);
  return db;
}

// Server-only. Bind the pool to the same game as the trusted OneSub tenant.
export function reversalHandler(pool: Pool) {
  return ({ platform, transactionId }: { platform: 'apple' | 'google'; transactionId: string }) =>
    transaction(pool, async DB => {
      const id = JSON.stringify(['purchase', platform, transactionId]);
      const order = await DB.prepare(
        'INSERT INTO game_orders(id,reversed) VALUES(?,true) ON CONFLICT(id) DO UPDATE SET reversed=true ' +
        'WHERE NOT game_orders.reversed RETURNING uid,product,rewards'
      ).bind(id).first<{ uid: string | null; product: string; rewards: string }>();
      if (!order?.uid) return;
      await economy({ DB, APP_ID: '', ONESUB_ORIGIN: '', PRODUCTS: {} }, order.uid, {
        id: JSON.stringify(['reversal', platform, transactionId]), product: order.product,
        purchase: JSON.parse(order.rewards) as Assets, reverse: true,
      });
    });
}
