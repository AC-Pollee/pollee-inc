// Moves data exported from the old Base44 app into a new, empty Pollee.
//
//   npm run import -- <folder of CSV files>            checks everything, saves nothing
//   npm run import -- <folder of CSV files> --apply    does it, all or nothing
//
// Name each file after its table: Poll.csv, Vote.csv, User.csv and so on. The report
// shows counts, never how anyone voted. Delete the CSV files afterwards.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { migrate, pool, transaction } from './db.js';
import { consequences } from './community.js';
import { displayName } from './users.js';
import { fileSubmission } from './votes.js';

const types = JSON.parse(await readFile(new URL('./legacy-types.json', import.meta.url), 'utf8'));
const META = ['id', 'created_date', 'updated_date', 'created_by_id', 'created_by', 'is_sample'];
const LEGACY_ID = /^[0-9a-f]{24}$/i;
// Kept out on purpose: caches, and anything that named people in places it should not.
const SKIP_TABLES = ['SyncState'];
const DROP = { Clap: ['clapper_email', 'target_user_email', 'awarded'], ShareRequest: ['requester_email', 'commenter_email', 'target_email'] };
const PROFILE = ['first_name', 'last_name', 'date_of_birth', 'infomarian_id', 'franchise_id', 'phone_number', 'language', 'personal_bio'];

export function parseCsv(text) {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.slice(0, src.search(/\r|\n|$/));
  const comma = first.split('\t').length > first.split(',').length ? '\t' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === comma) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (quoted) throw new Error('a quoted value never ends, so the file looks cut off');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const [header = [], ...body] = rows.filter((r) => r.some((v) => v !== ''));
  const names = header.map((h) => h.trim());
  return { names, rows: body.map((r, i) => {
    if (r.length > names.length) throw new Error(`row ${i + 2} has more values than there are columns`);
    return Object.fromEntries(names.map((n, k) => [n, r[k] ?? '']));
  }) };
}

