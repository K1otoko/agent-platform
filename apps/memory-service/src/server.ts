import { createDb } from '@agent-platform/db';
import { createMemoryApp } from './app.js';
import { loadMemoryConfig } from './config.js';

const config = loadMemoryConfig();
const db = createDb(config.databaseUrl);
const app = createMemoryApp({ db, config });

const server = app.listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', service: 'memory-service', msg: `listening on ${config.port}` }));
});

async function shutdown(): Promise<void> {
  server.close();
  await db.$disconnect();
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
