// Direct messages, comment sharing, claps and strikes.
import { config } from './config.js';
import { one, query, transaction } from './db.js';
import { fail } from './errors.js';
import { checkAttachment } from './files.js';
import { notify } from './mail.js';
import { flatten } from './records.js';
import { addReputation, canContact, displayName, isAdmin, isModerator, mayComment, withRoles } from './users.js';

const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const memberById = async (id) => (UUID.test(id || '') && await withRoles(await one('select * from users where id = $1 and confirmed_at is not null', [id])))
  || fail(404, 'Member not found');
const insert = async (db, entity, by, data) =>
  (await db.query('insert into records (entity, created_by, data) values ($1, $2, $3) returning *', [entity, by, data])).rows[0];

const needVoice = (user) => { if (!mayComment(user)) fail(403, 'Your part in conversations is currently suspended'); };
const needContact = (a, b) => { if (!canContact(a, b)) fail(403, 'You cannot message this member'); };

async function conversationBetween(db, a, b, { subject = '', pollId = null } = {}) {
  const pair = [a.id, b.id].sort();
  await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`talk:${pair}`]);
  const open = (await db.query(
    `select * from records where entity = 'Conversation' and data->'participants' ?& $1 and jsonb_array_length(data->'participants') = 2
        and data->>'status' is distinct from 'closed' limit 1`, [pair])).rows[0];
  if (open) return { row: open, reused: true };
  const row = await insert(db, 'Conversation', a.id, {
    participants: [a.id, b.id], participant_names: [a, b].map((m) => ({ user_id: m.id, name: displayName(m) })),
    initiator_id: a.id, subject: String(subject || '').slice(0, 200), related_poll_id: pollId, status: 'active',
    last_message_at: new Date().toISOString(), last_message_preview: '', last_sender_id: a.id,
  });
  return { row, reused: false };
}

async function post(db, conversation, from, content, attachment = null) {
  const message = await insert(db, 'Message', from.id, {
    conversation_id: conversation.id, sender_id: from.id, sender_name: displayName(from), content, attachment, participants: conversation.data.participants,
  });
  await db.query('update records set data = data || $2, updated_at = now() where id = $1', [conversation.id, {
    last_message_at: message.created_at, last_message_preview: (content || attachment?.name || '').slice(0, 100), last_sender_id: from.id }]);
  return message;
}

async function myConversation(user, id) {
  const row = UUID.test(id || '') && await one(`select * from records where entity = 'Conversation' and id = $1 and data->'participants' ? $2`, [id, user.id]);
  return row || fail(404, 'Conversation not found');
}

export async function startConversation(user, { target_user_id: targetId, subject }) {
  if (!user.confirmed_at) fail(403, 'Confirm your membership first');
  needVoice(user);
  if (targetId === user.id) fail(400, 'Choose another member');
  const target = await memberById(targetId);
  needContact(user, target);
  const { row, reused } = await transaction((db) => conversationBetween(db, user, target, { subject }));
  return { conversation: flatten(row), reused };
}

export async function listMessages(user, { conversation_id: id }) {
  const conversation = await myConversation(user, id);
  const { rows } = await query(
    `select * from (select * from records where entity = 'Message' and data->>'conversation_id' = $1 order by created_at desc limit 500) m order by created_at`, [conversation.id]);
  return { messages: rows.map(flatten) };
}

export async function sendMessage(user, { conversation_id: id, content, attachment }) {
  needVoice(user);
  const conversation = await myConversation(user, id);
  if (conversation.data.status === 'closed') fail(400, 'This conversation is closed');
  const text = String(content || '').trim();
  if (text.length > 10000) fail(400, 'That message is too long');
  if (!text && !attachment) fail(400, 'Write a message first');
  needContact(user, await memberById(conversation.data.participants.find((p) => p !== user.id)));
  const file = attachment && await checkAttachment(user, attachment.file_uri, { mine: true });
  const saved = file ? { name: file.name, file_uri: attachment.file_uri, content_type: file.content_type, size: file.size } : null;
  return { message: flatten(await transaction((db) => post(db, conversation, user, text, saved))) };
}

