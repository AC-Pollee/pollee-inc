import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pollee:pollee@localhost:5432/pollee_test';
if (!/test/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Tests erase their database, so its name must contain "test"');

const { migrate, pool, query, one } = await import('../src/db.js');
const { app } = await import('../src/app.js');
const { outbox } = await import('../src/mail.js');
const { resetLimits } = await import('../src/auth.js');
const { tally, verifyLedger } = await import('../../core/ledger.js');

before(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await migrate();
});
beforeEach(() => { resetLimits(); outbox.length = 0; });
after(() => pool.end());

const PASSWORD = 'correct horse battery';
let count = 0;

function visitor() {
  let cookie = '';
  const call = async (method, path, data, headers = {}) => {
    const res = await app.request(`/api${path}`, {
      method, body: data === undefined ? undefined : JSON.stringify(data),
      headers: { cookie, ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...headers },
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json(), headers: res.headers };
  };
  return {
    call, get: (p) => call('GET', p), post: (p, d = {}) => call('POST', p, d), patch: (p, d) => call('PATCH', p, d), del: (p) => call('DELETE', p, {}),
    find: async (entity, filter = {}) => (await call('POST', `/records/${entity}/find`, { filter })).data,
  };
}
const codeFor = (email) => outbox.findLast((m) => m.to === email).subject.match(/\d{6}/)[0];

async function member({ dob = '1980-05-01', role, confirm = true, first = 'Test' } = {}) {
  resetLimits();
  const v = visitor();
  v.email = `member${++count}@example.org`;
  assert.equal((await v.post('/auth/register', { email: v.email, password: PASSWORD })).status, 200);
  assert.equal((await v.post('/auth/verify', { email: v.email, password: PASSWORD, otpCode: codeFor(v.email) })).status, 200);
  await v.patch('/me', { first_name: first, last_name: `Person${count}`, date_of_birth: dob });
  if (confirm) {
    await v.post('/actions/member-confirmation', { action: 'send' });
    assert.equal((await v.post('/actions/member-confirmation', { action: 'verify', code: codeFor(v.email) })).status, 200);
  }
  if (role) await query('update users set user_role = $2 where email = $1', [v.email, role]);
  v.id = (await v.get('/me')).data.id;
  return v;
}
const OPTIONS = [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }, { id: 'rts', label: 'RTS' }];
async function openPoll(admin, extra = {}) {
  const made = await admin.post('/records/Poll', { title: 'Repair the hall roof?', options: OPTIONS, end_date: new Date(Date.now() + 864e5).toISOString() });
  assert.equal(made.status, 200);
  return (await admin.patch(`/records/Poll/${made.data.id}`, { moderation_status: 'approved', ...extra })).data;
}
const vote = (who, poll, option, delegations = []) => who.post('/votes', { poll_id: poll.id, poll_item_id: option, delegation_ids: delegations });
const totals = async (who, poll) => (await who.get(`/votes/tallies?poll_id=${poll.id}`)).data[poll.id];
async function delegate(from, to, extra = {}) {
  const d = (await from.post('/records/Delegation', { delegate_user_id: to.id, delegation_type: 'open', ...extra })).data;
  assert.equal(d.status, 'pending');
  assert.equal((await to.patch(`/records/Delegation/${d.id}`, { status: 'verified' })).status, 200);
  return d.id;
}

test('sign-up needs the emailed code and the password it was issued for', async () => {
  const v = visitor();
  const email = 'fresh@example.org';
  await v.post('/auth/register', { email, password: PASSWORD });
  assert.equal((await v.post('/auth/login', { email, password: PASSWORD })).status, 401);
  assert.equal((await v.post('/auth/verify', { email, password: 'someone elses choice', otpCode: codeFor(email) })).status, 400);
  const ok = await v.post('/auth/verify', { email, password: PASSWORD, otpCode: codeFor(email) });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly/);
  assert.equal((await v.get('/me')).data.email, email);
  await v.post('/auth/logout');
  assert.equal((await v.get('/me')).status, 401);
});

test('a code stops working after five wrong guesses', async () => {
  const v = visitor();
  const email = 'guess@example.org';
  await v.post('/auth/register', { email, password: PASSWORD });
  const right = codeFor(email);
  const wrong = right === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await v.post('/auth/verify', { email, password: PASSWORD, otpCode: wrong })).status, 400);
  assert.equal((await v.post('/auth/verify', { email, password: PASSWORD, otpCode: right })).status, 400);
});

test('password reset works once and signs out other devices', async () => {
  const m = await member();
  await m.post('/auth/forgot', { email: m.email });
  const resetToken = outbox.at(-1).text.match(/token=(\S+)/)[1];
  assert.equal((await visitor().post('/auth/reset', { resetToken, newPassword: 'a brand new password' })).status, 200);
  assert.equal((await m.get('/me')).status, 401);
  assert.equal((await visitor().post('/auth/reset', { resetToken, newPassword: 'yet another password' })).status, 400);
  assert.equal((await m.post('/auth/login', { email: m.email, password: 'a brand new password' })).status, 200);
});

