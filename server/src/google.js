// "Continue with Google". Off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
import { createHash } from 'node:crypto';
import { createSession } from './auth.js';
import { config, newToken } from './config.js';
import { one, transaction } from './db.js';
import { fail } from './errors.js';

const redirectUri = `${config.appUrl}/api/auth/google/callback`;
export const safePath = (p) => (/^\/(?![/\\])[^\\]*$/.test(p || '') ? p : '/');

export function begin(returnTo) {
  if (!config.google) fail(404, 'Google sign-in is not set up');
  const attempt = { state: newToken(), nonce: newToken(), verifier: newToken(), returnTo: safePath(returnTo) };
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: config.google.id, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile', state: attempt.state, nonce: attempt.nonce,
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account' })}`;
  return { url, attempt };
}

export async function finish(attempt, { code, state }) {
  if (!config.google || !attempt || !code || state !== attempt.state) fail(400, 'Google sign-in did not complete');
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
    code, client_id: config.google.id, client_secret: config.google.secret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: attempt.verifier }) });
  const { id_token: idToken } = response.ok ? await response.json() : {};
  if (!idToken) fail(400, 'Google sign-in did not complete');
  // Received directly from Google over TLS, so its claims are checked but not its signature (OpenID Connect Core 3.1.3.7).
  const claims = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url'));
  if (claims.aud !== config.google.id || !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
    || claims.exp * 1000 < Date.now() || claims.nonce !== attempt.nonce || !claims.email_verified) fail(400, 'Google sign-in did not complete');
  const linked = await one('select user_id from google_accounts where subject = $1', [claims.sub]);
  if (linked) return createSession(linked.user_id);
  const email = claims.email.toLowerCase();
  const userId = await transaction(async (db) => {
    // A half-finished sign-up at this address may hold a stranger's password, so it is dropped.
    const { rows: [user] } = await db.query(
      `insert into users (email, email_verified_at, profile) values ($1, now(), $2)
       on conflict (email) do update set email_verified_at = coalesce(users.email_verified_at, now()),
         password_hash = case when users.email_verified_at is null then null else users.password_hash end returning id`,
      [email, { first_name: claims.given_name || '', last_name: claims.family_name || '' }]);
    await db.query(`delete from email_codes where user_id = $1 and purpose = 'signup'`, [user.id]);
    const { rowCount } = await db.query('insert into google_accounts values ($1, $2) on conflict do nothing', [claims.sub, user.id]);
    if (!rowCount) fail(400, 'That email is already linked to a different Google account');
    return user.id;
  });
  return createSession(userId);
}
