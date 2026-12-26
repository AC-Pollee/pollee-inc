// Recount a closed poll on any device, trusting nothing but the signed record.
// Give one or more node addresses (comma-separated): the first that serves a verified
// record wins, so the check still works when a node — even the poll's own — is down.
//
//   node core/verify-poll.js <node[,node2,...]> <poll id> [expected public key]
import { verifyLedger } from './ledger.js';

const [arg, poll, expected] = process.argv.slice(2);
if (!arg || !poll) { console.error('Usage: verify-poll <node[,node2,...]> <poll id> [public key]'); process.exit(2); }
const bases = arg.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);

for (const base of bases) {
  try {
    const res = await fetch(`${base}/api/ledger/${poll}`);
    const data = await res.json();
    if (!res.ok) { console.error(`${base}: ${data.error || res.status}`); continue; }
    if (expected && expected !== data.public_key) { console.error(`${base}: signs with a different key from the one you expected`); continue; }
    const result = await verifyLedger(data.entries, data.public_key, poll);
    if (!result.closed) { console.error(`${base}: record has no closing entry, so votes may be missing`); continue; }
    console.log(JSON.stringify({ verified: true, node: base, signed_by: data.public_key, ...result }, null, 2));
    if (!expected) console.log('Compare signed_by with the key the constituency has published. Without that, this only shows the record is consistent.');
    process.exit(0);
  } catch (error) {
    console.error(`${base}: NOT VERIFIED: ${error.message}`);
  }
}
console.error('No node served a verified record for this poll.');
process.exit(1);