test('members cannot promote or validate themselves', async () => {
  const m = await member({ confirm: false });
  await m.patch('/me', { user_role: 'admin', account_validated: true, voter_id: 'V1', reputation_score: 999 });
  const me = (await m.get('/me')).data;
  assert.deepEqual([me.user_role, me.account_validated, me.voter_id, me.reputation_score], ['voter', false, null, 100]);
  assert.equal((await m.get('/members')).status, 403);
  assert.equal((await m.post('/records/Infomarian', { user_email: m.email, infomarian_id: 'I1' })).status, 403);
  assert.equal((await m.post('/records/Franchise', { owner_email: m.email })).status, 403);
  assert.equal((await m.post('/records/Vote/find', {})).status, 404);
});

test('only confirmed adults can vote, and only on open polls', async () => {
  const admin = await member({ role: 'admin' });
  const poll = await openPoll(admin);
  assert.equal((await vote(visitor(), poll, '1')).status, 401);
  assert.equal((await vote(await member({ confirm: false }), poll, '1')).status, 403);
  assert.equal((await vote(await member({ dob: '2012-01-01' }), poll, '1')).status, 403);
  assert.equal((await vote(admin, poll, 'nonsense')).status, 400);
  await admin.patch(`/records/Poll/${poll.id}`, { status: 'closed' });
  assert.equal((await vote(admin, poll, '1')).status, 400);
});

test('a changed vote is counted once', async () => {
  const admin = await member({ role: 'admin' });
  const m = await member();
  const poll = await openPoll(admin);
  assert.equal((await vote(m, poll, '1')).data.is_vote_change, false);
  assert.equal((await vote(m, poll, '2')).data.is_vote_change, true);
  assert.deepEqual(await totals(m, poll), { total: 1, options: { 2: 1 } });
  const mine = (await m.get(`/votes/mine?poll_id=${poll.id}`)).data;
  assert.deepEqual(mine.map((v) => [v.option_label, v.counted]), [['No', true], ['Yes', false]]);
});

test('ten simultaneous votes from one member still count once', async () => {
  const admin = await member({ role: 'admin' });
  const m = await member();
  const poll = await openPoll(admin);
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => vote(m, poll, i % 2 ? '1' : '2')));
  assert.ok(all.every((r) => r.status === 200));
  assert.equal((await totals(m, poll)).total, 1);
});

test('the vote tables hold nothing that names a member', async () => {
  const admin = await member({ role: 'admin' });
  const m = await member({ first: 'Rosalind' });
  const poll = await openPoll(admin);
  await vote(m, poll, '1');
  const me = (await m.get('/me')).data;
  const stored = JSON.stringify((await query('select b.*, l.body from ballots b join ledger l using (poll_id) where poll_id = $1', [poll.id])).rows);
  for (const secret of [me.id, me.email, me.voter_id, 'Rosalind', me.last_name]) assert.ok(!stored.includes(secret), secret);
  // Nor can an administrator ask the app for it.
  assert.equal((await admin.get(`/votes/mine?poll_id=${poll.id}`)).data.length, 0);
});

test('the database refuses edits, deletions and second counted ballots', async () => {
  const admin = await member({ role: 'admin' });
  const poll = await openPoll(admin);
  await vote(admin, poll, '1');
  await assert.rejects(query(`update ballots set option_id = '2' where poll_id = $1`, [poll.id]), /append-only/);
  await assert.rejects(query('delete from ballots where poll_id = $1', [poll.id]), /append-only/);
  await assert.rejects(query(`update ledger set hash = 'x' where poll_id = $1`, [poll.id]), /append-only/);
  await assert.rejects(query(`insert into ballots (poll_id, voter_key, cast_by_key, cast_id, option_id, account_binding, cast_at)
    select poll_id, voter_key, cast_by_key, cast_id, option_id, account_binding, cast_at from ballots where poll_id = $1`, [poll.id]), /one_counted_ballot/);
});

test('delegated votes: one per person, and voting yourself always wins', async () => {
  const admin = await member({ role: 'admin' });
  const [a, b, c] = [await member(), await member(), await member()];
  const poll = await openPoll(admin);
  const fromA = await delegate(a, c);
  const fromB = await delegate(b, c);
  // The same delegation sent many times is still one vote.
  assert.equal((await vote(c, poll, '1', [fromA, fromA, fromA, fromB])).data.delegated_votes_count, 3);
  assert.deepEqual(await totals(c, poll), { total: 3, options: { 1: 3 } });
  await vote(a, poll, '2');
  assert.deepEqual(await totals(c, poll), { total: 3, options: { 1: 2, 2: 1 } });
  const again = (await vote(c, poll, 'rts', [fromA, fromB])).data;
  assert.deepEqual([again.delegated_votes_count, again.delegations_not_carried], [2, 1]);
  assert.deepEqual(await totals(c, poll), { total: 3, options: { 2: 1, rts: 2 } });
});

