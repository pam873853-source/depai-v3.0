import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import { env } from '../config/env.js';

export { sql };
export type { SQL };

let pool: pg.Pool | undefined;

/** Connection pool. On Neon use the *pooled* connection string (…-pooler…). */
export function getPool(): pg.Pool {
  if (!pool) {
    if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not configured');
    const needsSsl = /sslmode=require|neon\.tech/.test(env.DATABASE_URL);
    pool = new pg.Pool({
      connectionString: env.DATABASE_URL,
      max: Number(process.env.DB_POOL_MAX || 5),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ssl: needsSsl ? { rejectUnauthorized: true } : undefined,
    });
    pool.on('error', (e) => console.error('[db] pool error', e.message));
  }
  return pool;
}

let _db: ReturnType<typeof drizzle> | undefined;
export function db() {
  if (!_db) _db = drizzle(getPool());
  return _db;
}

/** Execute a parameterised drizzle `sql` query and return rows. */
export async function q<T = Record<string, any>>(query: SQL): Promise<T[]> {
  const res: any = await db().execute(query);
  return (res.rows ?? res) as T[];
}
export async function q1<T = Record<string, any>>(query: SQL): Promise<T | undefined> {
  const rows = await q<T>(query);
  return rows[0];
}

/** Run a function inside a transaction using a dedicated client. */
export async function tx<T>(fn: (run: <R = any>(query: SQL) => Promise<R[]>) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  const tdb = drizzle(client);
  try {
    await client.query('BEGIN');
    const out = await fn(async (query) => {
      const r: any = await tdb.execute(query);
      return r.rows ?? r;
    });
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
