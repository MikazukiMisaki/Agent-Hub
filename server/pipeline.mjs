import { db, parseJson } from './db.mjs';

export function reworkLimit(value = 0) {
  if (!Number.isInteger(value) || value < 0 || value > 2) throw new Error('Choose 0, 1 or 2 automatic revisions.');
  return value;
}

// Hub runs these CLIs without an approval for shell commands, so they can only edit files.
const NO_TERMINAL = new Set(['claude', 'gemini', 'grok', 'workbuddy']);
export const hasTerminal = agent => agent.mode !== 'manual' && !NO_TERMINAL.has(agent.provider);

// A manual member that receives a brief and hands files back, such as an agent no CLI can start.
export const takesIntake = agent => agent.mode === 'manual' && !!agent.intake && agent.provider !== 'gemini-web';

// Only machine-requested revisions consume the automatic revision budget.
export function nextStep({ stage, text, hasQA, reworks, limit }) {
  if (stage === 'plan') return { next: 'implement' };
  if (['implement', 'integrate'].includes(stage)) return { next: hasQA ? 'qa' : 'review' };
  if (!['qa', 'review'].includes(stage)) throw new Error('Unknown workflow stage.');
  // Tolerate Markdown and closing punctuation, but still require the verdict alone on the last line.
  const last = text.split(/\r?\n/).map(line => line.replace(/[*_`#>\s]+/g, ' ').trim()).filter(Boolean).at(-1) || '';
  const verdict = /^VERDICT ?[:：] ?(PASS|CHANGES REQUESTED)[.!。]?$/i.exec(last);
  if (!verdict) throw Object.assign(new Error('The reviewer returned no clear verdict. Retry the review.'), { code: 'UNCLEAR_VERDICT' });
  if (verdict[1].toUpperCase() !== 'PASS') {
    return reworks < reworkLimit(limit) ? { next: 'implement', revise: true } : { hold: true };
  }
  return stage === 'qa' ? { next: 'review' } : { approval: true };
}

// Revisions go back to whoever did the work last. A new task starts with the first worker.
export function lastWorker(team, taskId) {
  const run = db.prepare("SELECT agent_id FROM runs WHERE task_id=? AND stage IN ('implement','integrate') AND status='completed' ORDER BY rowid DESC LIMIT 1").get(taskId);
  return team.workers.find(worker => worker.id === run?.agent_id) || team.implement;
}

// Pick another CLI worker for a failed stage. Null means every suitable worker has failed it already.
export function substitute(team, taskId, stage, agentId, terminal = false) {
  const failed = new Set(db.prepare(`SELECT agent_id FROM runs WHERE task_id=? AND stage=? AND status='failed'
    AND agent_id NOT IN (SELECT agent_id FROM runs WHERE task_id=? AND stage=? AND status='completed')`)
    .all(taskId, stage, taskId, stage).map(run => run.agent_id));
  const start = team.workers.findIndex(worker => worker.id === agentId) + 1;
  const order = [...team.workers.slice(start), ...team.workers.slice(0, start)]
    .filter(worker => worker.id !== agentId && worker.mode !== 'manual' && !failed.has(worker.id));
  return order.find(hasTerminal) || (terminal ? null : order[0]) || null;
}

// Resolve team roles again before each stage so that disabled or removed agents cannot run.
export function teamPipeline(teamId) {
  const team = db.prepare('SELECT orchestrator_agent_id FROM teams WHERE id=?').get(teamId);
  const members = db.prepare(`SELECT tm.agent_id AS id,tm.role,tm.permissions_json,a.name,a.provider,a.mode,a.intake
    FROM team_members tm JOIN agents a ON a.id=tm.agent_id
    WHERE tm.team_id=? AND a.enabled=1 AND (a.mode='cli' OR (a.mode='manual' AND a.intake=1 AND a.provider<>'gemini-web'))
    ORDER BY a.mode='cli',CASE tm.role WHEN 'Worker' THEN 0 WHEN 'Reviewer' THEN 0 ELSE 1 END,tm.created_at,a.name`).all(teamId);
  // Members who take work by hand come first as workers. Planning, QA and review always need a CLI.
  const cli = members.filter((m) => m.mode === 'cli');
  const plan = cli.find((m) => m.id === team?.orchestrator_agent_id);
  const workers = members.filter((m) => m.id !== plan?.id && ['Worker', 'Developer'].includes(m.role)
    && parseJson(m.permissions_json, []).includes('repo:write'));
  const implement = workers[0];
  const review = cli.find((m) => m.id !== plan?.id && ['Reviewer', 'QA'].includes(m.role));
  if (!plan || !implement || !review) throw new Error('Team workflow requires three enabled CLI agents: an orchestrator, a worker with write access, and a reviewer or QA. The worker may also be a manual member with work intake switched on.');
  const qa = cli.find((m) => m.role === 'QA' && m.id !== plan.id && m.id !== review.id);
  // Members who may accept work they did not write. The orchestrator only plans, so it can step in last.
  const reviewers = [review, ...cli.filter((m) => m.id !== plan.id && m.id !== review.id && ['Reviewer', 'QA'].includes(m.role)), plan];
  // Joining parallel parts needs a build at hand, so a CLI worker does it where the team has one.
  return { plan, implement, integrate: workers.find((m) => m.mode === 'cli') || implement, workers, qa, review, reviewers };
}

// With automatic acceptance any reviewer may take the review, because the usual one may have written the work.
export function holdsStage(team, stage, agentId, anyReviewer = false) {
  if (anyReviewer && ['qa', 'review'].includes(stage)) return team.reviewers.some(member => member.id === agentId);
  return ['part', 'implement', 'integrate'].includes(stage) ? team.workers.some(worker => worker.id === agentId) : team[stage]?.id === agentId;
}

export const autoAccepts = project => !!(project.auto_accept && project.auto_pipeline);

// Everyone who ran on the files of this task or its parts, even if the run failed halfway.
export function authorsOf(taskId) {
  return new Set(db.prepare(`SELECT DISTINCT agent_id FROM runs WHERE agent_id IS NOT NULL AND stage IN ('','implement','integrate','part')
    AND (task_id=? OR task_id IN (SELECT id FROM tasks WHERE parent_id=?))`).all(taskId, taskId).map(run => run.agent_id));
}

// Choose who checks the work next. A member who wrote any of it never does. Null means nobody is left.
export function independentReviewer(team, taskId, stage) {
  const authors = authorsOf(taskId);
  const free = team.reviewers.filter(member => !authors.has(member.id));
  const review = free.find(member => member.id === team.review.id) || free.find(member => member.id !== team.qa?.id) || free[0];
  const qa = free.find(member => member.id === team.qa?.id && member.id !== review.id);
  if (!review) return null;
  return stage !== 'review' && qa ? { stage: 'qa', agent: qa } : { stage: 'review', agent: review };
}

// Where a rejected result goes. A task given to one member goes back to that member and keeps no stage.
export function reworkTarget(team, taskId, project) {
  if (autoAccepts(project)) {
    const run = db.prepare("SELECT agent_id,stage FROM runs WHERE task_id=? AND stage IN ('','implement','integrate') AND status='completed' ORDER BY rowid DESC LIMIT 1").get(taskId);
    const agent = run?.stage === '' && db.prepare(`SELECT a.id,a.name,a.provider,a.mode,a.intake FROM agents a JOIN team_members m ON m.agent_id=a.id
      WHERE a.id=? AND m.team_id=? AND a.enabled=1`).get(run.agent_id, project.team_id);
    if (agent && (agent.mode === 'cli' || takesIntake(agent))) return { agent, stage: '' };
  }
  return { agent: lastWorker(team, taskId), stage: 'implement' };
}
