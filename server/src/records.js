// Polls, constituencies, comments, delegations and other content.
// Every type has explicit rules here; a type with no rule cannot be reached.
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { one, query, transaction } from './db.js';
import { fail } from './errors.js';
import { checkAttachment, isFilePath } from './files.js';
import { notify } from './mail.js';
import { addReputation, displayName, isAdmin, isModerator, mayComment } from './users.js';

const ALWAYS = 'true';
const NEVER = 'false';
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// SQL conditions. p() adds a value and returns its placeholder.
const own = (u, p) => `created_by = ${p(u.id)}`;
const field = (name, value, p) => `data->>'${name}' = ${p(value)}`;
const adminOr = (rule) => (u, p) => (isAdmin(u) ? ALWAYS : u ? rule(u, p) : NEVER);
const modOr = (rule) => (u, p) => (isModerator(u) ? ALWAYS : u ? rule(u, p) : NEVER);
const members = (u) => (u ? ALWAYS : NEVER);
const admins = (u) => (isAdmin(u) ? ALWAYS : NEVER);
const mods = (u) => (isModerator(u) ? ALWAYS : NEVER);
const nobody = () => NEVER;
const byInfomarian = adminOr((u, p) => `data->>'infomarian_id' = any(${p(u.infomarianIds)})`);
const participant = (u, p) => (u ? `data->'participants' ? ${p(u.id)}` : NEVER);

const need = (ok, message = 'You are not allowed to do that') => { if (!ok) fail(403, message); };
const pick = (data, keys) => Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
const adminCreate = (u, d) => { need(isAdmin(u)); return d; };
const asInfomarian = (u, d) => { need(isAdmin(u) || u.infomarianIds.includes(d.infomarian_id)); return d; };

// Links are shown as links, so only real web addresses and our own files are allowed.
async function checkLinks(u, d) {
  if (d.url && !isFilePath(d.url) && !/^https?:\/\/[^\s]+$/i.test(d.url)) fail(400, 'Links must start with http:// or https://');
  if (d.file_uri) await checkAttachment(u, d.file_uri);
  return d;
}

// Costs entered with a new poll count only from a moderator, who alone may lock them.
const newLines = (u, lines) => (Array.isArray(lines) ? lines : []).slice(0, 200).filter((l) => String(l?.label || '').trim()).map((l) => {
  const cost = isModerator(u) && Number.isFinite(l.cost) && l.cost >= 0 ? l.cost : null;
  return { id: randomUUID(), label: String(l.label).trim().slice(0, 300), cost, ci: cost !== null && l.ci >= 0 && l.ci <= 100 ? l.ci : null, locked: cost > 0 && l.locked === true,
    entered_by_id: cost === null ? null : u.id, entered_by_name: cost === null ? null : displayName(u), entered_at: cost === null ? null : new Date().toISOString() };
});

const POLL_CONTENT = ['title', 'description', 'options', 'franchise_id', 'poll_level', 'postcodes', 'state', 'end_date',
  'discussion_created_by', 'status', 'moderation_status', 'budget_enabled'];
const POLL_MODERATION = [...POLL_CONTENT, 'assigned_infomarians', 'discussion_status', 'archived_date', 'moderated_by',
  'moderation_reason', 'moderation_date'];

function checkPoll(d) {
  if ('title' in d && !String(d.title || '').trim()) fail(400, 'A poll needs a question');
  if ('options' in d) {
    const o = d.options;
    if (!Array.isArray(o) || o.length !== 3 || o.some((x) => !x?.id || !String(x.label || '').trim())
      || new Set(o.map((x) => String(x.id))).size !== 3) fail(400, 'A poll needs two options plus Return to Sender');
    d.options = o.map((x) => ({ id: String(x.id), label: String(x.label).trim() }));
  }
  if (d.end_date && Number.isNaN(Date.parse(d.end_date))) fail(400, 'The closing date is not valid');
  if (d.status && !['active', 'closed'].includes(d.status)) fail(400, 'Unknown poll status');
  if (d.moderation_status && !['draft', 'pending', 'approved', 'rejected'].includes(d.moderation_status)) fail(400, 'Unknown moderation status');
  return d;
}

