// Fills a development database with made-up members, polls and votes.
import { hashPassword } from './auth.js';
import { isProduction } from './config.js';
import { migrate, one, pool, query } from './db.js';
import { castVote } from './votes.js';

if (isProduction) throw new Error('Test data is for development only');
await migrate();
if (await one('select 1 from users limit 1')) {
  console.log('This database already has members in it, so nothing was added.');
} else {
  const password = await hashPassword('pollee-test-only');
  const record = async (entity, data, by = null) =>
    (await one('insert into records (entity, created_by, data) values ($1, $2, $3) returning id', [entity, by, data])).id;
  const hall = await record('Franchise', { franchise_name: 'Test Constituency', postcode: '6000', state: 'WA', status: 'active', owner_email: 'admin@example.org' });
  const people = [];
  for (const [i, name] of ['Admin', 'Ines', 'Bea', 'Col', 'Dev', 'Eve', 'Finn', 'Gus'].entries()) {
    people.push(await one(
      `insert into users (email, password_hash, email_verified_at, confirmed_at, voter_id, user_role, profile)
       values ($1, $2, now(), now(), $3, $4, $5) returning *`,
      [`${name.toLowerCase()}@example.org`, password, `VTEST${i}`, ['admin', 'infomarian'][i] || 'voter',
        { first_name: name, last_name: 'Example', date_of_birth: '1985-03-12', franchise_id: hall, infomarian_id: 'INF-1', language: 'en' }]));
  }
  await record('Infomarian', { user_email: 'ines@example.org', full_name: 'Ines Example', infomarian_id: 'INF-1', franchise_id: hall, status: 'active', moderation_level: ['local'] });
  const questions = ['Should the town hall roof be repaired this year?', 'Should the library open on Sundays?', 'Should the river path be lit at night?'];
  for (const [q, title] of questions.entries()) {
    const id = await record('Poll', {
      title, description: 'A made-up question for testing.', franchise_id: hall, poll_level: 'local', status: 'active', moderation_status: 'approved',
      options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }, { id: 'rts', label: 'RTS' }], end_date: new Date(Date.now() + 30 * 864e5).toISOString(),
      discussion_status: 'open', budget_enabled: true, budget_status: 'draft', budget_lines: [], assigned_infomarians: ['INF-1'],
    }, people[0].id);
    for (const [i, person] of people.slice(1).entries()) await castVote(person, { poll_id: id, poll_item_id: ['1', '2', '1', '1', 'rts', '1', '2'][(i + q) % 7] });
  }
  console.log('Added test data. Sign in as admin@example.org, ines@example.org or bea@example.org, password: pollee-test-only');
}
await pool.end();
