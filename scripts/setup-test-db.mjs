import fs from 'node:fs/promises';
import pg from 'pg';

const port = process.env.PG_TEST_PORT ?? '55432';
const admin = new pg.Client({ connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres` });
await admin.connect();
const exists = await admin.query("select 1 from pg_database where datname='agent_test'");
if (exists.rowCount === 0) await admin.query('CREATE DATABASE agent_test');
await admin.end();

const client = new pg.Client({ connectionString: `postgresql://postgres@127.0.0.1:${port}/agent_test` });
await client.connect();
await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
const sql = await fs.readFile('prisma/migrations/20261229000000_init/migration.sql', 'utf8');
await client.query(sql);
const version = await client.query('select version()');
const tables = await client.query("select count(*)::int as count from information_schema.tables where table_schema='public'");
const ext = await client.query("select extname from pg_extension where extname='pg_trgm'");
console.log(version.rows[0].version);
console.log('tables', tables.rows[0].count, 'pg_trgm', ext.rowCount);
await client.end();
