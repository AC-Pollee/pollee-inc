import { limit } from './auth.js';
import { one, query } from './db.js';
import { fail } from './errors.js';
import { find } from './records.js';

const MB = 1024 * 1024;
export const MAX_UPLOAD = 25 * MB;
const MAX_PER_MEMBER = 250 * MB;
const PATH = /^\/api\/files\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/;

// The type comes from the file's own first bytes, never from its name or what the
// browser claims. Anything that could run as a web page is not on the list.
function typeOf(b, claimed) {
  const ascii = (from, to) => b.subarray(from, to).toString('latin1');
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (ascii(0, 4) === 'GIF8') return 'image/gif';
  if (ascii(0, 5) === '%PDF-') return 'application/pdf';
  if (ascii(0, 4) === 'RIFF') return { WEBP: 'image/webp', WAVE: 'audio/wav' }[ascii(8, 12)];
  if (ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return 'audio/mpeg';
  if (ascii(4, 8) === 'ftyp') return claimed?.startsWith('audio/') ? 'audio/mp4' : 'video/mp4';
  if (b.readUInt32BE(0) === 0x1a45dfa3) return claimed?.startsWith('audio/') ? 'audio/webm' : 'video/webm';
  return undefined;
}

export async function upload(user, { bytes, name, claimed, isPublic }) {
  if (bytes.length < 12) fail(400, 'That file is empty');
  if (bytes.length > MAX_UPLOAD) fail(413, 'Files can be up to 25 MB');
  const type = typeOf(bytes, claimed) || fail(415, 'Use an image, PDF, audio or video file');
  if (isPublic && !type.startsWith('image/') && type !== 'application/pdf') fail(415, 'Use an image or a PDF');
  limit(`upload:${user.id}`, 40, 15);
  const { used } = await one('select coalesce(sum(size), 0)::bigint as used from files where owner_id = $1', [user.id]);
  if (Number(used) + bytes.length > MAX_PER_MEMBER) fail(413, 'You have used all your file space');
  const cleanName = String(name || 'file').replace(/[^\p{L}\p{N}. _()-]/gu, '_').slice(0, 150);
  const row = await one(`insert into files (owner_id, name, content_type, size, is_public, bytes) values ($1, $2, $3, $4, $5, $6) returning id`,
    [user.id, cleanName, type, bytes.length, !!isPublic, bytes]);
  return `/api/files/${row.id}`;
}

// A private file opens for its owner, and for whoever may read something it is attached to.
async function canRead(user, file, uri) {
  if (file.is_public) return true;
  if (!user) return false;
  if (file.owner_id === user.id) return true;
  for (const [entity, filter] of [
    ['DiscussionEvidence', { file_uri: uri }], ['ContentLibraryItem', { file_uri: uri }], ['Message', { attachment: { file_uri: uri } }],
  ]) if ((await find(user, entity, { filter, limit: 1 })).length) return true;
  return false;
}

export async function open(user, id) {
  const uri = `/api/files/${id}`;
  const file = PATH.test(uri) && await one('select id, owner_id, name, content_type, size, is_public from files where id = $1', [id]);
  if (!file || !await canRead(user, file, uri)) fail(404, 'File not found');
  return { ...file, bytes: (await query('select bytes from files where id = $1', [id])).rows[0].bytes };
}

// Call before saving anything that points at a file, so nobody can attach one they cannot open.
export async function checkAttachment(user, uri, { mine = false } = {}) {
  const id = PATH.exec(uri || '')?.[1] || fail(400, 'That file was not found');
  const file = await one('select id, owner_id, name, content_type, size, is_public from files where id = $1', [id]);
  if (!file || (mine ? file.owner_id !== user.id : !await canRead(user, file, uri))) fail(400, 'That file was not found');
  return file;
}
export const isFilePath = (uri) => PATH.test(uri || '');
