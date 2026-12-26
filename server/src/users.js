import { one, query } from './db.js';
import { fail } from './errors.js';

const ADMIN_ROLES = ['admin', 'master_franchiser', 'franchise_manager'];

// Everything a member may change about themselves. Anything else is ignored.
const SELF_EDITABLE = [
  'first_name', 'last_name', 'date_of_birth', 'franchise_id', 'infomarian_id', 'phone_number',
  'bsb', 'account_number', 'account_name', 'personal_bio', 'language', 'avatar_url',
];
const LEVELS = [['champion', 751], ['trusted', 501], ['contributor', 251], ['member', 101], ['newcomer', 0]];

export const isAdmin = (user) => !!user && ADMIN_ROLES.includes(user.user_role);
export const isModerator = (user) => isAdmin(user) || user?.user_role === 'infomarian' || (user?.infomarianRecords?.length > 0);

export const displayName = (row) =>
  `${row.profile.first_name || ''} ${row.profile.last_name || ''}`.trim() || 'Member';

export function ageOf(row, today = new Date()) {
  const dob = row?.profile?.date_of_birth;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob || '')) return null;
  const [y, m, d] = dob.split('-').map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return age;
}

// Members aged 12 to 17 can only message each other, or moderators.
export function canContact(a, b) {
  if (isModerator(a) || isModerator(b)) return true;
  const [x, y] = [ageOf(a), ageOf(b)];
  return x !== null && y !== null && (x < 18) === (y < 18);
}

// A suspension covers discussions and messages. It never touches voting (see canVote).
export const mayComment = ({ standing: s }) => !s.permanently_banned && !(s.suspension_end_date && new Date(s.suspension_end_date) > new Date());

export const canVote = (row) => !!row?.confirmed_at && ageOf(row) >= 18;

// The member's own view of their account.
export function toSelf(row) {
  return {
    reputation_score: 100, reputation_level: 'newcomer', reputation_breakdown: {}, strikes: [],
    ...row.standing,
    commenting_restricted: !mayComment(row),
    ...row.profile,
    id: row.id,
    email: row.email,
    full_name: displayName(row),
    role: isAdmin(row) ? 'admin' : 'user',
    user_role: row.user_role,
    voter_id: row.voter_id,
    account_validated: !!row.confirmed_at,
    confirmation_verified: !!row.confirmed_at,
    last_active_at: row.last_active_at,
    created_date: row.created_at,
  };
}

// The moderators' view: never bank details.
export function toDirectory(row) {
  const { bsb, account_number, account_name, ...rest } = toSelf(row);
  return { ...rest, strikes_count: (row.standing.strikes || []).length, change_history: row.change_history };
}

// Adds what the member's Infomarian and constituency records entitle them to.
export async function withRoles(row) {
  if (!row) return null;
  const { rows } = await query(
    `select id, entity, data from records
      where (entity = 'Infomarian' and lower(data->>'user_email') = $1 and data->>'status' is distinct from 'inactive'
                                   and data->>'status' is distinct from 'suspended')
         or (entity = 'Franchise' and lower(data->>'owner_email') = $1)`, [row.email]);
  row.infomarianRecords = rows.filter((r) => r.entity === 'Infomarian');
  row.infomarianIds = row.infomarianRecords.map((r) => r.data.infomarian_id).filter(Boolean);
  row.ownedFranchises = rows.filter((r) => r.entity === 'Franchise').map((r) => r.id);
  return row;
}

const clean = (updates, allowed) => {
  const out = {};
  for (const key of allowed) {
    if (!(key in updates)) continue;
    const value = updates[key];
    if (value !== null && typeof value !== 'string') fail(400, `${key} must be text`);
    if (value && value.length > 5000) fail(400, `${key} is too long`);
    out[key] = value;
  }
  if (out.date_of_birth && !/^\d{4}-\d{2}-\d{2}$/.test(out.date_of_birth)) fail(400, 'Enter your date of birth as DD/MM/YYYY');
  if (out.date_of_birth && Number.isNaN(Date.parse(out.date_of_birth))) fail(400, 'That date of birth is not a real date');
  if (out.avatar_url && !/^\/api\/files\/[0-9a-f-]{36}$/.test(out.avatar_url)) fail(400, 'Upload a picture instead of linking to one');
  return out;
};

