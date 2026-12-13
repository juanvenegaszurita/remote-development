import { createHealthServer } from './health.js';

const port = Number(process.env['PORT'] ?? 3000);
const server = createHealthServer();

server.listen(port, '0.0.0.0', () => {
  console.log(`devpod server listening on :${port}`);
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
