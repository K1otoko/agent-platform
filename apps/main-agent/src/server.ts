import { resolveProvider } from '@agent-platform/llm';
import { createMainApp } from './app.js';
import { loadMainConfig } from './config.js';

const config = loadMainConfig();
const provider = resolveProvider(config.modelId, process.env, 'main');
const app = createMainApp({ config, provider });

const server = app.listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', service: 'main-agent', msg: `listening on ${config.port}`, provider: provider.id }));
});

async function shutdown(): Promise<void> {
  server.close();
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
