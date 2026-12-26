import { randomBytes } from 'node:crypto';

const env = process.env;
export const isProduction = env.NODE_ENV === 'production';

function secret(name) {
  if (env[name]) {
    if (env[name].length < 32) throw new Error(`${name} must be at least 32 characters`);
    return env[name];
  }
  if (isProduction) throw new Error(`${name} is required in production`);
  // A fixed development value keeps local test votes readable between restarts.
  return `development-only-${name}-do-not-use-with-real-members`;
}

// This node's signing identity. `npm run node:keys` makes a pair.
const DEV_KEYS = { // for local test data only: this key is public
  privateKey: '302e020100300506032b657004220420405015a09a15dc34b66a8f23c27f05ea37b4131464f773f65fda33119a77a19a',
  publicKey: '74405c332a490cc414fb468de69f9508ffdfb85d7f4b1dc91254b9f0b048f4f3',
};
if (isProduction && !(env.NODE_PRIVATE_KEY && env.NODE_PUBLIC_KEY)) throw new Error('NODE_PRIVATE_KEY and NODE_PUBLIC_KEY are required in production');

export const config = {
  nodeKeys: env.NODE_PRIVATE_KEY ? { privateKey: env.NODE_PRIVATE_KEY, publicKey: env.NODE_PUBLIC_KEY } : DEV_KEYS,
  port: Number(env.PORT || 8787),
  databaseUrl: env.DATABASE_URL || 'postgres://pollee:pollee@localhost:5432/pollee',
  databaseSsl: env.DATABASE_SSL === 'true',
  appUrl: (env.APP_URL || 'http://localhost:5173').replace(/\/$/, ''),
  codeSecret: secret('CODE_SECRET'),
  ballotSecret: secret('BALLOT_SECRET'),
  smtpUrl: env.SMTP_URL || '',
  boardEmail: (env.BOARD_EMAIL || '').toLowerCase(),
  commentSharing: env.COMMENT_SHARING === 'true',
  google: env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET } : null,
  // AI_API_KEY alone uses Claude. AI_URL points at any chat-completions server, including one on your own hardware.
  ai: env.AI_API_KEY || env.AI_URL ? {
    provider: env.AI_URL ? 'compatible' : 'claude', url: (env.AI_URL || '').replace(/\/$/, ''), key: env.AI_API_KEY || '',
    model: env.AI_MODEL || (env.AI_URL ? '' : 'claude-haiku-5-5'),
  } : null,
  // Node protocol (see docs/05-distribution.md). publicUrl is where other nodes reach this one.
  publicUrl: (env.PUBLIC_URL || env.APP_URL || 'http://localhost:8787').replace(/\/$/, ''),
  nodeName: env.NODE_NAME || '',
  peers: (env.PEERS || '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  syncMinutes: Number(env.SYNC_MINUTES) || 0, // 0 = do not sync on a timer
  mailFrom: env.MAIL_FROM || 'Pollee <no-reply@localhost>',
};

if (isProduction && !config.smtpUrl) throw new Error('SMTP_URL is required in production: members confirm by email');
if (isProduction && !env.APP_URL) throw new Error('APP_URL is required in production');

if (config.ai && !config.ai.model) throw new Error('AI_MODEL is required with AI_URL');

export const newToken = () => randomBytes(32).toString('base64url');