// ---- Sharing a comment. The person who wrote it decides.
export async function shareComment(user, { target_user_id: targetId, comment_id: commentId, note }) {
  if (!config.commentSharing) fail(403, 'Comment sharing is currently suspended');
  needVoice(user);
  if (targetId === user.id) fail(400, 'Choose another member');
  const comment = UUID.test(commentId || '') && await one(`select * from records where entity = 'Comment' and id = $1 and data->>'moderation_status' = 'approved'`, [commentId]);
  if (!comment) fail(404, 'Comment not found');
  const [target, author] = [await memberById(targetId), await memberById(comment.created_by)];
  needContact(user, target);
  const words = String(note || '').trim().slice(0, 1000);
  if (author.id === user.id) {
    await transaction((db) => deliver(db, user, target, comment, user, words));
    return { ok: true, delivered: true };
  }
  needContact(user, author);
  await transaction(async (db) => {
    const { row: conversation } = await conversationBetween(db, user, author, { subject: 'Request to share your comment', pollId: comment.data.poll_id });
    const waiting = await db.query(`select 1 from records where entity = 'ShareRequest' and data @> $1`, [{ requester_id: user.id, target_id: target.id, comment_id: comment.id, status: 'pending' }]);
    if (waiting.rowCount) fail(409, 'You have already asked to share this comment');
    await insert(db, 'ShareRequest', user.id, {
      requester_id: user.id, requester_name: displayName(user), commenter_id: author.id, target_id: target.id, target_name: displayName(target),
      comment_id: comment.id, poll_id: comment.data.poll_id, comment_content: comment.data.content, note: words, conversation_id: conversation.id, status: 'pending',
    });
    await post(db, conversation, user, `${displayName(user)} would like to share your comment with ${displayName(target)}.\n\n"${comment.data.content}"\n\n${words ? `Their note: ${words}\n\n` : ''}Accept or decline at the top of your Messages page.`);
  });
  notify(author.email, 'Someone would like to share your Pollee comment',
    `Hi ${displayName(author)},\n\n${displayName(user)} would like to share one of your comments with ${displayName(target)}. It will not be shared unless you agree.\n\nAnswer here: ${config.appUrl}/Messages`);
  return { ok: true, consent_required: true };
}

async function deliver(db, from, target, comment, author, note) {
  const { row } = await conversationBetween(db, from, target, { subject: 'Shared comment', pollId: comment.data.poll_id });
  await post(db, row, from, `Comment from ${comment.data.user_name || displayName(author)}:\n\n"${comment.data.content}"\n\n${config.appUrl}/Vote?pollId=${comment.data.poll_id}#comment-${comment.id}${note ? `\n\n${note}` : ''}`);
  return row;
}

export async function answerShare(user, { share_request_id: id, decision }) {
  if (!['accept', 'reject'].includes(decision)) fail(400, 'Choose accept or reject');
  return transaction(async (db) => {
    const request = UUID.test(id || '') && (await db.query(`select * from records where entity = 'ShareRequest' and id = $1 and data->>'commenter_id' = $2 for update`, [id, user.id])).rows[0];
    if (!request) fail(404, 'Request not found');
    if (request.data.status !== 'pending') fail(409, 'You have already answered this request');
    const status = decision === 'accept' ? 'accepted' : 'rejected';
    let delivered = null;
    if (status === 'accepted') {
      const comment = (await db.query(`select * from records where entity = 'Comment' and id = $1`, [request.data.comment_id])).rows[0];
      // They agreed to share the words they were shown, so later edits are not passed on.
      if (!comment || comment.data.content !== request.data.comment_content) fail(409, 'That comment has since changed or been removed');
      delivered = await deliver(db, await memberById(request.data.requester_id), await memberById(request.data.target_id), comment, user, request.data.note);
    }
    await db.query('update records set data = data || $2, updated_at = now() where id = $1', [id, { status, responded_at: new Date().toISOString(), delivery_conversation_id: delivered?.id || null }]);
    const talk = (await db.query('select * from records where id = $1', [request.data.conversation_id])).rows[0];
    if (talk) await post(db, talk, user, status === 'accepted' ? `${displayName(user)} agreed, and the comment has been shared with ${request.data.target_name}.` : `${displayName(user)} declined your request to share their comment.`);
    return { ok: true, status };
  });
}

// ---- Strikes. Everything follows from the list, so removing one removes exactly its effect.
const SUSPENSION_HOURS = [24, 7 * 24];
export function consequences(strikes) {
  const ends = strikes.map((s) => s.suspended_until).filter(Boolean).sort();
  const banned = strikes.length >= 3;
  return { strikes, permanently_banned: banned, suspension_end_date: ends.at(-1) || null };
}