const rules = {
  Poll: {
    read: modOr((u, p) => `(coalesce(data->>'moderation_status','approved') in ('approved','pending') or ${own(u, p)})`),
    publicRead: `data->>'moderation_status' = 'approved'`,
    create(u, d) {
      need(isModerator(u) || u.ownedFranchises.length > 0, 'Only Infomarians and constituency managers can create polls');
      if (!d.title || !d.options) fail(400, 'A poll needs a question and options');
      return checkPoll({ ...pick(d, POLL_CONTENT), status: 'active', assigned_infomarians: [], budget_enabled: d.budget_enabled !== false,
        budget_status: 'draft', budget_lines: newLines(u, d.budget_lines), discussion_status: 'open',
        moderation_status: d.moderation_status === 'draft' ? 'draft' : 'pending' });
    },
    write: modOr(own),
    async update(u, row, d, db) {
      const patch = checkPoll(pick(d, isModerator(u) ? POLL_MODERATION : POLL_CONTENT));
      if (!isModerator(u)) {
        if (['approved', 'rejected'].includes(row.data.moderation_status)) fail(403, 'This poll has been moderated. Ask an Infomarian to change it.');
        if (patch.moderation_status && !['draft', 'pending'].includes(patch.moderation_status)) fail(403, 'Only moderators can approve a poll');
      }
      // Same lock as voting: a question cannot change underneath a ballot.
      await lockPoll(db, row.id);
      const changed = ['title', 'options'].some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(
        k === 'options' ? (row.data.options || []).map((x) => ({ id: String(x.id), label: x.label })) : row.data[k]));
      if (changed && await hasBallots(db, row.id)) fail(409, 'Voting has started, so the question and options can no longer change');
      return patch;
    },
    async after(u, row, before) { // tell newly assigned Infomarians
      const added = (row.data.assigned_infomarians || []).filter((id) => !(before?.data.assigned_infomarians || []).includes(id));
      if (!added.length) return;
      const { rows } = await query(`select data from records where entity = 'Infomarian' and (data->>'infomarian_id' = any($1) or id::text = any($1))`, [added]);
      for (const { data } of rows) {
        notify(data.user_email, 'You have been assigned to a Pollee poll',
          `Hi ${data.full_name},\n\nYou have been assigned to moderate this poll:\n\n${row.data.title}\n\nOpen your dashboard: ${config.appUrl}/InfomarianDashboard`);
      }
    },
    async remove(u, row, db) {
      await lockPoll(db, row.id);
      if (await hasBallots(db, row.id)) fail(409, 'This poll has votes, so it cannot be deleted. Close it instead.');
    },
  },
  Franchise: {
    read: members, create: adminCreate,
    write: adminOr((u, p) => `lower(data->>'owner_email') = ${p(u.email)}`),
    update: (u, row, d) => (isAdmin(u) ? d : pick(d, ['contact_phone', 'postcodes_served'])),
    delete: admins,
    show(u, r) { // receiving accounts are for the constituency's own managers
      if (isAdmin(u) || u?.ownedFranchises.includes(r.id)) return r;
      return Object.fromEntries(Object.entries(r).filter(([k]) => !/_account_(bsb|number)$/.test(k)));
    },
  },
  Infomarian: {
    read: members, create: adminCreate,
    write: adminOr((u, p) => `lower(data->>'user_email') = ${p(u.email)}`),
    update: (u, row, d) => (isAdmin(u) ? d : pick(d, ['bio', 'bio_pdf_url', 'declaration_of_interest', 'expertise_areas'])),
    delete: admins,
    async after(u, row, before) {
      if (before) return;
      const { user_email: to, full_name: name, infomarian_id: id, franchise_id: at } = row.data;
      const place = UUID.test(at || '') && await one(`select data->>'franchise_name' as name from records where id = $1`, [at]);
      if (to) notify(to, 'You have been selected as an Infomarian', `Hi ${name},\n\nYou have been selected as an Infomarian${place ? ` for ${place.name}` : ''}. Your Infomarian ID is ${id}.\n\nSign in with this email address to open your dashboard: ${config.appUrl}/InfomarianDashboard`);
    },
  },
  Comment: {
    read: modOr((u, p) => `(data->>'moderation_status' = 'approved' or ${own(u, p)})`),
    create: () => fail(400, 'Comments are posted through the discussion form'),
    write: modOr(own),
    update(u, row, d) {
      if (row.created_by === u.id && !mayComment(u)) fail(403, 'Your part in conversations is currently suspended');
      return pick(d, isModerator(u) ? ['content', 'moderation_status', 'moderated_by', 'moderation_reason'] : ['content']);
    },
    show(u, r) { // a commenter's email is only for them and the moderators
      if (isModerator(u) || r.created_by_id === u?.id) return r;
      const { user_email, moderated_by, ...rest } = r;
      return rest;
    },
  },
  Delegation: {
    read: (u, p) => (u ? `(${field('delegator_user_id', u.id, p)} or ${field('delegate_user_id', u.id, p)})` : NEVER),
    async create(u, d, db) {
      if (!UUID.test(d.delegate_user_id || '') || d.delegate_user_id === u.id) fail(400, 'Choose another member as your delegate');
      const delegate = (await db.query('select * from users where id = $1 and confirmed_at is not null', [d.delegate_user_id])).rows[0];
      if (!delegate) fail(400, 'That member was not found');
      const specific = d.delegation_type === 'specific_poll';
      if (specific && !UUID.test(d.poll_id || '')) fail(400, 'Choose a poll for this delegation');
      return { delegator_user_id: u.id, delegator_full_name: displayName(u), delegate_user_id: delegate.id, delegate_full_name: displayName(delegate),
        delegation_type: specific ? 'specific_poll' : 'open', poll_id: specific ? d.poll_id : null, status: 'pending' };
    },
    write: (u, p) => (u ? `(${field('delegator_user_id', u.id, p)} or ${field('delegate_user_id', u.id, p)})` : NEVER),
    update(u, row, d) { // the delegate accepts; either side can end it
      if (d.status === 'verified' && row.data.status === 'pending' && row.data.delegate_user_id === u.id) {
        return { status: 'verified', verified_date: new Date().toISOString() };
      }
      if (d.status === 'revoked') return { status: 'revoked' };
      return fail(403, 'Only the chosen delegate can accept a delegation');
    },
    delete: (u, p) => (u ? field('delegator_user_id', u.id, p) : NEVER),
  },
  InfomarianTask: {
    read: adminOr((u, p) => `(${own(u, p)} or data->>'assigned_to_id' = any(${p(u.infomarianIds)}))`),
    create: (u, d) => (isModerator(u) ? d
      : { ...pick(d, ['assigned_to_id', 'assigned_to_name', 'title', 'description']), assigned_by_id: 'system', assigned_by_name: 'Pollee System',
        task_type: 'user_support', priority: 'low', status: 'pending', related_entity_type: 'user', related_entity_id: u.id }),
    write: adminOr((u, p) => `(${own(u, p)} or data->>'assigned_to_id' = any(${p(u.infomarianIds)}))`),
  },
  IncidentReport: {
    read: adminOr((u, p) => `(${field('reporter_email', u.email, p)} or data->'forwarded_to' ? ${p(u.email)})`),
    async create(u, d, db) { // the server decides who receives it, never the sender
      const levels = ['board', 'infomarian', 'constituency'].filter((l) => d.target_levels?.includes?.(l));
      const text = String(d.description || '').trim().slice(0, 5000);
      if (!levels.length || !text) fail(400, 'Describe the incident and choose who should see it');
      const to = new Set();
      const emails = async (sql, values = []) => (await db.query(sql, values)).rows.forEach((r) => r.email && to.add(r.email.toLowerCase()));
      if (levels.includes('board')) {
        if (config.boardEmail) to.add(config.boardEmail);
        else await emails(`select email from users where user_role in ('admin', 'master_franchiser')`);
      }
      if (levels.includes('infomarian')) await emails(`select data->>'user_email' as email from records where entity = 'Infomarian' and data->>'status' = 'active'`);
      if (levels.includes('constituency')) await emails(`select data->>'owner_email' as email from records where entity = 'Franchise' and id::text = $1`, [u.profile.franchise_id || '']);
      if (!to.size) fail(400, 'There is nobody at that level to receive this yet');
      return { target_levels: levels, description: text, priority: ['low', 'medium', 'high', 'urgent'].includes(d.priority) ? d.priority : 'medium',
        status: 'open', reporter_email: u.email, reporter_name: displayName(u), forwarded_to: [...to] };
    },
    after(u, row, before) {
      if (before) return;
      for (const to of row.data.forwarded_to) {
        notify(to, `Pollee incident report: ${row.data.priority} priority`, `${row.data.reporter_name} has sent an incident report.\n\n${row.data.description}\n\nReview it: ${config.appUrl}/IncidentReport`);
      }
    },
    write: adminOr((u, p) => `data->'forwarded_to' ? ${p(u.email)}`), delete: admins,
    update: (u, row, d) => pick(d, ['status', 'resolution_notes', 'priority']),
  },
  ContentFolder: { read: byInfomarian, create: asInfomarian, write: byInfomarian },
  ContentLibraryItem: {
    read: byInfomarian, write: byInfomarian,
    update: (u, row, d) => checkLinks(u, d),
    create: async (u, d) => (isAdmin(u) || u.infomarianIds.includes(d.infomarian_id) ? checkLinks(u, d)
      : { ...await checkLinks(u, d), source: 'member_forward', forwarded_by_email: u.email, forwarded_by_name: displayName(u), moderation_status: 'pending' }),
  },
  DiscussionEvidence: { read: members, create: (u, d) => checkLinks(u, asInfomarian(u, d)), update: (u, row, d) => checkLinks(u, d), write: byInfomarian },
  Clap: {
    read: members, write: nobody,
    async create(u, d, db) { // one per member, and the author's point comes with it
      const comment = UUID.test(d.comment_id || '') && (await db.query(`select * from records where entity = 'Comment' and id = $1 and data->>'moderation_status' = 'approved'`, [d.comment_id])).rows[0];
      if (!comment) fail(404, 'Comment not found');
      if (comment.created_by === u.id) fail(400, 'You cannot clap your own comment');
      await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`clap:${comment.id}:${u.id}`]);
      if ((await db.query(`select 1 from records where entity = 'Clap' and data->>'comment_id' = $1 and created_by = $2`, [comment.id, u.id])).rowCount) fail(409, 'You have already clapped this comment');
      if (comment.created_by) await addReputation(db, comment.created_by, 1, 'claps_received');
      return { comment_id: comment.id, poll_id: comment.data.poll_id, clapper_user_id: u.id, clapper_name: displayName(u) };
    },
  },
  // Written only by the actions in community.js.
  Conversation: { read: participant, create: () => fail(405, 'Start a conversation from Messages'), write: nobody },
  Message: { read: participant, create: () => fail(405, 'Send a message from Messages'), write: nobody },
  ShareRequest: {
    read: (u, p) => (u ? `(${field('requester_id', u.id, p)} or ${field('commenter_id', u.id, p)})` : NEVER),
    create: () => fail(405, 'Share a comment from the discussion'), write: nobody,
  },
  ConstitutionalSettings: { read: members, create: adminCreate, write: admins },
  Cycle: { read: members, create: adminCreate, write: admins },
  Result: { read: members, create: adminCreate, write: admins },
  Costing: { read: members, create: (u, d) => { need(isModerator(u)); return d; }, write: admins },
  Measure: { read: members, create: (u, d) => { need(isModerator(u)); return d; }, write: mods, delete: admins },
  PolicyChange: { read: admins, create: adminCreate, write: admins },
};

