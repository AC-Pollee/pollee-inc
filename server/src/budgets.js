// Budget lines on a poll, and the budget cycle of section 3.12.3.
import { randomUUID } from 'node:crypto';
import { DEFAULT_THRESHOLDS, cut, direction, envelopeOf, lint, qualified } from '../../core/budget.js';
import { transaction } from './db.js';
import { fail } from './errors.js';
import { find } from './records.js';
import { displayName, isModerator } from './users.js';

const amount = (value, message) => {
  const n = value === '' || value === null ? NaN : Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 1e13 ? n : fail(400, message);
};

export async function pollBudget(user, body) {
  const { action, pollId } = body;
  return transaction(async (db) => {
    const row = (await db.query(`select * from records where entity = 'Poll' and id::text = $1 for update`, [pollId])).rows[0] || fail(404, 'Poll not found');
    const poll = row.data;
    const lines = poll.budget_lines || [];
    const moderator = isModerator(user);
    const editor = moderator || (poll.budget_editors || []).some((e) => e.user_id === user.id);
    const needModerator = () => { if (!moderator) fail(403, 'Only an Infomarian or above can do that'); };
    const needEditor = () => { if (!editor) fail(403, 'Only an Infomarian or a nominated budget editor can do that'); };
    const save = async (patch) => { await db.query('update records set data = data || $2, updated_at = now() where id = $1', [row.id, patch]); return { ok: true, ...patch }; };
    const labelOf = (value) => String(value || '').trim().slice(0, 300) || fail(400, 'Name the budget line');
    const stamp = { entered_by_id: user.id, entered_by_name: displayName(user), entered_at: new Date().toISOString() };

    switch (action) {
      case 'toggle': needModerator(); return save({ budget_enabled: !!body.enabled });
      case 'setEnvelope':
        needModerator();
        return save({ budget_envelope: body.skipped ? null : amount(body.envelope, 'Enter the envelope in dollars'), budget_envelope_set: true });
      case 'setEditors': {
        needModerator();
        const ids = [...new Set((Array.isArray(body.editors) ? body.editors : []).map((e) => String(e?.user_id || '')))].slice(0, 50);
        const { rows } = await db.query('select * from users where id::text = any($1) and confirmed_at is not null', [ids]);
        return save({ budget_editors: rows.map((r) => ({ user_id: r.id, name: displayName(r) })) });
      }
      case 'addLine': {
        if (!editor && row.created_by !== user.id) needEditor();
        if (lines.length >= 200) fail(400, 'That is the most lines a budget can have');
        const line = { id: randomUUID(), label: labelOf(body.label), cost: null, ci: null, locked: false, entered_by_id: null, entered_by_name: null, entered_at: null };
        return { ...await save({ budget_lines: [...lines, line], budget_status: 'draft' }), line };
      }
      case 'updateLine': case 'removeLine': {
        needEditor();
        const line = lines.find((l) => l.id === body.lineId) || fail(404, 'Budget line not found');
        if (body.locked !== undefined) needModerator();
        if (line.locked && body.locked === undefined) fail(409, 'This line is locked. Unlock it before changing it.');
        if (action === 'removeLine') return save({ budget_lines: lines.filter((l) => l !== line), budget_status: 'draft' });
        const next = { ...line };
        if (body.label !== undefined) next.label = labelOf(body.label);
        if (body.cost !== undefined) Object.assign(next, stamp, { cost: amount(body.cost, 'Enter the cost in dollars') });
        if (body.ci !== undefined) next.ci = body.ci === null ? null : amount(body.ci, 'Enter a percentage from 0 to 100');
        if (next.ci > 100) fail(400, 'Enter a percentage from 0 to 100');
        if (body.locked !== undefined) {
          next.locked = !!body.locked;
          if (next.locked && !(next.cost > 0)) fail(400, 'Enter a dollar figure before locking this line');
          if (next.locked) Object.assign(next, stamp);
        }
        return { ...await save({ budget_lines: lines.map((l) => (l === line ? next : l)), budget_status: 'draft' }), line: next };
      }
      case 'finalise': {
        needModerator();
        if (!lines.length) fail(400, 'Add at least one budget line first');
        const missing = lines.filter((l) => !(l.cost > 0)).length;
        if (missing) fail(400, `Lines still needing a figure: ${missing}`);
        return { ...await save({ budget_status: 'finalised' }), total: lines.reduce((sum, l) => sum + l.cost, 0) };
      }
      default: return fail(400, 'Unknown action');
    }
  });
}

