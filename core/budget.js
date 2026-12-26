// The budget cycle rules of section 3.12.3. Like ledger.js, this is plain JavaScript with no
// database, server or packages, so any node can work out the same funding line.
//
// It sees published totals only, never an individual's direction or priority points.

// ---------------------------------------------------------------- settings
// Fixed design rules (§3.12.3, §3.12.4) and the rulings of 1 Oct 2026.
// Pass thresholds are NOT here: they are constitutional figures read from ConstitutionalSettings.
const RULES = {
  reserveShare: 0.08,       // §3.12.4(1) contingency reserve
  pointsPerElector: 100,    // §3.12.3 stage 2
  capPerMeasure: 20,        // §3.12.3 stage 2
  sunsetCycles: 2,          // §3.12.4(2)
  ciTolerance: 0.25,        // widest acceptable ± on a costing
  disagreeTolerance: 0.2,   // gap between adversarial estimates that needs a published note
  deficitShare: 0.08,       // borrowing needs at least 8% of all points cast
};
export const DEFAULT_THRESHOLDS = { ordinary: 0.5, borrowing: 0.5, reserve: 0.5, envelope: 2 / 3 };

// ---------------------------------------------------------------- engine (pure functions)
const money = (v) => "$" + Math.round(v).toLocaleString("en-AU");

export function envelopeOf(c, override) {
  const total = override ?? c.envelope;
  const reserve = Math.round(total * RULES.reserveShare);
  const committed = (c.committed ?? []).reduce((a, x) => a + x.amount, 0);
  const charges = (c.deficit_charges ?? []).reduce((a, x) => a + x.amount, 0);
  return { total, reserve, committed, charges, allocable: total - reserve - committed - charges };
}

export function lint(m, all) {
  const out = [];
  if (m.track !== "budget") return out;
  if (!m.cost) {
    out.push({ level: "block", code: "no-cost", text: "No cost estimate. A measure cannot go to the ballot until it is priced; if it cannot be priced within tolerance, route it to a declaratory, procedural or negotiator track." });
    return out;
  }
  if ((m.ci ?? 0) > RULES.ciTolerance)
    out.push({ level: "block", code: "ci-wide", text: `The confidence interval (±${Math.round((m.ci ?? 0) * 100)}%) is wider than the ±${Math.round(RULES.ciTolerance * 100)}% tolerance. Narrow the costing or move the measure to a non-budgetary track.` });
  if (!m.cost2) out.push({ level: "warn", code: "single-estimate", text: "Only one estimate. Adversarial costing asks for a second estimate from a party with the opposite interest (§3.12.5)." });
  else {
    const gap = Math.abs(m.cost2 - m.cost) / Math.min(m.cost, m.cost2);
    if (gap > RULES.disagreeTolerance)
      out.push({ level: "warn", code: "estimates-disagree", text: `The two estimates differ by ${Math.round(gap * 100)}% (${money(m.cost)} and ${money(m.cost2)}). Publish both and record why they differ.` });
  }
  const siblings = all.filter(x => x.id !== m.id && x.track === "budget" && x.proposer === m.proposer && x.topic && x.topic === m.topic);
  if (siblings.length) {
    const total = siblings.reduce((a, x) => a + (x.cost ?? 0), m.cost);
    out.push({ level: "warn", code: "possible-split", text: `${siblings.length + 1} measures on "${m.topic}" from the same proposer, ${money(total)} together. Check this is not one measure divided to pass more easily (§3.12.1).` });
  }
  if (m.borrow)
    out.push({ level: "info", code: "borrowing", text: `Asks to borrow ${money(m.borrow.amount)}, charged to the ${m.borrow.cycle} envelope. Needs priority above the deficit threshold, and the charge goes to its own ballot (§3.12.4).` });
  return out;
}
export const qualified = (m, all) => m.track === "budget" && !lint(m, all).some(c => c.level === "block");

export function direction(m, r, thr) {
  if (!r) return m.track === "budget" ? "not balloted" : "declaratory";
  const total = r.yes + r.no + r.rts;
  if (!total) return "not balloted";
  if (m.track !== "budget") return r.yes / total > thr.ordinary ? "carried" : "not carried";
  if (r.rts > r.yes && r.rts > r.no) return "returned";
  const t = thr[m.question_class ?? "ordinary"] ?? thr.ordinary;
  return r.yes / total > t ? "passed" : "defeated";
}

export function cut(c, all, results, thr, o = {}) {
  const env = envelopeOf(c, o.envelope);
  const pts = (m) => results.get(m.id)?.points ?? 0;
  const totalPoints = all.reduce((a, m) => a + pts(m), 0) || 1;
  const passing = all
.filter(m => qualified(m, all) && direction(m, results.get(m.id), thr) === "passed")
.sort((a, b) => pts(b) - pts(a) || (a.cost - b.cost) || a.id.localeCompare(b.id)); // fixed tie-break
  let left = env.allocable, stopped = false;
  const rows = passing.map(m => {
    const share = pts(m) / totalPoints;
    const canBorrow = !!m.borrow && share >= RULES.deficitShare;
    const borrow = canBorrow && (o.borrowApproved?.[m.id] ?? m.borrow.approved) ? m.borrow.amount : 0;
    const need = m.cost - borrow;
    let status, funded = 0;
    if (!stopped && need <= left) { status = "funded"; funded = need; left -= need; }
    else if (!stopped && left > 0 && (o.consent?.[m.id] ?? m.partial_consent)) {
      status = "partial"; funded = left; left = 0; if (o.fill !== "skip") stopped = true;
    } else { status = "deferred"; if (o.fill !== "skip") stopped = true; }
    return { id: m.id, title: m.title, points: pts(m), share, cost: m.cost, borrow: status === "deferred" ? 0 : borrow, funded, status, canBorrow };
  });
  const marginal = rows.find(r => r.status !== "funded") ?? null;
  return {
    envelope: env, rows, unallocated: left, totalPoints, marginal,
    summary: {
      funded: rows.filter(r => r.status === "funded").length,
      partial: rows.filter(r => r.status === "partial").length,
      deferred: rows.filter(r => r.status === "deferred").length,
      fundedAmount: rows.reduce((a, r) => a + r.funded, 0),
    },
  };
}