export const lockPoll = (db, pollId) => db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`poll:${pollId}`]);
const hasBallots = async (db, pollId) => (await db.query('select 1 from ballots where poll_id = $1 limit 1', [pollId])).rowCount > 0;

const ruleFor = (entity) => (Object.hasOwn(rules, entity) ? rules[entity] : fail(404, 'Unknown record type'));
const signedIn = (user) => user || fail(401, 'Please sign in');

export const flatten = (row) => ({ ...row.data, id: row.id, created_by_id: row.created_by, created_date: row.created_at, updated_date: row.updated_at });
const show = (rule, user, row) => (rule.show ? rule.show(user, flatten(row)) : flatten(row));

function params() {
  const values = [];
  return { values, p: (v) => `$${values.push(v)}` };
}

const COLUMNS = { created_date: 'created_at', updated_date: 'updated_at' };
const safeName = (name) => (/^[a-z][a-z0-9_]{0,60}$/.test(name) ? name : fail(400, 'Unknown field'));

export async function find(user, entity, { filter = {}, sort = '-created_date', limit = 2000 } = {}) {
  const rule = ruleFor(entity);
  if (!user && !rule.publicRead) signedIn(user);
  const { values, p } = params();
  const where = [`entity = ${p(entity)}`, user ? rule.read(user, p) : rule.publicRead];
  for (const [key, value] of Object.entries(filter || {})) {
    safeName(key);
    if (key === 'id') where.push(UUID.test(value) ? `id = ${p(value)}` : NEVER);
    else if (key === 'created_by_id') where.push(UUID.test(value) ? `created_by = ${p(value)}` : NEVER);
    else if (COLUMNS[key]) {
      for (const [op, at] of Object.entries(value || {})) {
        const sign = { $gte: '>=', $lte: '<=' }[op] || fail(400, 'Unknown filter');
        if (Number.isNaN(Date.parse(at))) fail(400, 'That date is not valid');
        where.push(`${COLUMNS[key]} ${sign} ${p(at)}`);
      }
    } else where.push(`data @> ${p({ [key]: value })}::jsonb`);
  }
  const down = String(sort || '').startsWith('-');
  const key = safeName(String(sort || 'created_date').replace(/^-/, ''));
  const column = COLUMNS[key] || `data->>'${key}'`;
  const max = Math.min(Math.max(Number(limit) || 2000, 1), 5000);
  const { rows } = await query(
    `select * from records where ${where.map((w) => `(${w})`).join(' and ')} order by ${column} ${down ? 'desc' : 'asc'} nulls last, id limit ${max}`, values);
  return rows.map((r) => show(rule, user, r));
}