test('nobody can invent, or accept on another person\'s behalf, a delegation', async () => {
  const [a, b] = [await member(), await member()];
  const d = (await b.post('/records/Delegation', { delegator_user_id: a.id, delegate_user_id: a.id, status: 'verified' })).data;
  assert.equal(d.delegator_user_id, b.id);
  assert.equal(d.status, 'pending');
  assert.equal((await b.patch(`/records/Delegation/${d.id}`, { status: 'verified' })).status, 403);
  assert.equal((await (await member()).find('Delegation')).length, 0);
});

test('a question is fixed once voting starts, and a voted poll cannot be deleted', async () => {
  const admin = await member({ role: 'admin' });
  const poll = await openPoll(admin);
  const swapped = [{ id: '1', label: 'No' }, { id: '2', label: 'Yes' }, OPTIONS[2]];
  assert.equal((await admin.patch(`/records/Poll/${poll.id}`, { title: 'Repair the whole roof?' })).status, 200);
  await vote(admin, poll, '1');
  assert.equal((await admin.patch(`/records/Poll/${poll.id}`, { options: swapped })).status, 409);
  assert.equal((await admin.patch(`/records/Poll/${poll.id}`, { title: 'Demolish the hall?' })).status, 409);
  assert.equal((await admin.patch(`/records/Poll/${poll.id}`, { description: 'More detail', options: OPTIONS })).status, 200);
  assert.equal((await admin.del(`/records/Poll/${poll.id}`)).status, 409);
});

test('drafts, approval and private details stay with the right people', async () => {
  const admin = await member({ role: 'admin' });
  const m = await member();
  const hall = (await admin.post('/records/Franchise', { franchise_name: 'Hall', owner_email: m.email, status: 'active', yes_account_number: '111' })).data;
  const draft = (await m.post('/records/Poll', { title: 'Draft?', options: OPTIONS, franchise_id: hall.id, moderation_status: 'draft' })).data;
  const other = await member();
  assert.equal((await other.post('/records/Poll', { title: 'x', options: OPTIONS })).status, 403);
  assert.equal((await other.find('Poll', { id: draft.id })).length, 0);
  assert.equal((await other.find('Franchise', { id: hall.id }))[0].yes_account_number, undefined);
  assert.equal((await m.patch(`/records/Poll/${draft.id}`, { moderation_status: 'approved' })).status, 403);
  const poll = await openPoll(admin);
  await m.post('/actions/post-comment', { poll_id: poll.id, content: 'I support this' });
  assert.equal((await other.find('Comment', { poll_id: poll.id }))[0].user_email, undefined);
  const found = (await other.post('/actions/search-users', { query: 'Person' })).data.users;
  assert.ok(found.length && found.every((u) => !('email' in u) && !('date_of_birth' in u)));
  assert.ok((await visitor().find('Poll')).every((p) => p.moderation_status === 'approved'));
});

test('requests from other websites are refused', async () => {
  const m = await member();
  assert.equal((await m.call('PATCH', '/me', { first_name: 'X' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await m.call('POST', '/auth/logout', {}, { 'content-type': 'text/plain' })).status, 415);
});

test('another node can recount a closed poll from its signed record alone', async () => {
  const admin = await member({ role: 'admin' });
  const people = [];
  for (let i = 0; i < 6; i++) people.push(await member());
  const poll = await openPoll(admin);
  const held = [await delegate(people[0], people[5]), await delegate(people[1], people[5])];
  // A long, mixed run of votes, changes and delegated votes.
  const picks = ['1', '2', 'rts'];
  for (let i = 0; i < 40; i++) await vote(people[(i * 7) % 6], poll, picks[(i * 5) % 3], (i * 7) % 6 === 5 ? held.slice(i % 3) : []);
  assert.equal((await visitor().get(`/ledger/${poll.id}`)).status, 403);
  await admin.patch(`/records/Poll/${poll.id}`, { status: 'closed' });

  const { data } = await visitor().get(`/ledger/${poll.id}`);
  const recount = await verifyLedger(data.entries, data.public_key, poll.id);
  const server = await totals(admin, poll);
  assert.equal(recount.closed, true);
  assert.equal((await verifyLedger(data.entries.slice(0, -5), data.public_key, poll.id)).closed, false);
  await admin.patch(`/records/Poll/${poll.id}`, { status: 'active' });
  assert.equal((await vote(admin, poll, '1')).status, 400);
  assert.equal(recount.total, server.total);
  for (const id of picks) assert.equal(recount.options[id], server.options[id] || 0);

  const tamper = (change) => { const copy = structuredClone(data.entries); change(copy); return verifyLedger(copy, data.public_key, poll.id); };
  await assert.rejects(tamper((e) => { e[3].body.option = e[3].body.option === '1' ? '2' : '1'; }), /altered/);
  await assert.rejects(tamper((e) => { e.splice(4, 1); }), /out of order/);
  await assert.rejects(tamper((e) => { e[2].signature = e[1].signature; }), /not signed/);
  assert.deepEqual(tally(null), { total: 0, options: {} });
});