function convert(raw, type) {
  const v = raw.trim();
  if (v === '' || v === 'null' || v === 'undefined') return undefined;
  if (type === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error('should be a number');
    return n;
  }
  if (type === 'boolean') {
    if (/^(true|1|yes)$/i.test(v)) return true;
    if (/^(false|0|no)$/i.test(v)) return false;
    throw new Error('should be true or false');
  }
  if (type === 'array' || type === 'object') {
    try {
      const parsed = JSON.parse(v);
      if (type === 'array' ? Array.isArray(parsed) : parsed && typeof parsed === 'object') return parsed;
    } catch { /* below */ }
    if (type === 'array' && !/[[{]/.test(v)) return v.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    throw new Error('holds a list that cannot be read');
  }
  return raw;
}

// A spreadsheet can silently rewrite dates, so only unambiguous ones are accepted.
const dateOf = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}/.test(v || '')) throw new Error('is not in the original date format. Export again and do not open the file in a spreadsheet');
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) || v.length <= 10 ? v : `${v}Z`);
  if (Number.isNaN(d.getTime())) throw new Error('is not a real date');
  return d;
};
// The same old ID always becomes the same new one, so links between tables survive.
const newId = (old) => {
  const h = createHash('sha256').update(`pollee-import|${old.toLowerCase()}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export async function readTables(files) {
  const tables = {};
  const problems = [];
  const notes = [];
  for (const { name, text } of files) {
    const plain = name.replace(/\.(csv|tsv|txt)$/i, '').replace(/[^a-z]/gi, '').toLowerCase().replace(/export|entity|data/g, '');
    const table = plain === 'appusers' || plain === 'users' ? 'User' : Object.keys(types).find((t) => [t.toLowerCase(), `${t.toLowerCase()}s`].includes(plain));
    if (!table) { problems.push(`${name}: which table is this? Name it like Poll.csv or Vote.csv`); continue; }
    if (SKIP_TABLES.includes(table)) continue;
    if (tables[table]) { problems.push(`${name}: there are two files for ${table}`); continue; }
    let parsed;
    try { parsed = parseCsv(text); } catch (error) { problems.push(`${name}: ${error.message}`); continue; }
    const { names, rows } = parsed;
    for (const need of table === 'User' ? ['email', 'created_date'] : ['id', 'created_date']) if (!names.includes(need)) problems.push(`${name}: the ${need} column is missing`);
    const unknown = names.filter((n) => n && !types[table][n] && !META.includes(n) && !(table === 'User' && ['email', 'full_name', 'role', 'personal_bio', 'status'].includes(n)));
    if (unknown.length) notes.push(`${name}: columns not used: ${unknown.join(', ')}`);
    if (problems.some((p) => p.startsWith(`${name}:`))) continue;
    const seen = new Set();
    let samples = 0;
    tables[table] = [];
    rows.forEach((raw, i) => {
      if (/^true$/i.test(raw.is_sample || '')) { samples++; return; }
      const out = { data: {} };
      for (const n of names) {
        if (!raw[n]?.trim()) continue;
        try {
          if (n === 'id') { if (!LEGACY_ID.test(raw[n].trim())) throw new Error('is not an original ID. Export again and do not open the file in a spreadsheet'); out.id = raw[n].trim().toLowerCase(); }
          else if (n === 'created_date' || n === 'updated_date') out[n] = dateOf(raw[n].trim());
          else if (['created_by_id', 'created_by', 'email', 'full_name', 'role', 'status'].includes(n) && (table === 'User' || n.startsWith('created'))) out[n] = raw[n].trim();
          else if (types[table][n] || n === 'personal_bio') {
            const value = convert(raw[n], types[table][n] || 'string');
            if (value !== undefined) out.data[n] = value;
            if (/(_date|_at)$/.test(n)) dateOf(String(value).trim());
          }
        } catch (error) { problems.push(`${name}, row ${i + 2}: ${n} ${error.message}`); }
      }
      if (table === 'User') out.id ||= String(out.email || i).toLowerCase(); // the real export has no ID column
      if (!out.id || !out.created_date) { if (!problems.some((p) => p.startsWith(`${name}, row ${i + 2}:`))) problems.push(`${name}, row ${i + 2}: has no ID or date`); return; }
      if (seen.has(out.id)) { problems.push(`${name}, row ${i + 2}: the same ID appears twice`); return; }
      seen.add(out.id);
      tables[table].push(out);
    });
    if (samples) notes.push(`${name}: sample rows left out: ${samples}`);
  }
  if (!problems.length) {
    if (!tables.User) problems.push('User.csv is missing. Votes and comments cannot be tied to members without it');
    if (tables.Vote && !tables.Poll) problems.push('Poll.csv is missing, and votes need it');
    if (tables.Vote?.some((v) => v.data.delegated_votes_count > 1) && !tables.Delegation) problems.push('Delegation.csv is missing, and some votes carried delegations');
  }
  return { tables, problems, notes };
}

export async function importTables(tables, { apply = false } = {}) {
  const report = { added: {}, notes: [], check: [] };
  const count = (key, n = 1) => { report.added[key] = (report.added[key] || 0) + n; };
  const left = {};
  const skip = (why) => { left[why] = (left[why] || 0) + 1; };

  const ids = new Map();
  for (const [table, rows] of Object.entries(tables)) if (table !== 'User') for (const r of rows) ids.set(r.id, newId(r.id));
  // The users export has no IDs, but other tables record an ID beside an email. Collect those pairs.
  const emails = new Set(tables.User.map((r) => String(r.email || '').toLowerCase()));
  for (const r of tables.User) if (LEGACY_ID.test(r.id)) ids.set(r.id, newId(String(r.email || '').toLowerCase()));
  const pair = (oldId, email) => {
    const [i, e] = [String(oldId || '').toLowerCase(), String(email || '').toLowerCase()];
    if (LEGACY_ID.test(i) && emails.has(e) && !ids.has(i)) ids.set(i, newId(e));
  };
  for (const rows of Object.values(tables)) for (const { created_by_id: i, created_by: e, data: d } of rows) {
    pair(i, e); pair(d.clapper_user_id, d.clapper_email);
    for (const who of ['requester', 'commenter', 'target']) pair(d[`${who}_id`], d[`${who}_email`]);
    if (Array.isArray(d.participant_names)) for (const p of d.participant_names) pair(p?.user_id, p?.email);
    if (Array.isArray(d.budget_editors)) for (const p of d.budget_editors) pair(p?.user_id, p?.email);
  }
  const relink = (v) => {
    if (typeof v === 'string') return ids.get(v.trim().toLowerCase()) || v;
    if (Array.isArray(v)) return v.map(relink);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, relink(x)]));
    return v;
  };

  const work = async (db) => {
    await db.query('select pg_advisory_xact_lock(7065532)');
    if ((await db.query('select 1 from records limit 1')).rowCount || (await db.query('select 1 from ballots limit 1')).rowCount) {
      throw new Error('This Pollee already has content in it. Import into a new, empty one.');
    }
    // Members. They set a new password through "Forgot password"; the old ones cannot be exported.
    const byEmail = new Map();
    const byId = new Map();
    const byVoterId = new Map();
    for (const r of tables.User) {
      const email = String(r.email || '').toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { skip('members with no usable email address'); continue; }
      if (byEmail.has(email)) { skip('repeated member accounts'); continue; }
      const d = relink(r.data);
      const profile = Object.fromEntries(PROFILE.filter((k) => typeof d[k] === 'string').map((k) => [k, d[k]]));
      if (!profile.first_name && !profile.last_name && r.full_name && !r.full_name.includes('@')) profile.first_name = r.full_name;
      if (d.bsb || d.account_number) skip('bank details (payments are suspended, so they were not copied)');
      if (d.avatar_url) skip('profile pictures (files are not in the export)');
      const strikes = (d.strikes || []).map((s) => ({ ...s, suspended_until: null }));
      if (strikes.length && d.suspension_end_date) strikes.at(-1).suspended_until = dateOf(d.suspension_end_date).toISOString();
      const standing = { ...consequences(strikes) };
      for (const k of ['reputation_score', 'reputation_breakdown', 'reputation_level']) if (d[k] !== undefined) standing[k] = d[k];
      const role = d.user_role || (r.role === 'admin' ? 'admin' : 'voter');
      const voterId = d.voter_id && !byVoterId.has(d.voter_id) ? d.voter_id : null;
      const { rows: [user] } = await db.query(
        `insert into users (id, email, email_verified_at, confirmed_at, voter_id, user_role, standing, change_history, profile, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $3) on conflict (email) do nothing returning *`,
        [newId(email), email, r.created_date, d.confirmation_verified || d.account_validated ? r.created_date : null, voterId, role, standing,
          JSON.stringify(d.change_history || []), profile]);
      if (!user) throw new Error('A member in the export already has an account here. Import into a new, empty Pollee.');
      if (r.status && !/^active$/i.test(r.status)) report.check.push(`${displayName(user)} <${email}>: account status was "${r.status}"`);
      byEmail.set(email, user); byId.set(user.id, user);
      if (voterId) byVoterId.set(voterId, user);
      count('members');
      if (role !== 'voter') report.check.push(`${displayName(user)} <${email}>: ${role}`);
    }
    const authorOf = (r) => byId.get(ids.get(String(r.created_by_id || '').toLowerCase())) || byEmail.get(String(r.created_by || '').toLowerCase());

    // Everything except votes.
    const polls = new Map();
    for (const [entity, rows] of Object.entries(tables)) {
      if (entity === 'User' || entity === 'Vote') continue;
      for (const r of rows) {
        const data = relink(r.data);
        for (const k of DROP[entity] || []) delete data[k];
        const by = authorOf(r) || (entity === 'Comment' && byEmail.get(String(data.user_email || '').toLowerCase()));
        if (entity === 'Delegation' && !(byId.has(data.delegator_user_id) && byId.has(data.delegate_user_id))) { skip('delegations where a member could not be matched to an account'); continue; }
        if (entity === 'Conversation') data.participant_names = (data.participant_names || []).map(({ user_id, name }) => ({ user_id, name }));
        if (entity === 'Comment' && String(data.user_name || '').includes('@')) data.user_name = by ? displayName(by) : 'Member';
        if (data.file_uri || data.attachment) { delete data.file_uri; delete data.attachment; skip('attached files (files are not in the export)'); }
        if (/^(?!https?:\/\/)/i.test(data.url || '') && data.url) { delete data.url; skip('links that are not web addresses'); }
        if (entity === 'Poll') {
          data.options = (data.options || []).map((o) => ({ id: String(o.id), label: String(o.label || '').trim() }));
          data.moderation_status ||= 'approved';
          data.budget_editors = (data.budget_editors || []).map((e) => byId.get(e?.user_id) || byEmail.get(String(e?.email || '').toLowerCase())).filter(Boolean)
            .map((u) => ({ user_id: u.id, name: displayName(u) }));
        }
        const { rows: [saved] } = await db.query(
          `insert into records (id, entity, created_by, data, created_at, updated_at) values ($1, $2, $3, $4, $5, $6) on conflict do nothing returning *`,
          [ids.get(r.id), entity, by?.id || null, data, r.created_date, r.updated_date || r.created_date]);
        if (!saved) { skip(`repeated ${entity} records`); continue; }
        count(entity);
        if (entity === 'Poll') polls.set(saved.id, saved);
        if (entity === 'Infomarian') report.check.push(`${data.full_name || 'No name'} <${data.user_email || 'no email'}>: Infomarian (${data.status || 'no status'})`);
        if (entity === 'Franchise') report.check.push(`${data.owner_email || 'no email'}: runs ${data.franchise_name || 'an unnamed constituency'}`);
      }
    }

    // Votes, replayed in the order they were cast through the same rules as new ones.
    const delegations = (tables.Delegation || []).map((d) => ({ ...relink(d.data), since: d.created_date }));
    // The votes export says how many votes someone carried, not whose. Where their delegations
    // at that moment account for exactly that number, those people are the answer. Otherwise
    // only the member's own vote is counted, and the report says so.
    const carriedBy = (user, poll, vote) => {
      const wanted = (vote.data.delegated_votes_count || 1) - 1;
      if (wanted < 1) return [];
      const held = delegations.filter((d) => d.status !== 'pending' && d.delegate_user_id === user.id && d.since <= vote.created_date
        && (!d.verified_date || dateOf(d.verified_date) <= vote.created_date) && (d.delegation_type === 'open' || d.poll_id === poll.id));
      for (const set of [held, held.filter((d) => d.status === 'verified')]) {
        const people = new Set(set.map((d) => byId.get(d.delegator_user_id)).filter((p) => p && p.id !== user.id));
        if (people.size === wanted) return [...people];
      }
      left['delegated votes whose owners could not be identified'] = (left['delegated votes whose owners could not be identified'] || 0) + wanted;
      return [];
    };
    let changed = 0;
    for (const r of [...(tables.Vote || [])].sort((a, b) => a.created_date - b.created_date || a.id.localeCompare(b.id))) {
      const d = relink(r.data);
      if (d.status !== 'verified') { skip(`votes marked ${d.status || 'without a status'}`); continue; }
      const poll = polls.get(d.poll_id);
      if (!poll) { skip('votes on polls that no longer exist'); continue; }
      const index = poll.data.options.findIndex((o) => o.id === String(d.poll_item_id));
      if (index < 0 || index > 2) { skip('votes for an option the poll does not have'); continue; }
      const user = authorOf(r) || byVoterId.get(d.voter_id) || byId.get(d.voter_id);
      if (!user) { skip('votes from accounts that no longer exist'); continue; }
      const { changing } = await fileSubmission(db, poll, { user, index, delegators: carriedBy(user, poll, r), at: r.created_date, imported: true });
      count('votes cast');
      if (changing) changed++;
    }
    if (tables.Vote) {
      const { rows: [{ n }] } = await db.query('select count(*)::int as n from ballots where not superseded');
      report.added['votes that count'] = n;
      if (changed) report.notes.push(`Changed votes now counted once: ${changed}`);
    }
    for (const [why, n] of Object.entries(left)) report.notes.push(`Left out: ${n} ${why}`);
    if (!apply) throw Object.assign(new Error('check only'), { checkOnly: true });
  };
  // Always run for real, then undo it unless --apply was given, so the check is exact.
  await transaction(work).catch((error) => { if (!error.checkOnly) throw error; });
  return report;
}

async function main() {
  const [folder] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const apply = process.argv.includes('--apply');
  if (!folder) { console.error('Usage: npm run import -- <folder of CSV files> [--apply]'); return 2; }
  const names = (await readdir(folder)).filter((f) => /\.(csv|tsv|txt)$/i.test(f)).sort();
  const files = await Promise.all(names.map(async (name) => ({ name: basename(name), text: await readFile(join(folder, name), 'utf8') })));
  const { tables, problems, notes } = await readTables(files);
  if (problems.length) {
    console.error(`Nothing was saved. Problems found: ${problems.length}\n`);
    for (const p of problems.slice(0, 40)) console.error(`  ${p}`);
    return 1;
  }
  await migrate();
  const report = await importTables(tables, { apply });
  console.log(apply ? 'Imported:' : 'Check passed. Nothing was saved. This is what would be added:');
  for (const [what, n] of Object.entries(report.added)) console.log(`  ${what}: ${n}`);
  if (notes.length + report.notes.length) console.log(`\nNotes:\n${[...notes, ...report.notes].map((n) => `  ${n}`).join('\n')}`);
  if (report.check.length) console.log(`\nThe old app let members add themselves to some of these lists. Check that each belongs:\n${report.check.map((n) => `  ${n}`).join('\n')}`);
  console.log(apply ? '\nMembers choose a new password with "Forgot password". Now delete the CSV files.' : '\nRun it again with --apply to save it.');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exitCode = await main().catch((error) => { console.error(`Nothing was saved. ${error.message}`); return 1; });
  await pool.end();
}
