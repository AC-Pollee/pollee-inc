import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pollee:pollee@localhost:5432/pollee_test';
if (!/test/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Tests erase their database, so its name must contain "test"');
const { migrate, pool, query } = await import('../src/db.js');
const { importTables, parseCsv, readTables } = await import('../src/import.js');
const { tallies, myVotes, pollLedger } = await import('../src/votes.js');
const { verifyLedger } = await import('../../core/ledger.js');

beforeEach(async () => { await query('drop schema public cascade'); await query('create schema public'); await migrate(); });
after(() => pool.end());

// The exact columns of the real exports.
const POLL = 'title description options franchise_id poll_level postcodes state assigned_infomarians discussion_created_by discussion_status archived_date status moderation_status moderated_by moderation_reason moderation_date end_date reputation_awarded budget_enabled budget_status budget_envelope budget_envelope_set budget_editors budget_lines id created_date updated_date created_by_id created_by is_sample'.split(' ');
const USER = 'email full_name role status created_date updated_date avatar_url last_active_at first_name last_name date_of_birth infomarian_id franchise_id phone_number bsb account_number account_name account_validated validation_initiated validation_deposit_amount voter_id user_role language confirmation_code confirmation_verified strikes commenting_restricted suspension_end_date permanently_banned reputation_score reputation_breakdown reputation_level change_history'.split(' ');
const VOTE = 'poll_id poll_item_id option_label voter_name voter_id infomarian_id delegation_status delegated_votes_count transaction_reference transaction_amount tip_amount transaction_date transaction_description bank_name account_binding destination_account_bsb destination_account_number payment_breakdown is_vote_change status rejection_reason id created_date updated_date created_by_id created_by is_sample'.split(' ');
const id = (n) => n.toString(16).padStart(24, 'a');
const cell = (v) => { const s = v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n\t]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
const csv = (cols, rows, sep = ',') => [cols.join(sep), ...rows.map((r) => cols.map((c) => cell(r[c])).join(sep))].join('\r\n');
const at = (h) => `2026-11-02T0${h}:15:00.123000`;
const OPTIONS = [{ id: '1', label: 'Yes, "now"' }, { id: '2', label: 'No' }, { id: 'rts', label: 'RTS' }];

function sample({ sep = ',' } = {}) {
  const users = [1, 2, 3, 4].map((n) => ({ status: 'active', confirmation_code: '987654', email: `P${n}@Example.org`, full_name: `p${n}`, role: n === 1 ? 'admin' : 'user', created_date: at(0), first_name: `First${n}`, last_name: 'Last',
    date_of_birth: '1980-01-01', confirmation_verified: true, voter_id: `V${n}`, bsb: '062000', account_number: '123', strikes: n === 4 ? [{ date: at(1), reason: 'Rude' }] : [] }));
  const poll = { title: 'Fix the roof?', description: 'Line one\nline two, with a comma', options: OPTIONS, franchise_id: id(50), status: 'active', moderation_status: 'approved', budget_enabled: true,
    budget_editors: [{ email: 'p2@example.org' }], end_date: '2027-01-01T00:00:00Z', id: id(10), created_date: at(1), created_by_id: id(1), created_by: 'p1@example.org', is_sample: false };
  const vote = (n, who, option, h, extra = {}) => ({ id: id(n), poll_id: id(10), poll_item_id: option, voter_name: 'Named Person', voter_id: `V${who}`, status: 'verified', created_date: at(h), created_by_id: id(who), created_by: `p${who}@example.org`, transaction_reference: 'DEMO-1', payment_breakdown: { gst: 0.05 }, ...extra });
  return [
    { name: 'App Users.csv', text: csv(USER, users, sep) },
    { name: 'Poll_export.csv', text: `\uFEFF${csv(POLL, [poll, { ...poll, id: id(11), title: 'Sample', is_sample: true }], sep)}` },
    { name: 'Franchise.csv', text: csv(['id', 'franchise_name', 'owner_email', 'created_date'], [{ id: id(50), franchise_name: 'Hall', owner_email: 'p1@example.org', created_date: at(0) }], sep) },
    { name: 'Delegation.csv', text: csv(['id', 'delegator_user_id', 'delegate_user_id', 'delegation_type', 'status', 'created_date', 'created_by_id', 'created_by'], [{ created_by_id: id(3), created_by: 'p3@example.org', id: id(60), delegator_user_id: id(3), delegate_user_id: id(2), delegation_type: 'open', status: 'verified', created_date: at(0) }], sep) },
    { name: 'Comment.csv', text: csv(['id', 'poll_id', 'content', 'user_name', 'user_email', 'moderation_status', 'created_date'], [{ id: id(70), poll_id: id(10), content: 'Hi', user_name: 'p2@example.org', user_email: 'p2@example.org', moderation_status: 'approved', created_date: at(2) }], sep) },
    // Out of order on purpose. Member 2 votes Yes carrying 3, then changes to No. Member 4 votes twice.
    { name: 'Vote.csv', text: csv(VOTE, [
      vote(24, 2, '2', 5, { delegated_votes_count: 2 }), vote(21, 2, '1', 2, { delegated_votes_count: 2 }),
      vote(22, 4, '1', 3), vote(25, 4, '1', 6), vote(23, 1, 'rts', 4), vote(26, 1, '9', 7), vote(27, 9, '1', 7), vote(28, 1, '1', 8, { status: 'rejected' })], sep) },
  ];
}
const load = async (files) => { const read = await readTables(files); assert.deepEqual(read.problems, []); return read; };

test('a check saves nothing and reports exactly what an import then does', async () => {
  const { tables, notes } = await load(sample());
  assert.ok(notes.some((n) => /sample rows left out: 1/.test(n)));
  const checked = await importTables(tables);
  assert.equal((await query('select count(*)::int as n from users')).rows[0].n, 0);
  assert.deepEqual(await importTables(tables, { apply: true }), checked);
  assert.equal(checked.added.members, 4);
  assert.equal(checked.added['votes that count'], 4);
  assert.ok(checked.notes.includes('Changed votes now counted once: 2'));
  assert.ok(!JSON.stringify(checked).includes('Named Person'));
  await assert.rejects(importTables(tables, { apply: true }), /already has content/);
});

test('imported votes are counted once, stay secret and pass an independent recount', async () => {
  const { tables } = await load(sample({ sep: '\t' }));
  await importTables(tables, { apply: true });
  const { rows: [poll] } = await query(`select * from records where entity = 'Poll'`);
  assert.equal(poll.data.description, 'Line one\nline two, with a comma');
  const [count] = Object.values(await tallies());
  assert.deepEqual(count, { total: 4, options: { 1: 1, 2: 2, rts: 1 } });
  const user = (await query(`select * from users where email = 'p3@example.org'`)).rows[0];
  const [mine] = await myVotes(user, poll.id);
  assert.deepEqual([mine.option_label, mine.cast_by_delegate, mine.counted], ['No', true, true]);
  const stored = JSON.stringify((await query('select b.*, l.body from ballots b, ledger l')).rows);
  for (const secret of ['Named Person', 'First', id(2), user.id, 'V3']) assert.ok(!stored.includes(secret));
  await query(`update records set data = data || '{"status":"closed"}' where id = $1`, [poll.id]);
  const { entries, public_key: key } = await pollLedger(null, poll.id);
  assert.equal(entries[0].body.imported, true);
  assert.deepEqual((await verifyLedger(entries, key, poll.id)).options, count.options);
});

test('links between tables survive, and private details are left behind', async () => {
  const { tables } = await load(sample());
  await importTables(tables, { apply: true });
  const all = (await query('select * from records')).rows;
  const of = (e) => all.find((r) => r.entity === e);
  const people = (await query('select * from users order by email')).rows;
  assert.equal(of('Poll').data.franchise_id, of('Franchise').id);
  assert.equal(of('Poll').created_by, people[0].id);
  assert.equal(of('Franchise').data.owner_email, 'p1@example.org');
  assert.equal(of('Comment').data.user_email, 'p2@example.org');
  assert.deepEqual(of('Poll').data.budget_editors, [{ user_id: people[1].id, name: 'First2 Last' }]);
  assert.deepEqual([of('Comment').created_by, of('Comment').data.user_name, of('Comment').data.poll_id], [people[1].id, 'First2 Last', of('Poll').id]);
  assert.deepEqual(people.map((p) => p.user_role), ['admin', 'voter', 'voter', 'voter']);
  assert.equal(people[3].standing.strikes.length, 1);
  assert.ok(people.every((p) => p.password_hash === null && !('bsb' in p.profile) && !('account_number' in p.profile)));
  assert.ok(!JSON.stringify(people).includes('987654'));
});

test('files damaged by a spreadsheet are refused with a clear reason', async () => {
  const change = (name, from, to) => sample().map((f) => (f.name === name ? { ...f, text: f.text.replaceAll(from, to) } : f));
  assert.match((await readTables(change('Vote.csv', id(24), '6.94E+23'))).problems[0], /not an original ID/);
  assert.match((await readTables(change('Vote.csv', at(5), '2/11/2026 5:15'))).problems[0], /original date format/);
  assert.match((await readTables(sample().filter((f) => !/Users/.test(f.name)))).problems[0], /User\.csv is missing/);
  assert.match((await readTables(sample().filter((f) => !/Delegation/.test(f.name)))).problems[0], /Delegation\.csv is missing/);
  assert.throws(() => parseCsv('a,b\n"cut off'), /cut off/);
});

test('a carried vote is never guessed at', async () => {
  // Member 2 claims to have carried two votes, but only one delegation exists.
  const { tables } = await load(sample().map((f) => (f.name === 'Vote.csv' ? { ...f, text: f.text.replaceAll(/,2,DEMO-1/g, ',3,DEMO-1') } : f)));
  const report = await importTables(tables, { apply: true });
  assert.equal(report.added['votes that count'], 3);
  assert.ok(report.notes.includes('Left out: 4 delegated votes whose owners could not be identified'));
});
