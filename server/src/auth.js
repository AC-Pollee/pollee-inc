import { createHash, createHmac, randomInt, scrypt, timingSafeEqual, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { config, newToken } from './config.js';
import { one, query, transaction } from './db.js';
import { fail } from './errors.js';
import { sendMail } from './mail.js';

const scryptAsync = promisify(scrypt);
const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const SESSION_DAYS = 30;
const CODE_MINUTES = 15;
const MAX_CODE_ATTEMPTS = 5;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const codeHash = (userId, purpose, code) => createHmac('sha256', config.codeSecret).update(`${userId}|${purpose}|${code}`).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scryptAsync(password, salt, 32, COST)).toString('base64')}`;
}
async function checkPassword(password, stored) {
  const [, salt, hash] = stored.split('$');
  return timingSafeEqual(await scryptAsync(password, Buffer.from(salt, 'base64'), 32, COST), Buffer.from(hash, 'base64'));
}
const decoy = await hashPassword(newToken()); // keeps timing equal for unknown emails

const normalEmail = (value) => {
  const email = String(value || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) fail(400, 'Enter a valid email address');
  return email;
};
const goodPassword = (value) => {
  if (typeof value !== 'string' || value.length < 10) fail(400, 'Use a password of at least 10 characters');
  if (value.length > 200) fail(400, 'That password is too long');
  return value;
};

// Simple in-memory limiter. Enough for one server; move to the database if there are several.
const hits = new Map();
export function limit(key, max, minutes) {
  const now = Date.now();
  if (hits.size > 10000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  const entry = hits.get(key);
  if (!entry || entry.until < now) return void hits.set(key, { count: 1, until: now + minutes * 60000 });
  if (++entry.count > max) fail(429, 'Too many attempts. Wait a few minutes and try again.');
}
export const resetLimits = () => hits.clear();

async function saveCode(userId, purpose, code, minutes, passwordHash = null) {
  await query(
    `insert into email_codes (user_id, purpose, code_hash, password_hash, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(mins => $5))
     on conflict (user_id, purpose) do update
       set code_hash = excluded.code_hash, password_hash = coalesce(excluded.password_hash, email_codes.password_hash),
           attempts = 0, expires_at = excluded.expires_at`,
    [userId, purpose, codeHash(userId, purpose, code), passwordHash, minutes]);
}

export async function sendCode(user, purpose, passwordHash) {
  limit(`mail:${user.id}`, 6, 15);
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  await saveCode(user.id, purpose, code, CODE_MINUTES, passwordHash);
  const why = purpose === 'signup' ? 'finish creating your Pollee account' : 'confirm your Pollee membership';
  await sendMail({
    to: user.email, subject: `Your Pollee code: ${code}`,
    text: `Your code to ${why} is ${code}.\n\nIt works for ${CODE_MINUTES} minutes. If you did not ask for it, ignore this email.`,
  });
}

// Counts the attempt before checking, so parallel guesses cannot slip past the limit.
export async function useCode(userId, purpose, code, check) {
  const row = await one(
    `update email_codes set attempts = attempts + 1 where user_id = $1 and purpose = $2 and expires_at > now() returning *`, [userId, purpose]);
  if (!row || row.attempts > MAX_CODE_ATTEMPTS) fail(400, 'That code has expired. Ask for a new one.');
  if (!same(row.code_hash, codeHash(userId, purpose, String(code || '').trim()))) fail(400, 'That code does not match. Try again.');
  if (check && !(await check(row))) fail(400, 'That code does not match. Try again.');
  const used = await one('delete from email_codes where user_id = $1 and purpose = $2 and code_hash = $3 returning *', [userId, purpose, row.code_hash]);
  if (!used) fail(400, 'That code has already been used.');
  return used;
}

export async function register({ email, password }) {
  const address = normalEmail(email);
  const passwordHash = await hashPassword(goodPassword(password));
  const user = await one(
    `insert into users (email) values ($1) on conflict (email) do update set email = excluded.email returning *`, [address]);
  if (user.email_verified_at) {
    // Same answer either way, so the form does not reveal who is a member.
    limit(`mail:${user.id}`, 6, 15);
    await sendMail({ to: address, subject: 'You already have a Pollee account',
      text: `Someone tried to register with this email, but you already have an account.\n\nSign in: ${config.appUrl}/login\nForgot your password: ${config.appUrl}/forgot-password` });
  } else {
    await sendCode(user, 'signup', passwordHash);
  }
}

export async function resendSignupCode(email) {
  const user = await one('select * from users where email = $1 and email_verified_at is null', [normalEmail(email)]);
  if (user && await one(`select 1 from email_codes where user_id = $1 and purpose = 'signup'`, [user.id])) await sendCode(user, 'signup');
}

// The password must match the one the code was issued for. Otherwise a stranger could
// register someone else's address and have the owner activate the stranger's password.
export async function verifySignup({ email, otpCode, password }) {
  const user = await one('select * from users where email = $1 and email_verified_at is null', [normalEmail(email)]);
  if (!user) fail(400, 'That code does not match. Try again.');
  const used = await useCode(user.id, 'signup', otpCode, (row) => row.password_hash && checkPassword(String(password || ''), row.password_hash));
  await query('update users set email_verified_at = now(), password_hash = $2 where id = $1', [user.id, used.password_hash]);
  return createSession(user.id);
}

export async function login({ email, password }) {
  const address = normalEmail(email);
  limit(`login:${address}`, 10, 15);
  const user = await one('select * from users where email = $1', [address]);
  const ok = await checkPassword(String(password || '').slice(0, 200), user?.password_hash || decoy);
  if (!ok || !user?.password_hash || !user.email_verified_at) fail(401, 'Email or password is incorrect');
  hits.delete(`login:${address}`);
  return createSession(user.id);
}

export async function createSession(userId) {
  const token = newToken();
  await query('delete from sessions where expires_at < now()');
  await query(`insert into sessions values ($1, $2, now() + make_interval(days => $3))`, [sha256(token), userId, SESSION_DAYS]);
  return { token, maxAge: SESSION_DAYS * 86400 };
}

export const sessionUser = (token) => token
  ? one(`select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()`, [sha256(token)])
  : null;
export const endSession = (token) => token && query('delete from sessions where token_hash = $1', [sha256(token)]);

export async function requestReset(email) {
  const user = await one('select * from users where email = $1 and email_verified_at is not null', [normalEmail(email)]);
  if (!user) return;
  limit(`mail:${user.id}`, 6, 15);
  const token = newToken();
  await saveCode(user.id, 'reset', token, 60);
  await sendMail({ to: user.email, subject: 'Reset your Pollee password',
    text: `Choose a new password here:\n${config.appUrl}/reset-password?token=${user.id}.${token}\n\nThe link works for one hour. If you did not ask for it, ignore this email.` });
}

export async function resetPassword({ resetToken, newPassword }) {
  const [userId, token] = String(resetToken || '').split('.');
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(userId) || !token) fail(400, 'That reset link is not valid. Ask for a new one.');
  const hash = await hashPassword(goodPassword(newPassword));
  await useCode(userId, 'reset', token);
  await transaction(async (db) => {
    await db.query('update users set password_hash = $2 where id = $1', [userId, hash]);
    await db.query('delete from sessions where user_id = $1', [userId]); // sign out everywhere
  });
}
