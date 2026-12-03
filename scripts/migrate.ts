/** Applies db/schema.sql (single source of truth) to DATABASE_URL. Safe to re-run. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is required'); process.exit(1); }
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'schema.sql');
const client = new pg.Client({ connectionString: url, ssl: /sslmode=require|neon\.tech/.test(url) ? { rejectUnauthorized: true } : undefined });
await client.connect();
try {
  await client.query(readFileSync(file, 'utf8'));
  const { rows } = await client.query(`select count(*)::int as n from information_schema.tables where table_schema = current_schema() and table_type='BASE TABLE'`);
  console.log(`db/schema.sql applied. ${rows[0].n} tables present.`);
} finally { await client.end(); }
