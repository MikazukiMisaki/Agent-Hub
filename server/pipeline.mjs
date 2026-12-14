import { db, parseJson } from './db.mjs';

export function reworkLimit(value = 0) {
  if (!Number.isInteger(value) || value < 0 || value > 2) throw new Error('Choose 0, 1 or 2 automatic revisions.');
  return value;
}

// Only machine-requested revisions consume the automatic revision budget.
export function nextStep({ stage, text, hasQA, reworks, limit }) {
  if (stage === 'plan') return { next: 'implement' };
  if (stage === 'implement') return { next: hasQA ? 'qa' : 'review' };
  if (!['qa', 'review'].includes(stage)) throw new Error('Unknown workflow stage.');
  const verdict = /^VERDICT: (PASS|CHANGES_REQUESTED)$/i.exec(text.trim().split(/\r?\n/).at(-1).trim());
  if (!verdict) throw new Error('The reviewer returned no clear verdict. Retry the review.');
  if (verdict[1].toUpperCase() === 'CHANGES_REQUESTED') {
    return reworks < reworkLimit(limit) ? { next: 'implement', revise: true } : { hold: true };
  }
  return stage === 'qa' ? { next: 'review' } : { approval: true };
}

// Resolve team roles again before each stage so that disabled or removed agents cannot run.
export function teamPipeline(teamId) {
  const team = db.prepare('SELECT orchestrator_agent_id FROM teams WHERE id=?').get(teamId);
  const members = db.prepare(`SELECT tm.agent_id AS id,tm.role,tm.permissions_json,a.name
    FROM team_members tm JOIN agents a ON a.id=tm.agent_id
    WHERE tm.team_id=? AND a.mode='cli' AND a.enabled=1
    ORDER BY CASE tm.role WHEN 'Worker' THEN 0 WHEN 'Reviewer' THEN 0 ELSE 1 END,tm.created_at,a.name`).all(teamId);
  const plan = members.find((m) => m.id === team?.orchestrator_agent_id);
  const implement = members.find((m) => m.id !== plan?.id && ['Worker', 'Developer'].includes(m.role)
    && parseJson(m.permissions_json, []).includes('repo:write'));
  const review = members.find((m) => m.id !== plan?.id && ['Reviewer', 'QA'].includes(m.role));
  if (!plan || !implement || !review) throw new Error('Team workflow requires three enabled CLI agents: an orchestrator, a worker with write access, and a reviewer or QA.');
  const qa = members.find((m) => m.role === 'QA' && m.id !== plan.id && m.id !== review.id);
  return { plan, implement, qa, review };
}
