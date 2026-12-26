// Usage: npm run make-admin -- someone@example.org
import { one, pool } from './db.js';

const email = String(process.argv[2] || '').trim().toLowerCase();
const row = await one(`update users set user_role = 'admin' where email = $1 and email_verified_at is not null returning email`, [email]);
console.log(row ? `${row.email} is now an administrator.` : 'No confirmed account with that email. Register it in the app first.');
process.exitCode = row ? 0 : 1;
await pool.end();
