// Run inside the orchestrator container; the token is read from the container environment.
// docker compose --env-file .env -f deploy/docker-compose.core.yml exec -T orchestrator \
//   node --input-type=module < scripts/verify-orchestrator.mjs
const response = await fetch('http://127.0.0.1:3000/internal/health', {
  headers: { 'x-internal-token': process.env.INTERNAL_TOKEN ?? '' },
});
const text = await response.text();
console.log(text);
if (!response.ok) process.exit(1);
let payload;
try {
  payload = JSON.parse(text);
} catch {
  process.exit(1);
}
if (payload?.data?.ok !== true || payload?.data?.probes?.mcp !== 'ok') process.exit(1);
