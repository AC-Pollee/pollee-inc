// One pass of the node protocol: pull and check records from every known peer, then exit.
//   npm run sync
import { migrate, pool } from './db.js';
import { config } from './config.js';
import { syncOnce } from './network.js';

await migrate();
if (!config.peers.length) console.log('No peers set. Put peer URLs in PEERS to sync with them.');
const summary = await syncOnce();
console.log(`Peers reached: ${summary.peers}. Records mirrored: ${summary.mirrored}. Attestations collected: ${summary.attestations}.`);
for (const e of summary.errors) console.log(`  could not reach ${e}`);
await pool.end();
