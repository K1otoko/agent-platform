import fs from 'node:fs/promises';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';
import { TEST_DATABASE_URL } from './helpers/db.js';

export default async function setup(): Promise<() => Promise<void>> {
  if (process.env.TEST_DATABASE_URL !== undefined && process.env.TEST_DATABASE_URL.trim() !== '') {
    // External PostgreSQL (for example a Docker service or the local test cluster) is already running.
    return async () => undefined;
  }
  const dataDir = path.resolve('.tmp', 'pgdata-test');
  await fs.rm(dataDir, { recursive: true, force: true });
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'password',
    port: 55432,
    persistent: false,
    autoRehydrateSymlinks: true,
    onLog: () => undefined,
    onError: (error) => {
      const text = error instanceof Error ? error.message : String(error);
      if (!text.includes('already exists')) process.stderr.write(`[embedded-postgres] ${text}\n`);
    },
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('agent_test');
  const client = new Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    const migrationsDir = path.resolve('prisma', 'migrations');
    const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
    const migrations = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const migration of migrations) {
      const sql = await fs.readFile(path.join(migrationsDir, migration, 'migration.sql'), 'utf8');
      await client.query(sql);
    }
  } finally {
    await client.end();
  }
  return async () => {
    await pg.stop();
    await fs.rm(dataDir, { recursive: true, force: true });
  };
}
