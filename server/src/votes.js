import { createHmac, randomUUID } from 'node:crypto';
import { appendEntry } from '../../core/ledger.js';
import { config } from './config.js';
import { query, transaction } from './db.js';
import { fail } from './errors.js';
import { lockPoll } from './records.js';
import { addReputation, canVote, isAdmin } from './users.js';

const BINDINGS = ['yes', 'no', 'rts'];

// Ballots are filed under this instead of the member's identity.
const voterKey = (pollId, userId) => createHmac('sha256', config.ballotSecret).update(`${pollId}|${userId}`).digest('hex');

const opening = (poll) => ({ type: 'open', title: poll.data.title, options: poll.data.options.map((o) => ({ id: String(o.id), label: o.label })) });

async function ledgerWriter(db, pollId) {
  const head = (await db.query('select body, hash from ledger where poll_id = $1 order by n desc limit 1', [pollId])).rows[0];
  let last = head;
  return { head, async append(entry) {
    last = await appendEntry(last, { poll: pollId, ...entry }, config.nodeKeys);
    await db.query('insert into ledger values ($1, $2, $3, $4, $5)', [pollId, last.body.n, last.body, last.hash, last.signature]);
  } };
}

// Files one member's vote, with any they carry, as ballots and as a signed entry that other
// nodes can copy and recount. The import uses it too, so old votes meet the same rules.
// The caller holds the poll's lock.
export async function fileSubmission(db, poll, { user, index, delegators, at = new Date(), imported = false }) {
  const pollId = poll.id;
  const option = String(poll.data.options[index].id);
  const { head, append } = await ledgerWriter(db, pollId);
  if (head?.body.type === 'close') fail(400, 'This poll is closed and its result has been published');
  if (!head) await append({ ...opening(poll), ...(imported ? { imported: true } : {}) });

  const me = voterKey(pollId, user.id);
  const previous = (await db.query('select 1 from ballots where poll_id = $1 and voter_key = $2 limit 1', [pollId, me])).rowCount > 0;
  const changing = (await db.query('select 1 from ballots where poll_id = $1 and voter_key = $2 and not superseded', [pollId, me])).rowCount > 0;

  // Withdraw this member's own ballot and any they cast for others, then file the new set.
  await db.query('update ballots set superseded = true where poll_id = $1 and not superseded and (voter_key = $2 or cast_by_key = $2)', [pollId, me]);
  const castId = randomUUID();
  const file = (key, delegated, supporter, change) => db.query(
    `insert into ballots (poll_id, voter_key, cast_by_key, cast_id, option_id, account_binding, via_delegation, is_change, infomarian_id, cast_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9, date_trunc('hour', $10::timestamptz))
     on conflict (poll_id, voter_key) where not superseded do nothing`,
    [pollId, key, me, castId, option, BINDINGS[index], delegated, change, supporter || null, at]);
  await file(me, false, user.profile.infomarian_id, changing);

  // Someone who voted for themselves, or through another delegate, keeps that vote.
  const carriedKeys = [];
  for (const person of delegators) {
    const key = voterKey(pollId, person.id);
    if ((await file(key, true, person.profile.infomarian_id, false)).rowCount) carriedKeys.push(key);
  }
  await append({ type: 'cast', voter: me, option, carried: carriedKeys.sort(), at: `${at.toISOString().slice(0, 13)}:00Z` });
  return { previous, changing, carried: carriedKeys.length };
}

export async function castVote(user, { poll_id: pollId, poll_item_id: optionId, delegation_ids: delegationIds = [] }) {
  if (!canVote(user)) fail(403, 'Voting is open to confirmed members aged 18 or over');
  if (!/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(pollId || '')) fail(404, 'Poll not found');
  if (!Array.isArray(delegationIds) || delegationIds.length > 1000) fail(400, 'Those delegations are not valid');

  return transaction(async (db) => {
    await lockPoll(db, pollId); // one submission at a time per poll
    const poll = (await db.query(`select * from records where entity = 'Poll' and id = $1`, [pollId])).rows[0];
    if (!poll) fail(404, 'Poll not found');
    const { status, end_date: end, moderation_status: moderation, options = [] } = poll.data;
    if (status === 'closed' || (end && new Date(end) <= new Date())) fail(400, 'This poll is closed');
    if (['draft', 'rejected'].includes(moderation)) fail(400, 'This poll is not open for voting');
    const index = options.findIndex((o) => String(o.id) === String(optionId));
    if (index < 0 || index > 2) fail(400, 'Choose one of the options');

    // Each delegation is one person's vote, so it is one ballot in that person's place.
    const ids = [...new Set(delegationIds.map(String))];
    const { rows: delegators } = await db.query(
      `select distinct u.* from records d join users u on u.id::text = d.data->>'delegator_user_id'
        where d.entity = 'Delegation' and d.id::text = any($1) and d.data->>'delegate_user_id' = $2
          and d.data->>'status' = 'verified' and (d.data->>'delegation_type' = 'open' or d.data->>'poll_id' = $3)
          and u.id::text <> $2`, [ids, user.id, pollId]);

    const { previous, changing, carried } = await fileSubmission(db, poll, { user, index, delegators: delegators.filter(canVote) });
    if (!previous) await addReputation(db, user.id, 5, 'verified_votes');
    return { is_vote_change: changing, delegated_votes_count: 1 + carried, delegations_not_carried: ids.length - carried };
  });
}

