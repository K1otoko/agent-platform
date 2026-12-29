import { loadMcpConfig } from './config.js';
import { createMcpHttpApp } from './http.js';

const config = loadMcpConfig();
const instance = createMcpHttpApp({ config });

const server = instance.app.listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', service: 'mcp-server', msg: `listening on ${config.port}`, workDir: config.workDir }));
});

async function shutdown(): Promise<void> {
  server.close();
  await instance.close();
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