const asObject = (d) => (d && typeof d === 'object' && !Array.isArray(d) ? d : fail(400, 'Nothing to save'));
const strip = ({ id, created_date, updated_date, created_by_id, created_by, ...rest }) => rest;

export async function create(user, entity, items) {
  const rule = ruleFor(entity);
  signedIn(user);
  if (!items.length || items.length > 200) fail(400, 'Save between 1 and 200 at a time');
  const rows = await transaction(async (db) => {
    const saved = [];
    for (const item of items) {
      const data = await rule.create(user, strip(asObject(item)), db);
      saved.push((await db.query('insert into records (entity, created_by, data) values ($1, $2, $3) returning *', [entity, user.id, data])).rows[0]);
    }
    return saved;
  });
  for (const row of rows) await rule.after?.(user, row);
  return rows.map((row) => show(rule, user, row));
}

async function lockRow(db, user, entity, id, condition) {
  if (!UUID.test(id || '')) fail(404, 'Not found');
  const { values, p } = params();
  const { rows } = await db.query(
    `select * from records where entity = ${p(entity)} and id = ${p(id)} and (${condition(user, p)}) for update`, values);
  return rows[0] || fail(404, 'Not found, or not yours to change');
}

export async function update(user, entity, id, changes) {
  const rule = ruleFor(entity);
  signedIn(user);
  let before;
  const after = await transaction(async (db) => {
    const row = before = await lockRow(db, user, entity, id, rule.write);
    const data = strip(asObject(changes));
    const patch = rule.update ? await rule.update(user, row, data, db) : data;
    return (await db.query('update records set data = data || $2, updated_at = now() where id = $1 returning *', [id, patch])).rows[0];
  });
  await rule.after?.(user, after, before);
  return show(rule, user, after);
}

export async function remove(user, entity, id) {
  const rule = ruleFor(entity);
  signedIn(user);
  await transaction(async (db) => {
    const row = await lockRow(db, user, entity, id, rule.delete || rule.write);
    if (rule.remove) await rule.remove(user, row, db);
    await db.query('delete from records where id = $1', [id]);
  });
}