export async function issueStrike(user, { target_type: type, target_id: id, reason, severity }) {
  if (!isModerator(user)) fail(403, 'Moderators only');
  const why = String(reason || '').trim().slice(0, 1000);
  if (!why) fail(400, 'Give a reason');
  if (!UUID.test(id || '')) fail(404, 'Not found');
  const stamp = { moderated_by: user.infomarianIds[0] || user.id, moderation_reason: why, moderation_date: new Date().toISOString() };
  const result = await transaction(async (db) => {
    let memberId = id;
    if (type === 'post' || type === 'comment') {
      const row = (await db.query('select * from records where entity = $1 and id = $2 for update', [type === 'post' ? 'Poll' : 'Comment', id])).rows[0] || fail(404, 'Not found');
      await db.query('update records set data = data || $2, updated_at = now() where id = $1', [id, { ...stamp, moderation_status: 'rejected' }]);
      if (type === 'post') return { target_type: 'post' };
      memberId = row.created_by;
    } else if (type !== 'member') fail(400, 'Choose a comment, post or member');
    const member = memberId && (await db.query('select * from users where id = $1 for update', [memberId])).rows[0];
    if (!member) return { target_type: type, strike_issued: false };
    if (member.id === user.id) fail(400, 'You cannot give yourself a strike');
    if (isAdmin(member) && !isAdmin(user)) fail(403, 'Only administrators can give an administrator a strike');
    const before = member.standing.strikes || [];
    if (type === 'comment' && before.some((s) => s.comment_id === id)) fail(409, 'This comment already has a strike');
    const count = before.length + 1;
    const hours = SUSPENSION_HOURS[count - 1];
    const strike = {
      date: new Date().toISOString(), infomarian_id: stamp.moderated_by, infomarian_name: displayName(user), reason: why,
      severity: ['minor', 'moderate', 'severe'].includes(severity) ? severity : ['minor', 'moderate', 'severe'][Math.min(count, 3) - 1],
      comment_id: type === 'comment' ? id : null, suspended_until: hours ? new Date(Date.now() + hours * 36e5).toISOString() : null,
    };
    await db.query('update users set standing = standing || $2 where id = $1', [member.id, consequences([...before, strike])]);
    const score = await addReputation(db, member.id, -3, 'flagged_content');
    return { target_type: type, strike_issued: true, strike_count: count, reputation_score: score, member,
      consequence: count === 1 ? 'No comments or messages for 24 hours' : count === 2 ? 'No comments or messages for 7 days' : 'No comments or messages' };
  });
  const { member, ...answer } = result;
  if (member) notify(member.email, `Pollee: strike ${Math.min(answer.strike_count, 3)} of 3`,
    `Hi ${displayName(member)},\n\nA moderator has recorded a conduct strike on your account.\n\nReason: ${why}\nEffect: ${answer.consequence}. You can still vote.\nReputation: down 3, now ${answer.reputation_score}.\n\nIf you think this is wrong, you can appeal from the Report page: ${config.appUrl}/IncidentReport`);
  return { ok: true, ...answer };
}

export async function revokeStrike(user, { target_user_id: id, strike_date: date, reason }) {
  if (!isAdmin(user)) fail(403, 'Administrators only');
  if (!UUID.test(id || '')) fail(404, 'Member not found');
  const { member, ...answer } = await transaction(async (db) => {
    const member = (await db.query('select * from users where id = $1 for update', [id])).rows[0] || fail(404, 'Member not found');
    const before = member.standing.strikes || [];
    const revoked = before.find((s) => s.date === date) || fail(404, 'Strike not found');
    const left = before.filter((s) => s !== revoked);
    await db.query('update users set standing = standing || $2, change_history = change_history || $3::jsonb where id = $1', [id, consequences(left), JSON.stringify([{
      date: new Date().toISOString(), changed_by_id: user.id, changed_by_name: displayName(user), changed_by_role: user.user_role, field: 'strikes',
      old_value: `${before.length}`, new_value: `${left.length}`, reason: String(reason || '').slice(0, 1000) || `Revoked: ${revoked.reason}` }])]);
    const score = await addReputation(db, id, 3, 'flagged_content', -1);
    return { member, ok: true, strike_count: left.length, reputation_score: score, revoked_strike: revoked };
  });
  notify(member.email, 'Pollee: a strike has been removed', `Hi ${displayName(member)},\n\nAn administrator has removed a strike from your account, along with its effect.\n\nThe strike was for: ${answer.revoked_strike.reason}\nStrikes remaining: ${answer.strike_count}.`);
  return answer;
}

// ---- A moderator writing to one member by email
export async function emailMember(user, { recipients, subject, message }) {
  if (!isModerator(user)) fail(403, 'Moderators only');
  const text = String(message || '').trim().slice(0, 5000);
  if (!text || !Array.isArray(recipients) || recipients.length !== 1) fail(400, 'Enter one member and a message');
  const member = await one('select * from users where email = $1 and email_verified_at is not null', [String(recipients[0]).trim().toLowerCase()]);
  if (!member) fail(404, 'No member has that email address');
  const sent = await notify(member.email, String(subject || 'A message from Pollee').replace(/[\r\n]+/g, ' ').slice(0, 200), `${text}\n\nSent by ${displayName(user)} through Pollee.`);
  if (!sent) fail(502, 'The email could not be sent. Please try again.');
  return { ok: true, sent: 1 };
}