export async function budgetCycle(user, body) {
  const [cycle] = await find(user, 'Cycle', { filter: { id: body.cycleId } });
  if (!cycle) fail(404, 'Cycle not found');
  const [measures, published, settings] = await Promise.all([
    find(user, 'Measure', { filter: { cycle_id: cycle.id } }), find(user, 'Result', { filter: { cycle_id: cycle.id } }),
    find(user, 'ConstitutionalSettings', { sort: '-effective_from', limit: 1 })]);
  const results = new Map(published.map((r) => [r.measure_id, r]));
  const thresholds = { ...DEFAULT_THRESHOLDS, ...settings[0]?.thresholds };
  const frozen = !!cycle.ballot_opens_at && Date.now() >= Date.parse(cycle.ballot_opens_at);
  const measure = () => measures.find((m) => m.id === body.measureId) || fail(404, 'Measure not found in this cycle');
  const checked = (m, all = measures) => ({ qualified: qualified(m, all), checks: lint(m, all) });
  const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

  switch (body.action) {
    case 'envelope': return { envelope: envelopeOf(cycle), committed: cycle.committed ?? [], deficitCharges: cycle.deficit_charges ?? [] };
    case 'checkMeasure': { const m = measure(); return { id: m.id, title: m.title, frozen, ...checked(m) }; }
    case 'agenda': return { frozen, measures: measures.map((m) => ({ id: m.id, title: m.title, proposer: m.proposer, path: m.path, track: m.track, status: m.status ?? null,
      rough_cost: m.rough_cost ?? null, cost: m.cost ?? null, ci: m.ci ?? null, cost2: m.cost2 ?? null, ...checked(m) })) };
    case 'direction': return { thresholds, thresholdsSource: settings[0]?.source_ballot ?? 'default', measures: measures.map((m) => {
      const r = results.get(m.id);
      return { id: m.id, title: m.title, yes: r?.yes ?? null, no: r?.no ?? null, rts: r?.rts ?? null, result: direction(m, r, thresholds) };
    }) };
    case 'cut': return { thresholds, ...cut(cycle, measures, results, thresholds, { fill: body.fill }) };
    case 'whatIf': {
      const pass = number(body.passThreshold);
      if (pass !== undefined && (pass <= 0 || pass >= 1)) fail(400, 'The pass threshold is a fraction between 0 and 1');
      const envelope = number(body.envelope);
      if (envelope < 0) fail(400, 'The envelope cannot be negative');
      const scenario = { ...thresholds, ...(pass === undefined ? {} : { ordinary: pass }) };
      return { whatIf: true, note: 'Scenario only. Nothing has been changed.', thresholds: scenario,
        ...cut(cycle, measures, results, scenario, { envelope, fill: body.fill, consent: body.consent, borrowApproved: body.borrowApproved }) };
    }
    case 'saveCosting': {
      if (!isModerator(user)) fail(403, 'Only an Infomarian can save a costing');
      if (frozen) fail(409, 'The ballot has opened, so costings are frozen. A changed cost needs a new measure or a deferral.');
      const m = measure();
      if (m.track !== 'budget') fail(409, 'This measure is not on the budget track');
      const [cost, ci, cost2] = [number(body.cost), number(body.ci), number(body.cost2)];
      if (!(cost > 0)) fail(400, 'Enter the cost in dollars');
      if (!(ci >= 0 && ci <= 100)) fail(400, 'Enter the plus-or-minus percentage, 0 to 100');
      if (cost2 !== undefined && !(cost2 > 0)) fail(400, 'Enter the second estimate in dollars');
      const patch = { cost, ci: ci / 100, cost2: cost2 ?? null, cost_source: String(body.source || '').slice(0, 500), status: m.status === 'cultivating' ? 'costed' : m.status ?? null };
      const version = await transaction(async (db) => { // every version is kept (section 3.4)
        await db.query('select 1 from records where id = $1 for update', [m.id]);
        const { rows: [{ n }] } = await db.query(`select count(*)::int + 1 as n from records where entity = 'Costing' and data->>'measure_id' = $1`, [m.id]);
        await db.query(`insert into records (entity, created_by, data) values ('Costing', $1, $2)`, [user.id, { measure_id: m.id, cycle_id: cycle.id, version: n, cost, ci: ci / 100,
          cost2: cost2 ?? null, source: patch.cost_source, infomarian_id: user.infomarianIds[0] || user.id, infomarian_name: displayName(user) }]);
        await db.query('update records set data = data || $2, updated_at = now() where id = $1', [m.id, patch]);
        return n;
      });
      const now = { ...m, ...patch };
      return { saved: true, version, ...checked(now, measures.map((x) => (x.id === m.id ? now : x))) };
    }
    default: return fail(400, 'Unknown action');
  }
}
