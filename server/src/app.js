import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { secureHeaders } from 'hono/secure-headers';
import { conflictScan, translate } from './ai.js';
import * as auth from './auth.js';
import { budgetCycle, pollBudget } from './budgets.js';
import * as community from './community.js';
import { config, isProduction } from './config.js';
import { one, query, transaction } from './db.js';
import { HttpError, fail } from './errors.js';
import * as files from './files.js';
import * as google from './google.js';
import * as network from './network.js';
import * as records from './records.js';
import * as users from './users.js';
import * as votes from './votes.js';

const COOKIE = 'pollee_session';
export const app = new Hono();

app.use(secureHeaders({ xFrameOptions: false })); // /embed is meant to be framed by other sites
app.use('/api/*', (c, next) => bodyLimit({ maxSize: c.req.path === '/api/files' ? files.MAX_UPLOAD : 1024 * 1024 })(c, next));
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (c.req.method !== 'GET') {
    // The session is a cookie, so refuse changes sent from any other website.
    const origin = c.req.header('origin');
    if (origin && origin !== config.appUrl && new URL(origin).host !== c.req.header('host')) fail(403, 'Request refused');
    // Both forms make a browser ask permission first, which other sites do not get.
    const allowed = c.req.path === '/api/files' ? c.req.header('x-pollee-upload') : c.req.header('content-type')?.startsWith('application/json');
    if (!allowed) fail(415, 'Request not accepted');
  }
  c.set('user', await users.withRoles(await auth.sessionUser(getCookie(c, COOKIE))));
  await next();
});

app.onError((error, c) => {
  if (error instanceof HttpError) return c.json({ error: error.message }, error.status);
  if (typeof error.getResponse === 'function') return c.json({ error: 'Request not accepted' }, error.status);
  console.error(error);
  return c.json({ error: 'Something went wrong. Please try again.' }, 500);
});

const body = async (c) => {
  const data = await c.req.json().catch(() => fail(400, 'That request could not be read'));
  return data && typeof data === 'object' ? data : fail(400, 'That request could not be read');
};
const member = (c) => c.get('user') || fail(401, 'Please sign in');
const signIn = (c, session) => {
  setCookie(c, COOKIE, session.token, { httpOnly: true, sameSite: 'Lax', secure: isProduction, path: '/', maxAge: session.maxAge });
  return c.json({ ok: true });
};

app.get('/api/health', async (c) => { await query('select 1'); return c.json({ ok: true }); });

// Sign-in
app.post('/api/auth/register', async (c) => { await auth.register(await body(c)); return c.json({ ok: true }); });
app.post('/api/auth/resend', async (c) => { await auth.resendSignupCode((await body(c)).email); return c.json({ ok: true }); });
app.post('/api/auth/verify', async (c) => signIn(c, await auth.verifySignup(await body(c))));
app.post('/api/auth/login', async (c) => signIn(c, await auth.login(await body(c))));
app.post('/api/auth/logout', async (c) => {
  await auth.endSession(getCookie(c, COOKIE));
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});
app.post('/api/auth/forgot', async (c) => { await auth.requestReset((await body(c)).email); return c.json({ ok: true }); });
app.post('/api/auth/reset', async (c) => { await auth.resetPassword(await body(c)); return c.json({ ok: true }); });
app.get('/api/auth/google', (c) => {
  const { url, attempt } = google.begin(c.req.query('returnTo'));
  setCookie(c, 'pollee_google', JSON.stringify(attempt), { httpOnly: true, sameSite: 'Lax', secure: isProduction, path: '/api/auth/google', maxAge: 600 });
  return c.redirect(url);
});
app.get('/api/auth/google/callback', async (c) => {
  try {
    const attempt = JSON.parse(getCookie(c, 'pollee_google') || 'null');
    deleteCookie(c, 'pollee_google', { path: '/api/auth/google' });
    signIn(c, await google.finish(attempt, c.req.query()));
    return c.redirect(google.safePath(attempt.returnTo));
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    return c.redirect('/login?error=google');
  }
});
app.get('/api/config', (c) => c.json({ google: !!config.google, comment_sharing: config.commentSharing, ai: !!config.ai }));
app.get('/api/me', (c) => c.json(users.toSelf(member(c))));
app.patch('/api/me', async (c) => c.json(users.toSelf(await users.updateSelf(member(c), await body(c)))));

