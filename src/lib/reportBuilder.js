import { pollee } from '@/api/client';

const SHARE = { infomarian: 0.3, association: 0.1, infrastructure: 0.1, gst: 0.05 };
const round = (n) => Math.round(n * 100) / 100;

// Loads data for the range and builds the transparency report (Rules cl.18, 32(4), 55; By-law 1, 5, 6, 11).
export async function buildReport(fromIso, toIso) {
  const range = { $gte: fromIso, $lte: toIso };
  const [votes, polls, delegations, comments, infomarians, measures] = await Promise.all([
    pollee.votes.report(fromIso, toIso),
    pollee.entities.Poll.list('-created_date', 500),
    pollee.entities.Delegation.filter({ created_date: range }, { limit: 1000 }),
    pollee.entities.Comment.filter({ created_date: range }, { limit: 2000 }),
    pollee.entities.Infomarian.list('-created_date', 500),
    pollee.entities.Measure.filter({ created_date: range }, { limit: 1000 }),
  ]);
  const pollItems = polls.items || polls;
  const delItems = delegations.items || delegations;
  const comItems = comments.items || comments;
  const infItems = infomarians.items || infomarians;
  const meaItems = measures.items || measures;
  const { eligible } = votes;

  // The server counts only each member's last formal vote per poll (cl.14(4)).
  const pollRows = pollItems.map(p => {
    const rows = votes.polls.filter(r => r.poll_id === p.id);
    const sum = (key, binding) => rows.filter(r => !binding || r.binding === binding).reduce((s, r) => s + r[key], 0);
    const yes = sum('votes', 'yes'), no = sum('votes', 'no'), rts = sum('votes', 'rts');
    const total = yes + no + rts;
    const delegated = sum('delegated');
    const informal = 0; // the server refuses informal votes when they are cast
    const changes = sum('changes');
    const carried = total > 0 && yes > total / 2;
    const outcome = total === 0 ? '-' : carried ? 'Carried' : rts > no ? 'Returned to proposer' : 'Defeated';
    return { id: p.id, title: p.title, level: p.poll_level, status: p.status, yes, no, rts, total, delegated, informal, changes,
      participation: eligible ? round((total / eligible) * 100) : 0, outcome };
  }).filter(r => r.total > 0 || r.informal > 0);

  const totalVotes = pollRows.reduce((s, r) => s + r.total, 0);
  const money = {
    contributions: round(totalVotes * 0.55),
    infomarian: round(totalVotes * SHARE.infomarian),
    association: round(totalVotes * SHARE.association),
    infrastructure: round(totalVotes * SHARE.infrastructure),
    gst: round(totalVotes * SHARE.gst),
    gratuities: 0, // tips return with the bank layer
  };

  const infoRows = infItems.map(i => {
    const supported = votes.infomarians.find(r => r.infomarian_id === i.infomarian_id)?.votes || 0;
    const hosted = pollItems.filter(p => (p.assigned_infomarians || []).includes(i.infomarian_id) || (p.assigned_infomarians || []).includes(i.id)).length;
    return { name: i.full_name, votes: supported, hosted, fees: round(supported * SHARE.infomarian), gratuity: 0 };
  }).filter(r => r.votes > 0 || r.hosted > 0);

  const pathCount = (p) => meaItems.filter(m => m.path === p).length;
  const sortedByDate = [...pollRows].sort((a, b) => a.total - b.total);
  const sustained = pollRows.length >= 3 && pollRows.slice(-3).every(r => r.participation > 5);

  return {
    eligible, pollRows, money, infoRows, totalVotes, sortedByDate,
    delegation: {
      created: delItems.length,
      verified: delItems.filter(d => d.status === 'verified').length,
      revoked: delItems.filter(d => d.status === 'revoked').length,
      votesViaDelegation: pollRows.reduce((s, r) => s + r.delegated, 0),
    },
    paths: { constituent: pathCount('constituent'), institutional: pathCount('institutional') },
    moderation: {
      comments: comItems.length,
      approved: comItems.filter(c => c.moderation_status === 'approved').length,
      pending: comItems.filter(c => c.moderation_status === 'pending').length,
      flagged: comItems.filter(c => c.moderation_status === 'flagged').length,
      rejected: comItems.filter(c => c.moderation_status === 'rejected').length,
    },
    evaluation: { sustained, delegationUsed: delItems.length > 0 },
  };
}

export function reportToCsv(r, fromIso, toIso) {
  const rows = [
    ['Pollee transparency report', fromIso, toIso],
    [],
    ['Participation record'],
    ['Poll', 'Level', 'Eligible', 'Formal votes', 'Participation %', 'Yes', 'No', 'Return to Sender', 'Informal', 'Via delegation', 'Vote changes', 'Outcome'],
    ...r.pollRows.map(p => [p.title, p.level, r.eligible, p.total, p.participation, p.yes, p.no, p.rts, p.informal, p.delegated, p.changes, p.outcome]),
    [],
    ['Voting contributions (AUD)', r.money.contributions],
    ['Infomarian share', r.money.infomarian], ['Association share', r.money.association],
    ['Infrastructure share', r.money.infrastructure], ['GST', r.money.gst], ['Gratuities', r.money.gratuities],
    [],
    ['Infomarian', 'Polls hosted', 'Votes facilitated', 'Fees', 'Gratuities'],
    ...r.infoRows.map(i => [i.name, i.hosted, i.votes, i.fees, i.gratuity]),
    [],
    ['Delegations created', r.delegation.created], ['Verified', r.delegation.verified], ['Revoked', r.delegation.revoked],
    ['Questions - constituent path', r.paths.constituent], ['Questions - institutional path', r.paths.institutional],
    ['Comments', r.moderation.comments], ['Flagged', r.moderation.flagged], ['Rejected', r.moderation.rejected],
  ];
  return rows.map(row => row.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
}