// The member's own votes, newest first, including any a delegate cast for them.
export async function myVotes(user, pollId) {
  const { rows: polls } = pollId
    ? await query(`select id, data from records where entity = 'Poll' and id::text = $1`, [pollId])
    : await query(`select r.id, r.data from records r where entity = 'Poll' and exists (select 1 from ballots b where b.poll_id = r.id)`);
  const byKey = new Map(polls.map((p) => [voterKey(p.id, user.id), p]));
  const { rows } = await query(
    `select b.*, (select count(*)::int from ballots c where c.cast_id = b.cast_id) as weight
       from ballots b where voter_key = any($1) order by seq desc`, [[...byKey.keys()]]);
  return rows.map((b) => ({
    id: b.seq, poll_id: b.poll_id, poll_item_id: b.option_id, created_date: b.cast_at, status: 'verified', counted: !b.superseded,
    option_label: byKey.get(b.voter_key).data.options.find((o) => String(o.id) === b.option_id)?.label || '',
    cast_by_delegate: b.via_delegation, delegated_votes_count: b.via_delegation ? 1 : b.weight,
  }));
}

// Totals only. Nothing here can be traced to a member.
export async function tallies(pollId) {
  const { rows } = await query(
    `select poll_id, option_id, count(*)::int as votes from ballots where not superseded and ($1::text is null or poll_id::text = $1)
      group by poll_id, option_id`, [pollId || null]);
  const out = {};
  for (const r of rows) {
    out[r.poll_id] ||= { total: 0, options: {} };
    out[r.poll_id].options[r.option_id] = r.votes;
    out[r.poll_id].total += r.votes;
  }
  return out;
}

// For the transparency report: counts by poll and by supporting Infomarian.
export async function voteReport(user, from, to) {
  if (!isAdmin(user)) fail(403, 'Administrators only');
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) fail(400, 'Those dates are not valid');
  const range = `cast_at >= date_trunc('hour', $1::timestamptz) and cast_at <= $2::timestamptz`;
  const [polls, infomarians, eligible] = await Promise.all([
    query(`select poll_id, account_binding as binding, count(*) filter (where not superseded)::int as votes,
                  count(*) filter (where not superseded and via_delegation)::int as delegated, count(*) filter (where is_change)::int as changes
             from ballots where ${range} group by 1, 2`, [from, to]),
    query(`select infomarian_id, count(*)::int as votes from ballots where not superseded and infomarian_id is not null and ${range} group by 1`, [from, to]),
    query('select count(*)::int as n from users where confirmed_at is not null'),
  ]);
  return { polls: polls.rows, infomarians: infomarians.rows, eligible: eligible.rows[0].n };
}

// How many votes an Infomarian supported, per poll and month. Never who, or which way.
export async function supportedVotes(user) {
  const { rows } = await query(
    `select poll_id, to_char(cast_at, 'YYYY-MM') as month, count(*)::int as votes from ballots
      where not superseded and infomarian_id = any($1) group by 1, 2 order by 2 desc`, [user.infomarianIds]);
  return rows;
}

// Seal a poll once voting is over: append the final 'close' entry if it is closed and not yet
// sealed. Used by the node protocol so closed polls become servable and attestable. Returns
// true if the poll is sealed (now or already), false if it is not closed yet or does not exist.
export async function sealIfClosed(pollId) {
  return transaction(async (db) => {
    await lockPoll(db, pollId);
    const { rows: [poll] } = await db.query(`select data from records where entity = 'Poll' and id = $1`, [pollId]);
    if (!poll) return false;
    const closed = poll.data.status === 'closed' || (poll.data.end_date && new Date(poll.data.end_date) <= new Date());
    if (!closed) return false;
    const { head, append } = await ledgerWriter(db, pollId);
    if (head?.body.type === 'close') return true;
    if (!head) await append(opening(poll));
    const total = (await db.query('select count(*)::int as n from ballots where poll_id = $1 and not superseded', [pollId])).rows[0].n;
    await append({ type: 'close', total });
    return true;
  });
}

// A poll's signed record. Open to everyone once the poll closes; administrators can check it sooner.
// Publishing it seals the poll: it cannot be reopened for voting afterwards.
export async function pollLedger(user, pollId) {
  return transaction(async (db) => {
    await lockPoll(db, pollId);
    const { rows: [poll] } = await db.query(`select data from records where entity = 'Poll' and id::text = $1`, [pollId]);
    if (!poll) fail(404, 'Poll not found');
    const closed = poll.data.status === 'closed' || (poll.data.end_date && new Date(poll.data.end_date) <= new Date());
    if (!closed && !isAdmin(user)) fail(403, 'The signed record is published when the poll closes');
    const { head, append } = await ledgerWriter(db, pollId);
    if (closed && head?.body.type !== 'close') {
      if (!head) await append(opening(poll));
      const total = (await db.query('select count(*)::int as n from ballots where poll_id = $1 and not superseded', [pollId])).rows[0].n;
      await append({ type: 'close', total });
    }
    const { rows } = await db.query('select body, hash, signature from ledger where poll_id = $1 order by n', [pollId]);
    return { public_key: config.nodeKeys.publicKey, entries: rows };
  });
}
