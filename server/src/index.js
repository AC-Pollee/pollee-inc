import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { app } from './app.js';
import { config } from './config.js';
import { migrate, pool } from './db.js';

await migrate();

// One process serves the app and its API, so it can run on any single machine.
app.use('/assets/*', serveStatic({ root: './dist', onFound: (_p, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable') }));
app.use('*', serveStatic({ root: './dist' }));
app.get('*', serveStatic({ path: './dist/index.html' }));

import { syncOnce } from './network.js';

// If peers and a sync interval are set, keep the network up to date in the background.
if (config.syncMinutes > 0) {
  const tick = () => syncOnce().catch((error) => console.error('sync failed:', error.message));
  setTimeout(tick, 10000).unref();
  setInterval(tick, config.syncMinutes * 60000).unref();
}

const server = serve({ fetch: app.fetch, port: config.port }, ({ port }) => console.log(`Pollee is running on http://localhost:${port}`));
const stop = () => server.close(() => pool.end());
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
