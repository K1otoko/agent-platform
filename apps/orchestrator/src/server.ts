import { createDb } from '@agent-platform/db';
import { loadOrchestratorConfig } from './config.js';
import { createOrchestrator } from './app.js';

const config = loadOrchestratorConfig();
const db = createDb(config.databaseUrl);
const instance = createOrchestrator({ db, config });

const server = instance.app.listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', service: 'orchestrator', msg: `listening on ${config.port}`, queueDriver: config.queueDriver }));
});

async function shutdown(): Promise<void> {
  server.close();
  await instance.close();
  await db.$disconnect();
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
