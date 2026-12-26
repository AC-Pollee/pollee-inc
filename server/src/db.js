import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
});

export const query = (text, params) => pool.query(text, params);
export const one = async (text, params) => (await pool.query(text, params)).rows[0] || null;

export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate() {
  const dir = new URL('../migrations/', import.meta.url);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  await transaction(async (db) => {
    await db.query('select pg_advisory_xact_lock(7065531)');
    await db.query('create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await db.query('select name from migrations')).rows.map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      await db.query(await readFile(new URL(file, dir), 'utf8'));
      await db.query('insert into migrations (name) values ($1)', [file]);
    }
  });
}