// Files
app.post('/api/files', async (c) => c.json({ file_uri: await files.upload(member(c), {
  bytes: Buffer.from(await c.req.arrayBuffer()), name: c.req.query('name'), claimed: c.req.header('content-type'), isPublic: c.req.query('public') === '1' }) }));
app.get('/api/files/:id', async (c) => {
  const file = await files.open(c.get('user'), c.req.param('id'));
  c.header('Content-Type', file.content_type);
  c.header('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  c.header('Cache-Control', file.is_public ? 'public, max-age=86400' : 'private, no-store');
  c.header('Accept-Ranges', 'bytes'); // lets audio and video skip ahead
  const range = /^bytes=(\d+)-(\d*)$/.exec(c.req.header('range') || '');
  if (!range) return c.body(file.bytes);
  const [start, end] = [Number(range[1]), Math.min(range[2] ? Number(range[2]) : file.size - 1, file.size - 1)];
  if (start > end) { c.header('Content-Range', `bytes */${file.size}`); return c.body(null, 416); }
  c.header('Content-Range', `bytes ${start}-${end}/${file.size}`);
  return c.body(file.bytes.subarray(start, end + 1), 206);
});

// Votes
app.post('/api/votes', async (c) => c.json(await votes.castVote(member(c), await body(c))));
app.get('/api/votes/mine', async (c) => c.json(await votes.myVotes(member(c), c.req.query('poll_id'))));
app.get('/api/votes/tallies', async (c) => { member(c); return c.json(await votes.tallies(c.req.query('poll_id'))); });
app.get('/api/votes/report', async (c) => c.json(await votes.voteReport(member(c), c.req.query('from'), c.req.query('to'))));
app.get('/api/votes/supported', async (c) => c.json(await votes.supportedVotes(member(c))));

// For other nodes: who this one is, and its signed poll records.
app.get('/api/node', (c) => c.json({ protocol: 'pollee-ledger/1', public_key: config.nodeKeys.publicKey, url: config.publicUrl, name: config.nodeName }));
app.get('/api/net/descriptor', async (c) => c.json(await network.descriptor()));
app.get('/api/net/peers', async (c) => c.json(await network.listPeers()));
app.get('/api/net/polls', async (c) => c.json(await network.servablePolls()));
app.get('/api/net/attestations', async (c) => c.json(await network.listAttestations(c.req.query('poll'))));
app.post('/api/net/attestations', async (c) => c.json(await network.ingestAttestation(await body(c))));
app.post('/api/net/peers', async (c) => c.json(await network.ingestDescriptor(await body(c))));
app.get('/api/net/agreement/:poll', async (c) => c.json(await network.agreementFor(c.req.param('poll'))));
app.get('/api/ledger/:poll', async (c) => c.json(await network.serveLedger(votes.pollLedger, c.get('user'), c.req.param('poll'))));

// Members
app.get('/api/members', async (c) => c.json(await users.listMembers(member(c))));
app.patch('/api/members/:id', async (c) => c.json((await users.updateMember(member(c), c.req.param('id'), await body(c))).user));

// Actions
const actions = {
  'start-conversation': community.startConversation,
  listMessages: community.listMessages,
  'send-message': community.sendMessage,
  'share-to-member': community.shareComment,
  'respond-share-request': community.answerShare,
  'issue-strike': community.issueStrike,
  'revoke-strike': community.revokeStrike,
  'send-notification-email': community.emailMember,
  'manage-poll-budget': pollBudget,
  'budget-cycle': budgetCycle,
  'conflict-of-interest-scan': conflictScan,
  translate,
  async 'member-confirmation'(user, { action, code }) {
    if (action === 'send') {
      if (!user.confirmed_at) await auth.sendCode(user, 'confirm');
      return { ok: true };
    }
    if (action !== 'verify') fail(400, 'Unknown action');
    if (!user.confirmed_at) {
      await auth.useCode(user.id, 'confirm', code);
      await query(`update users set confirmed_at = now(), voter_id = coalesce(voter_id, 'V' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))) where id = $1`, [user.id]);
    }
    return { ok: true, verified: true };
  },
  async 'track-presence'(user) {
    await query('update users set last_active_at = now() where id = $1', [user.id]);
    return { active_users: (await one(`select count(*)::int as n from users where last_active_at > now() - interval '2 minutes'`)).n };
  },
  'list-users': async (user) => ({ users: await users.listMembers(user) }),
  'search-users': async (user, data) => ({ users: await users.searchMembers(user, data.query) }),
  'update-user-record': async (user, data) => ({ ok: true, ...(await users.updateMember(user, data.target_user_id, data.updates || {}, data.reason)) }),
  async 'post-comment'(user, data) {
    const content = String(data.content || '').trim();
    if (!content || content.length > 10000) fail(400, 'Write a comment first');
    const age = users.ageOf(user);
    if (!user.confirmed_at || age === null || age < 12) fail(403, 'Confirm your membership to join the discussion');
    if (!users.mayComment(user)) fail(403, 'Your part in conversations is currently suspended');
    const [poll] = await records.find(user, 'Poll', { filter: { id: data.poll_id } });
    if (!poll) fail(404, 'Poll not found');
    if (poll.discussion_status === 'archived') fail(400, 'This discussion is archived');
    const isPublic = data.author_type === 'public';
    const name = isPublic ? String(data.display_name || '').trim() : users.displayName(user);
    if (!name) fail(400, 'Enter a display name');
    const infomarian = user.infomarianIds.length > 0;
    const row = await transaction(async (db) => {
      if (data.parent_comment_id && !(await db.query(
        `select 1 from records where entity = 'Comment' and id::text = $1 and data->>'poll_id' = $2`, [data.parent_comment_id, poll.id])).rowCount) fail(400, 'That comment was not found');
      const saved = (await db.query(`insert into records (entity, created_by, data) values ('Comment', $1, $2) returning *`, [user.id, {
        poll_id: poll.id, user_name: name, user_email: user.email, content, author_type: isPublic ? 'public' : infomarian ? 'infomarian' : 'member',
        ...(isPublic ? { display_name: name } : {}), ...(data.parent_comment_id ? { parent_comment_id: data.parent_comment_id } : {}),
        responsibility_accepted: true, is_junior_member: age < 18, moderation_status: 'approved',
        is_infomarian_content: infomarian && !!data.is_infomarian_content,
      }])).rows[0];
      await users.addReputation(db, user.id, 3, 'approved_comments');
      return saved;
    });
    return { ok: true, comment: records.flatten(row) };
  },
  async 'award-poll-approval'(user, { poll_id: pollId }) {
    if (!users.isModerator(user)) fail(403, 'Moderators only');
    return transaction(async (db) => {
      const poll = (await db.query(
        `update records set data = data || '{"reputation_awarded": true}' where entity = 'Poll' and id::text = $1
            and data->>'moderation_status' = 'approved' and data->>'reputation_awarded' is distinct from 'true' returning created_by`, [pollId])).rows[0];
      if (poll?.created_by) await users.addReputation(db, poll.created_by, 10, 'approved_polls');
      return { ok: true, awarded: !!poll?.created_by };
    });
  },
};
app.post('/api/actions/:name', async (c) => {
  const user = member(c);
  const name = c.req.param('name');
  if (!Object.hasOwn(actions, name)) fail(404, 'Unknown action');
  return c.json(await actions[name](user, await body(c)));
});

// Content records
app.post('/api/records/:entity/find', async (c) => c.json(await records.find(c.get('user'), c.req.param('entity'), await body(c))));
app.post('/api/records/:entity', async (c) => {
  const data = await body(c);
  const saved = await records.create(member(c), c.req.param('entity'), Array.isArray(data) ? data : [data]);
  return c.json(Array.isArray(data) ? saved : saved[0]);
});
app.patch('/api/records/:entity/:id', async (c) => c.json(await records.update(member(c), c.req.param('entity'), c.req.param('id'), await body(c))));
app.delete('/api/records/:entity/:id', async (c) => { await records.remove(member(c), c.req.param('entity'), c.req.param('id')); return c.json({ ok: true }); });

app.all('/api/*', () => fail(404, 'Not found'));