export async function updateSelf(user, updates) {
  const patch = clean(updates || {}, SELF_EDITABLE);
  return one('update users set profile = profile || $2 where id = $1 returning *', [user.id, patch]);
}

const MODERATOR_EDITABLE = ['first_name', 'last_name', 'date_of_birth', 'phone_number', 'language', 'franchise_id', 'infomarian_id', 'avatar_url'];

export async function updateMember(caller, id, updates, reason) {
  if (!isModerator(caller)) fail(403, 'Moderators only');
  const target = await one('select * from users where id::text = $1', [String(id)]);
  if (!target) fail(404, 'Member not found');
  if (isAdmin(target) && !isAdmin(caller)) fail(403, 'Only administrators can change an administrator');
  const role = updates.user_role;
  if (role !== undefined && role !== target.user_role) {
    if (!isAdmin(caller)) fail(403, 'Only administrators can change roles');
    if (![...ADMIN_ROLES, 'voter', 'infomarian'].includes(role)) fail(400, 'Unknown role');
  }
  const patch = clean(updates, MODERATOR_EDITABLE);
  const before = { ...target.profile, user_role: target.user_role };
  const after = { ...patch, ...(role === undefined ? {} : { user_role: role }) };
  const changes = Object.keys(after).filter((k) => (before[k] ?? null) !== (after[k] ?? null)).map((field) => ({
    date: new Date().toISOString(), changed_by_id: caller.id, changed_by_name: displayName(caller),
    changed_by_role: caller.user_role, field, old_value: before[field] ?? null, new_value: after[field] ?? null, reason: reason || '',
  }));
  const row = await one(
    `update users set profile = profile || $2, user_role = coalesce($3, user_role), change_history = change_history || $4::jsonb
      where id = $1 returning *`, [target.id, patch, role ?? null, JSON.stringify(changes)]);
  return { user: toDirectory(row), changes };
}

export async function listMembers(caller) {
  if (!isModerator(caller)) fail(403, 'Moderators only');
  const { rows } = await query('select * from users where email_verified_at is not null order by created_at desc');
  return rows.map(toDirectory);
}

// Any member can look for another by name. Email and standing are for moderators.
export async function searchMembers(caller, text) {
  const q = String(text || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const { rows } = await query(
    `select * from users where confirmed_at is not null and id <> $1
        and (lower(concat_ws(' ', profile->>'first_name', profile->>'last_name')) like $2 or ($3 and email like $2) or email = $4)
      order by profile->>'first_name' limit 50`, [caller.id, like, isModerator(caller), q]);
  const visible = rows.filter((r) => canContact(caller, r)).slice(0, 10);
  return visible.map((r) => isModerator(caller)
    ? { ...toDirectory(r), name: displayName(r), role: r.user_role }
    : { id: r.id, name: displayName(r), full_name: displayName(r), role: r.user_role, user_role: r.user_role });
}

export async function addReputation(db, userId, points, key, step = 1) {
  const row = (await db.query('select standing from users where id = $1 for update', [userId])).rows[0];
  if (!row) return null;
  const s = row.standing;
  const score = Math.max(0, Math.min(1000, (s.reputation_score ?? 100) + points));
  const breakdown = { ...s.reputation_breakdown, [key]: Math.max(0, (s.reputation_breakdown?.[key] || 0) + step) };
  await db.query('update users set standing = standing || $2 where id = $1', [userId, {
    reputation_score: score, reputation_breakdown: breakdown, reputation_level: LEVELS.find(([, min]) => score >= min)[0],
  }]);
  return score;
}
