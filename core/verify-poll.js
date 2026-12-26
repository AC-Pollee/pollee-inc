// Recount a closed poll on any device, trusting nothing but the signed record.
// Usage: node core/verify-poll.js https://a-pollee-node.example <poll id> [expected public key]
import { verifyLedger } from './ledger.js';

const [base, poll, expected] = process.argv.slice(2);
if (!base || !poll) { console.error('Usage: verify-poll <node address> <poll id> [public key]'); process.exit(2); }
const response = await fetch(`${base.replace(/\/$/, '')}/api/ledger/${poll}`);
const data = await response.json();
if (!response.ok) { console.error(data.error); process.exit(1); }
if (expected && expected !== data.public_key) { console.error('That node signs with a different key from the one you expected.'); process.exit(1); }
try {
  const result = await verifyLedger(data.entries, data.public_key, poll);
  if (!result.closed) throw new Error('the record has no closing entry, so votes may be missing');
  console.log(JSON.stringify({ verified: true, signed_by: data.public_key, ...result }, null, 2));
  if (!expected) console.log('Compare signed_by with the key the constituency has published. Without that, this only shows the record is consistent.');
} catch (error) {
  console.error(`NOT VERIFIED: ${error.message}`);
  process.exit(1);
}
