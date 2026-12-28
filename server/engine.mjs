import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { db, dataDir, newId, nowIso, publicTask, recordEvent, runStage } from './db.mjs';
import { runAgent, recoverInterruptedRuns, stopRun, getRunningRun } from './adapters.mjs';
import { runCommand, slug } from './util.mjs';
import { authorsOf, autoAccepts, holdsStage, reworkLimit, takesIntake, teamPipeline } from './pipeline.mjs';
import { checkCommand, checkDue, checkTimeout, runCheck } from './check.mjs';
import { offerToMember } from './intake.mjs';
import { pumpParts } from './parallel.mjs';
import { OWNER, ownerAcceptance, ownerCheckInput, sendToReview, setOwnerCheck } from './acceptance.mjs';
import { assertGitIdle } from './git.mjs';
import { checkReport, fetchBase, pumpDeliveries, rework, validateDelivery } from './delivery.mjs';

const MAX_PARALLEL = Math.max(1, Number(process.env.AGENT_HUB_MAX_PARALLEL || 4));
const activeTasks = new Set();
const syncFailures = new Map();
let emit = () => {};
let queueTimer;
let githubTimer;

const transitions = {
  draft: new Set(['queued', 'cancelled']),
  queued: new Set(['running', 'waiting_member', 'paused', 'cancelled', 'failed']),
  running: new Set(['paused', 'cancelled', 'awaiting_review', 'awaiting_approval', 'failed']),
  waiting_member: new Set(['paused', 'cancelled']),
  paused: new Set(['queued', 'cancelled']),
  failed: new Set(['queued', 'cancelled']),
  awaiting_review: new Set(['queued', 'cancelled', 'awaiting_approval', 'changes_requested', 'completed']),
  awaiting_approval: new Set(['queued', 'cancelled', 'changes_requested', 'completed']),
  changes_requested: new Set(['queued', 'cancelled']),
  completed: new Set(),
  cancelled: new Set(),
  waiting_parts: new Set(['cancelled']),
};

function setStatus(taskId, next, actor = 'Human Owner', detail = '') {
  const task = db.prepare('SELECT status FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  if (task.status !== next && !transitions[task.status]?.has(next)) throw new Error(`不允许从 ${task.status} 切换到 ${next}`);
  db.prepare('UPDATE tasks SET status=?,updated_at=? WHERE id=?').run(next, nowIso(), taskId);
  if (detail) recordEvent(taskId, 'status_changed', actor, detail);
  emit('task.updated', { taskId });
}

export function initializeEngine(broadcast) {
  emit = broadcast;
  recoverInterruptedRuns();
  if (queueTimer) clearInterval(queueTimer);
  queueTimer = setInterval(() => { pumpDeliveries(emit); void pumpParts(emit); void pumpQueue(); }, 1200);
  queueTimer.unref?.();
  if (githubTimer) clearInterval(githubTimer);
  githubTimer = setInterval(() => void pollGitHub(), 60_000);
  githubTimer.unref?.();
  void pumpQueue();
}

async function pollGitHub() {
  const projects = db.prepare('SELECT id, name FROM projects WHERE auto_sync=1 AND github_repo IS NOT NULL').all();
  for (const project of projects) {
    try {
      const { syncProject } = await import('./github.mjs');
      await syncProject(project.id, emit);
      syncFailures.delete(project.id);
    } catch (error) {
      // The timer repeats every few minutes. Record a failure once, until it changes or a sync succeeds.
      if (syncFailures.get(project.id) === error.message) continue;
      syncFailures.set(project.id, error.message);
      recordEvent(null, 'github_sync_failed', 'Agent Hub', `${project.name}: ${error.message}`);
      emit('activity.updated', {});
    }
  }
}

async function pumpQueue() {
  if (activeTasks.size >= MAX_PARALLEL) return;
  const candidates = db.prepare(`SELECT t.id,t.agent_id,t.max_attempts,t.attempts,t.check_pending
    FROM tasks t LEFT JOIN agents a ON a.id=t.agent_id
    WHERE t.status='queued' AND t.retry_at<=? AND (t.check_pending=1 OR (a.enabled=1
      AND (a.mode='cli' OR (a.mode='manual' AND a.intake=1 AND a.provider<>'gemini-web'))))
    ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, t.created_at ASC`).all(nowIso());
  for (const task of candidates) {
    if (activeTasks.size >= MAX_PARALLEL) break;
    if (activeTasks.has(task.id)) continue;
    if (!task.check_pending && task.attempts >= task.max_attempts) {
      setStatus(task.id, 'failed', 'Agent Hub', '达到自动重试次数上限，请检查日志后手动重新派遣。');
      continue;
    }
    activeTasks.add(task.id);
    void prepareAndRun(task.id, task.agent_id).finally(() => {
      activeTasks.delete(task.id);
      emit('queue.updated', { active: activeTasks.size });
      void pumpQueue();
    });
  }
}

// Git takes repository locks while adding a worktree, so parallel parts take turns.
let worktreeTurn = Promise.resolve();
function ensureWorktree(taskId) {
  const turn = worktreeTurn.then(() => addWorktree(taskId));
  worktreeTurn = turn.catch(() => {});
  return turn;
}

async function addWorktree(taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
  if (task.worktree && existsSync(task.worktree)) return task;
  const directory = path.join(dataDir, 'worktrees', task.id);
  const branch = `agent-hub/${task.id.slice(0, 8)}-${slug(task.title)}`;
  mkdirSync(path.dirname(directory), { recursive: true });
  const base = task.parent_id ? task.base_sha : project.auto_delivery && (task.stage || autoAccepts(project)) ? await fetchBase(project) : project.base_ref;
  await runCommand('git', ['worktree', 'add', '-b', branch, directory, base], { cwd: project.path, timeout: 60_000 });
  const sha = (await runCommand('git',['rev-parse','HEAD'],{cwd:directory})).stdout;
  db.prepare('UPDATE tasks SET worktree=?,branch=?,base_sha=?,updated_at=? WHERE id=?').run(directory, branch,sha, nowIso(), taskId);
  recordEvent(taskId, 'worktree_created', 'Agent Hub', `创建隔离分支 ${branch}`);
  emit('task.updated', { taskId });
  return db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
}

export async function prepareTaskWorktree(taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  if (task.status === 'running') throw new Error('任务正在运行，不能同时准备人工 Worktree。');
  await ensureWorktree(taskId);
  recordEvent(taskId, 'manual_workspace_prepared', 'Human Owner', '已准备隔离 Worktree，等待人工 Agent 接手。');
  emit('task.updated', { taskId });
  return getTask(taskId);
}

async function prepareAndRun(taskId, agentId, review = false) {
  try {
    await ensureWorktree(taskId);
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
    const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
    if (await checkDue(task, project)) return await runCheck({ taskId, emit });
    const current = db.prepare('SELECT status,agent_id,stage FROM tasks WHERE id=?').get(taskId);
    if (current?.status !== 'queued' || current.agent_id !== agentId) return;
    const automatic = autoAccepts(project);
    if (automatic && ['qa', 'review'].includes(current.stage) && authorsOf(taskId).has(agentId)) {
      // Someone turned the switch on, or moved the task, after an author became the reviewer.
      sendToReview(task, project, 'Agent Hub', current.stage === 'review' ? 'review' : '');
      return emit('task.updated', { taskId });
    }
    if (current.stage && !holdsStage(teamPipeline(project.team_id), current.stage, agentId, automatic)) {
      throw new Error('Team roles changed. Check the workflow and reassign this task.');
    }
    const agent = db.prepare('SELECT * FROM agents WHERE id=?').get(agentId);
    if (takesIntake(agent)) return await offerToMember(task, agent, emit);
    await runAgent({ taskId, agentId, review: review || ['qa', 'review'].includes(current.stage), emit });
  } catch (error) {
    const current = db.prepare('SELECT status FROM tasks WHERE id=?').get(taskId);
    if (current && current.status !== 'cancelled' && current.status !== 'paused') {
      db.prepare("UPDATE tasks SET status='failed',updated_at=? WHERE id=?").run(nowIso(), taskId);
      recordEvent(taskId, 'dispatch_failed', 'Agent Hub', error.message);
    }
    emit('task.updated', { taskId });
  }
}

export async function createProject(input) {
  const root = await runCommand('git', ['rev-parse', '--show-toplevel'], { cwd: input.path, timeout: 15_000 });
  const projectPath = path.resolve(root.stdout);
  const branch = await runCommand('git', ['branch', '--show-current'], { cwd: projectPath });
  const remote = await runCommand('git', ['remote', 'get-url', 'origin'], { cwd: projectPath }).catch(() => ({ stdout: '' }));
  const githubRepo = input.github_repo?.trim() || parseGitHubRepo(remote.stdout);
  const team = input.team_id ? db.prepare('SELECT id FROM teams WHERE id=?').get(input.team_id) : db.prepare('SELECT id FROM teams ORDER BY created_at LIMIT 1').get();
  if (!team) throw new Error('请先创建一个 Agent Team');
  const now = nowIso();
  const id = newId();
  if (input.auto_pipeline) teamPipeline(team.id);
  const check = checkCommand(input.check_command);
  validateDelivery({...input,github_repo:githubRepo});
  validateAcceptance(input);
  db.prepare(`INSERT INTO projects (id,name,path,github_repo,base_ref,auto_sync,auto_dispatch,created_at,updated_at,team_id,auto_pipeline,rework_limit,auto_delivery,check_command,check_timeout,auto_accept)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.name?.trim() || path.basename(projectPath), projectPath,
      githubRepo || null, input.base_ref?.trim() || branch.stdout || 'main', input.auto_sync ? 1 : 0, input.auto_dispatch ? 1 : 0, now, now, team.id, input.auto_pipeline ? 1 : 0, reworkLimit(input.rework_limit ?? (input.auto_delivery || input.auto_accept ? 2 : 0)), Number(!!input.auto_delivery), check, checkTimeout(input.check_timeout ?? 10), Number(!!input.auto_accept));
  if (check) recordEvent(null, 'check_command_changed', 'Human Owner', `${input.name?.trim() || path.basename(projectPath)}: ${check}`);
  recordEvent(null, 'project_created', 'Human Owner', `已连接项目 ${input.name || path.basename(projectPath)} · ${projectPath}`);
  emit('project.updated', { projectId: id });
  return db.prepare('SELECT * FROM projects WHERE id=?').get(id);
}

function validateAcceptance(project) {
  if (project.auto_accept && !project.auto_pipeline) throw new Error('Automatic acceptance requires the team workflow.');
}

function parseGitHubRepo(remote) {
  const match = String(remote).trim().match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i);
  return match?.[1] || '';
}

export function updateProject(projectId, input) {
  const current = db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);
  if (!current) throw new Error('找不到项目');
  const next = {
    name: input.name?.trim() || current.name,
    github_repo: input.github_repo === undefined ? current.github_repo : input.github_repo.trim() || null,
    base_ref: input.base_ref?.trim() || current.base_ref,
    auto_sync: input.auto_sync === undefined ? current.auto_sync : input.auto_sync ? 1 : 0,
    auto_dispatch: input.auto_dispatch === undefined ? current.auto_dispatch : input.auto_dispatch ? 1 : 0,
    auto_pipeline: input.auto_pipeline === undefined ? current.auto_pipeline : input.auto_pipeline ? 1 : 0,
    auto_delivery: input.auto_delivery === undefined ? current.auto_delivery : Number(!!input.auto_delivery),
    auto_accept: input.auto_accept === undefined ? current.auto_accept : Number(!!input.auto_accept),
    rework_limit: reworkLimit(input.rework_limit ?? (input.auto_delivery && !current.auto_delivery || input.auto_accept && !current.auto_accept ? 2 : current.rework_limit)),
    team_id: input.team_id === undefined ? current.team_id : input.team_id,
    check_command: input.check_command === undefined ? current.check_command : checkCommand(input.check_command),
    check_timeout: input.check_timeout === undefined ? current.check_timeout : checkTimeout(input.check_timeout),
  };
  if (next.team_id && !db.prepare('SELECT id FROM teams WHERE id=?').get(next.team_id)) throw new Error('找不到指定 Agent Team');
  if (next.auto_pipeline) teamPipeline(next.team_id);
  validateDelivery(next);
  validateAcceptance(next);
  if (['base_ref','github_repo','auto_delivery','team_id'].some(key=>next[key]!==current[key]) &&
      db.prepare(`SELECT 1 FROM tasks WHERE project_id=? AND (delivery_state NOT IN ('','done','reported') OR (stage<>'' AND status IN ('running','queued','waiting_member','waiting_parts')))` ).get(projectId)) {
    throw new Error('Finish active workflows before changing the delivery target or team.');
  }
  db.prepare('UPDATE projects SET name=?,github_repo=?,base_ref=?,auto_sync=?,auto_dispatch=?,auto_pipeline=?,rework_limit=?,team_id=?,auto_delivery=?,check_command=?,check_timeout=?,auto_accept=?,updated_at=? WHERE id=?')
    .run(next.name, next.github_repo, next.base_ref, next.auto_sync, next.auto_dispatch, next.auto_pipeline, next.rework_limit, next.team_id || null,next.auto_delivery, next.check_command, next.check_timeout, next.auto_accept, nowIso(), projectId);
  if (next.auto_accept !== current.auto_accept) recordEvent(null, 'auto_accept_changed', OWNER, `${next.name}: ${next.auto_accept ? 'on' : 'off'}`);
  if (next.check_command !== current.check_command) recordEvent(null, 'check_command_changed', 'Human Owner', `${next.name}: ${next.check_command || '(off)'}`);
  emit('project.updated', { projectId });
  return db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);
}

export function createTask(input) {
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(input.project_id);
  if (!project) throw new Error('请先选择一个项目');
  const pipeline = input.pipeline === true || input.parallel === true || (input.pipeline == null && !input.agent_id && project.auto_delivery);
  if (pipeline && !project.auto_pipeline) throw new Error('Enable the team workflow in project settings first.');
  const agentId = pipeline ? teamPipeline(project.team_id).plan.id : input.agent_id;
  const agent = agentId ? db.prepare('SELECT * FROM agents WHERE id=?').get(agentId) : null;
  if (agentId && !agent) throw new Error('找不到指定 Agent');
  if (agent && project.team_id && !db.prepare('SELECT 1 AS ok FROM team_members WHERE team_id=? AND agent_id=?').get(project.team_id, agent.id)) {
    throw new Error('所选 Agent 不属于该项目绑定的团队。');
  }
  const ownerCheck = ownerCheckInput({ steps: input.owner_steps, record: input.owner_record });
  const id = newId();
  const now = nowIso();
  if (!input.title?.trim()) throw new Error('Enter a task title.');
  const status = (input.status === 'queued' || (!input.status && pipeline && project.auto_delivery)) && agent?.enabled && (agent.mode === 'cli' || takesIntake(agent)) ? 'queued' : 'draft';
  db.prepare(`INSERT INTO tasks (id,project_id,title,description,status,priority,source,source_id,agent_id,loop_key,created_at,updated_at,stage,parallel)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, project.id, input.title.trim(), input.description?.trim() || '', status,
      input.priority || 'normal', 'local', id, agent?.id || null, `${project.id}:${id}`, now, now, pipeline ? 'plan' : '', Number(input.parallel === true));
  recordEvent(id, 'task_created', 'Human Owner', `已创建任务：${input.title.trim()}`);
  if (input.owner_check) setOwnerCheck(id, { needed: true, ...ownerCheck });
  if (status === 'queued') {
    setStatus(id, 'queued', 'Human Owner', '人工确认后派遣。');
    void pumpQueue();
  }
  emit('task.updated', { taskId: id });
  return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(id));
}

export function queueTask(taskId, startPipeline = false, parallel = false) {
  assertGitIdle(taskId);
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  if (task.delivery_state) throw new Error('Use the delivery actions for this task.');
  if (startPipeline) {
    if (task.parent_id) throw new Error('This task is one part of a parallel workflow.');
    if (!['draft', 'failed', 'changes_requested'].includes(task.status)) throw new Error('This task cannot start a team workflow now.');
    const project = db.prepare('SELECT team_id FROM projects WHERE id=?').get(task.project_id);
    task.agent_id = teamPipeline(project.team_id).plan.id;
    task.check_pending = 0;
    db.prepare("UPDATE tasks SET stage='plan',agent_id=?,parallel=?,check_pending=0 WHERE id=?").run(task.agent_id, Number(parallel), taskId);
  }
  if (!task.agent_id && !task.check_pending) throw new Error('请先选择一个 Agent');
  // Only the check is left to run, so the member does not have to be available.
  const agent = task.check_pending ? { name: 'Check', enabled: 1 } : db.prepare('SELECT * FROM agents WHERE id=?').get(task.agent_id);
  if (!agent.enabled) throw new Error(`${agent.name} 已停用，请先重新启用或改派给其他 Agent。`);
  if (agent.mode === 'manual' && !takesIntake(agent)) throw new Error(`${agent.name} 目前需要人工接力`);
  if (task.status === 'queued') return publicTask(task);
  setStatus(taskId, 'queued', 'Human Owner', `派遣给 ${agent.name}`);
  // Each explicit dispatch starts a fresh retry budget. Prior runs remain in the audit log.
  db.prepare("UPDATE tasks SET attempts=0,retry_at='',stop_reason='' WHERE id=?").run(taskId);
  db.prepare("UPDATE approvals SET status='superseded',decided_at=? WHERE task_id=? AND status='pending' AND kind IN ('acceptance','review')")
    .run(nowIso(), taskId);
  void pumpQueue();
  return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
}

export function pauseTask(taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  if (task.status === 'running') stopRun(taskId, '已由 Human Owner 暂停');
  else setStatus(taskId, 'paused', 'Human Owner', '人工暂停任务。');
  return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
}

export function resumeTask(taskId) {
  assertGitIdle(taskId);
  if (db.prepare('SELECT status FROM tasks WHERE id=?').get(taskId)?.status !== 'paused') throw new Error('只能恢复已暂停的任务');
  setStatus(taskId, 'queued', 'Human Owner', '人工恢复任务。');
  db.prepare("UPDATE tasks SET attempts=0,retry_at='' WHERE id=?").run(taskId);
  void pumpQueue();
  return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
}

export function cancelTask(taskId) {
  assertGitIdle(taskId);
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  if (task.delivery_state) throw new Error('Use the delivery actions for this task.');
  if (task.status === 'running') stopRun(taskId, 'Cancelled: Human Owner 已取消任务');
  setStatus(taskId, 'cancelled', 'Human Owner', '人工取消任务。Worktree 会保留以便检查。');
  for (const part of db.prepare("SELECT id FROM tasks WHERE parent_id=? AND status NOT IN ('completed','cancelled')").all(taskId)) cancelTask(part.id);
  db.prepare("UPDATE approvals SET status='superseded',decided_at=? WHERE task_id=? AND status='pending'").run(nowIso(), taskId);
  return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
}

export function reassignTask(taskId, agentId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  const agent = db.prepare('SELECT * FROM agents WHERE id=?').get(agentId);
  if (!task || !agent) throw new Error('找不到任务或 Agent');
  if (task.delivery_state) throw new Error('Use the delivery actions for this task.');
  if (task.status === 'running') throw new Error('请先暂停正在运行的任务，再重新分配。');
  const project = db.prepare('SELECT team_id FROM projects WHERE id=?').get(task.project_id);
  if (project?.team_id && !db.prepare('SELECT 1 AS ok FROM team_members WHERE team_id=? AND agent_id=?').get(project.team_id, agent.id)) throw new Error('此 Agent 不属于项目团队。');
  assignMember(task, agent, project);
  recordEvent(taskId, 'task_reassigned', 'Human Owner', `重新分配给 ${agent.name}`);
  emit('task.updated', { taskId });
  return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
}

// A member who takes work by hand keeps the workflow stage, so the result still goes through the check and the review.
function assignMember(task, agent, project) {
  const intake = takesIntake(agent);
  let stage = task.parent_id ? task.stage : '';
  if (intake && ['implement', 'integrate'].includes(task.stage) && holdsStage(teamPipeline(project.team_id), task.stage, agent.id)) stage = task.stage;
  const active = ['queued', 'waiting_member'].includes(task.status);
  const status = !active ? task.status : agent.mode === 'manual' && !intake ? 'draft' : 'queued';
  db.prepare("UPDATE tasks SET agent_id=?,stage=?,status=?,check_pending=0,intake_head='',intake_undo='',intake_report='',updated_at=? WHERE id=?")
    .run(agent.id, stage, status, nowIso(), task.id);
  if (status === 'queued') void pumpQueue();
}

export function handoffTask(taskId, input) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  const agent = db.prepare('SELECT * FROM agents WHERE id=?').get(input.agent_id);
  if (!task || !agent) throw new Error('找不到任务或目标 Agent');
  if (task.delivery_state) throw new Error('Use the delivery actions for this task.');
  if (task.status === 'running') throw new Error('先暂停当前运行，再请求协助。');
  const project = db.prepare('SELECT team_id FROM projects WHERE id=?').get(task.project_id);
  if (project?.team_id && !db.prepare('SELECT 1 AS ok FROM team_members WHERE team_id=? AND agent_id=?').get(project.team_id, agent.id)) throw new Error('目标 Agent 不属于项目团队。');
  // Workflow steps also record handoffs. Only manual ones count here, the workflow has its own revision limit.
  const handoffCount = db.prepare("SELECT COUNT(*) AS count FROM events WHERE task_id=? AND type='handoff' AND detail LIKE '交接给 %'").get(taskId).count;
  if (handoffCount >= 6) throw new Error('此任务已达到 6 次交接上限，请 Human Owner 检查循环派单。');
  const recent = db.prepare("SELECT agent_id FROM runs WHERE task_id=? AND stage<>'check' ORDER BY started_at DESC LIMIT 2").all(taskId).map((run) => run.agent_id);
  if (recent.length >= 2 && recent[0] === agent.id && recent[1] === task.agent_id) throw new Error('检测到 Agent 间循环交接，请由 Human Owner 重新指定成员。');
  db.prepare('INSERT INTO messages (id,task_id,sender,recipient,body,created_at) VALUES (?,?,?,?,?,?)')
    .run(newId(), taskId, input.sender || 'Human Owner', agent.name, input.message?.trim() || '请接手并检查当前 Worktree 的进度。', nowIso());
  assignMember(task, agent, project);
  recordEvent(taskId, 'handoff', input.sender || 'Human Owner', `交接给 ${agent.name}：${input.message || '请求协助'}`);
  emit('task.updated', { taskId });
  return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
}

export function startReview(taskId, agentId) {
  assertGitIdle(taskId);
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  const agent = db.prepare('SELECT * FROM agents WHERE id=?').get(agentId);
  if (!task || !agent) throw new Error('找不到任务或 Reviewer');
  if (task.delivery_state) throw new Error('Use the delivery actions for this task.');
  if (!agent.enabled || agent.mode === 'manual') throw new Error('Reviewer 当前未启用 CLI 运行模式。');
  const project = db.prepare('SELECT team_id FROM projects WHERE id=?').get(task.project_id);
  if (project?.team_id && !db.prepare('SELECT 1 AS ok FROM team_members WHERE team_id=? AND agent_id=?').get(project.team_id, agent.id)) throw new Error('Reviewer 不属于项目团队。');
  if (task.status !== 'awaiting_review' && task.status !== 'awaiting_approval') throw new Error('此任务尚未准备好进行审计');
  if (activeTasks.size >= MAX_PARALLEL) throw new Error(`当前并行上限为 ${MAX_PARALLEL}，请等其他 Agent 空闲后再审计。`);
  db.prepare("UPDATE approvals SET status='superseded',decided_at=? WHERE task_id=? AND kind IN ('acceptance','review') AND status='pending'").run(nowIso(), taskId);
  activeTasks.add(taskId);
  db.prepare("UPDATE tasks SET status='queued',stage='',check_pending=0,updated_at=? WHERE id=?").run(nowIso(), taskId);
  void (async () => {
    if (task.worktree && existsSync(task.worktree)) {
      await runAgent({ taskId, agentId, review: true, emit }).catch((error) => {
        db.prepare("UPDATE tasks SET status='failed',updated_at=? WHERE id=?").run(nowIso(), taskId);
        recordEvent(taskId, 'review_failed', agent.name, error.message);
      }).finally(() => {
        activeTasks.delete(taskId);
        void pumpQueue();
      });
    } else {
      activeTasks.delete(taskId);
      db.prepare("UPDATE tasks SET status='failed',updated_at=? WHERE id=?").run(nowIso(), taskId);
      recordEvent(taskId, 'review_failed', agent.name, '任务 Worktree 不存在，无法启动 Reviewer。');
      emit('task.updated', { taskId });
    }
  })();
  return { taskId, reviewer: agent.name, status: 'queued' };
}

export function addMessage(taskId, input) {
  const task = db.prepare('SELECT id FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  const body = input.body?.trim();
  if (!body) throw new Error('消息不能为空');
  db.prepare('INSERT INTO messages (id,task_id,sender,recipient,body,created_at) VALUES (?,?,?,?,?,?)')
    .run(newId(), taskId, input.sender || 'Human Owner', input.recipient || 'team', body, nowIso());
  recordEvent(taskId, 'message_sent', input.sender || 'Human Owner', `消息发送给 ${input.recipient || 'team'}`);
  emit('task.updated', { taskId });
  return db.prepare('SELECT * FROM messages WHERE task_id=? ORDER BY created_at DESC LIMIT 1').get(taskId);
}

export function listTasks() {
  return db.prepare(`SELECT t.*, p.name AS project_name, p.github_repo,p.team_id,tm.name AS team_name,
    a.name AS agent_name, a.provider AS agent_provider, COALESCE(member.role,a.role) AS agent_role,
    r.id AS run_id,r.started_at AS run_started_at,COALESCE(r.model,NULLIF(member.model_override,''),a.model) AS active_model,
    COALESCE(NULLIF(r.stage,''),t.stage) AS active_stage,
    (SELECT COUNT(*) FROM approvals ap WHERE ap.task_id=t.id AND ap.status='pending') AS pending_approvals,
    (SELECT COUNT(*) FROM tasks part WHERE part.parent_id=t.id AND part.wave=t.wave AND part.status='failed' AND part.rework_count>0 AND t.status='waiting_parts') AS failed_parts
    FROM tasks t JOIN projects p ON p.id=t.project_id LEFT JOIN teams tm ON tm.id=p.team_id LEFT JOIN agents a ON a.id=t.agent_id
    LEFT JOIN team_members member ON member.team_id=p.team_id AND member.agent_id=a.id
    LEFT JOIN runs r ON r.id=(SELECT id FROM runs WHERE task_id=t.id AND status='running' AND t.status='running' ORDER BY started_at DESC LIMIT 1)
    ORDER BY t.updated_at DESC`).all().map(task => ({ ...task, ...progressOf(task) }));
}

const TROUBLE = ['failed', 'changes_requested', 'paused'];

function progressOf(task) {
  const run = getRunningRun(task.id);
  const since = () => db.prepare('SELECT MAX(created_at) AS at FROM events WHERE task_id=? AND type=?').get(task.id, 'member_waiting').at;
  return {
    activity: run?.activity || '', last_line: run?.line || '', last_output_at: run?.outputAt || '',
    waiting_since: task.status === 'waiting_member' ? since() || task.updated_at : '',
    problem: TROUBLE.includes(task.status) ? problemOf(task.id) : '',
  };
}

// Why a task stands still: the reason that the Hub or a CLI recorded last.
function problemOf(taskId) {
  const event = db.prepare(`SELECT detail FROM events WHERE task_id=? AND detail<>'' AND type IN ('run_failed','run_stopped','run_recovered','check_failed','check_stopped','dispatch_failed','review_failed','changes_requested','review_changes_requested','parts_blocked','parts_failed','task_reassigned')
    ORDER BY rowid DESC LIMIT 1`).get(taskId);
  return (event?.detail || '').slice(0, 600);
}

export function getTask(taskId) {
  const task = db.prepare(`SELECT t.*,p.name AS project_name,p.github_repo,p.team_id,p.rework_limit,a.name AS agent_name,a.provider AS agent_provider,COALESCE(member.role,a.role) AS agent_role
    FROM tasks t JOIN projects p ON p.id=t.project_id LEFT JOIN agents a ON a.id=t.agent_id
    LEFT JOIN team_members member ON member.team_id=p.team_id AND member.agent_id=a.id WHERE t.id=?`).get(taskId);
  if (!task) return null;
  return {
    ...publicTask(task),
    messages: db.prepare('SELECT * FROM messages WHERE task_id=? ORDER BY created_at ASC').all(taskId),
    events: db.prepare('SELECT * FROM events WHERE task_id=? ORDER BY created_at DESC LIMIT 100').all(taskId),
    runs: db.prepare(`SELECT r.*,a.name AS current_name,a.provider AS current_provider FROM runs r LEFT JOIN agents a ON a.id=r.agent_id
      WHERE r.task_id=? ORDER BY r.started_at DESC LIMIT 10`).all(taskId).map(({current_name, current_provider, ...run}) => ({
        ...run, agent_name: run.agent_name || current_name, provider: run.provider || current_provider, stage: runStage(run),
      })),
  };
}

export function listApprovals() {
  return db.prepare(`SELECT ap.*,t.owner_check,t.owner_steps,t.owner_record,t.stop_reason,t.title AS task_title,t.issue_url,t.issue_number,t.issue_closed,t.project_id,t.pr_url,t.delivery_state,t.delivery_head,t.stage,p.name AS project_name
    FROM approvals ap JOIN tasks t ON t.id=ap.task_id JOIN projects p ON p.id=t.project_id
    ORDER BY CASE ap.status WHEN 'pending' THEN 0 ELSE 1 END, ap.created_at DESC`).all();
}

const publishing = new Set();

export async function decideApproval(approvalId, decision, note = '') {
  const approval = db.prepare('SELECT * FROM approvals WHERE id=?').get(approvalId);
  if (!approval || approval.status !== 'pending' || publishing.has(approvalId)) throw new Error('审批不存在或已处理');
  assertGitIdle(approval.task_id);
  if (!['approve', 'reject','accept-report'].includes(decision)) throw new Error('无效的审批决定');
  if (typeof note !== 'string') throw new Error('Invalid review note.');
  if (decision==='accept-report') {
    if (!['acceptance','review'].includes(approval.kind)) throw new Error('Choose a task report.');
    const task=db.prepare('SELECT * FROM tasks WHERE id=?').get(approval.task_id);
    approval.reportHead=await checkReport(task);
    decision='approve';
  }
  if (approval.kind === 'github_comment' && decision === 'approve') {
    publishing.add(approvalId);
    try {
      const { publishGitHubComment } = await import('./github.mjs');
      await publishGitHubComment(approval.task_id, approval.body);
    } finally { publishing.delete(approvalId); }
  }
  if (approval.kind !== 'github_comment' && decision === 'approve' && !approval.reportHead) {
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(approval.task_id);
    approval.accept = await ownerAcceptance(approval, task, db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id));
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    applyDecision(approval, decision, note);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  emit('task.updated', { taskId: approval.task_id });
  return db.prepare('SELECT * FROM approvals WHERE id=?').get(approvalId);
}

function applyDecision(approval, decision, note) {
  const now = nowIso();
  const updated = db.prepare("UPDATE approvals SET status=?,decided_at=?,decided_by=?,note=? WHERE id=? AND status='pending'")
    .run(decision === 'approve' ? 'approved' : 'rejected', now, OWNER, note.trim().slice(0, 4000), approval.id);
  if (!updated.changes) throw new Error('审批不存在或已处理');
  if (approval.kind !== 'github_comment') {
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(approval.task_id);
    if (approval.reportHead) {
      const result=db.prepare(`UPDATE tasks SET status='delivering',delivery_state='report',delivery_head=?,updated_at=?
        WHERE id=? AND status IN ('awaiting_review','awaiting_approval') AND delivery_state='' AND pr_url='' AND issue_closed=0 AND stage=''`).run(approval.reportHead,now,task.id);
      if (!result.changes) throw new Error('This report is no longer awaiting acceptance.');
      recordEvent(task.id,'delivery_accepted','Human Owner',`Accepted report and requested closure of #${task.issue_number}.`);
      return;
    }
    if (task.delivery_state === 'ready') {
      if (task.status !== 'awaiting_approval' || approval.kind !== 'review') throw new Error('Delivery is no longer awaiting acceptance.');
      if (decision === 'reject') {
        rework(task,db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id),note,true);
      } else {
        db.prepare(`UPDATE tasks SET status='delivering',delivery_state='merge',progress=97,updated_at=? WHERE id=?`).run(now,task.id);
        recordEvent(task.id,'delivery_accepted','Human Owner',`Accepted ${task.delivery_head.slice(0,8)} for merge.`);
      }
      return;
    }
    if (decision === 'approve' && note.trim() && (task.owner_check || approval.reason)) {
      db.prepare(`INSERT INTO messages (id,task_id,sender,recipient,body,created_at) VALUES (?,?,?,'team',?,?)`).run(newId(), task.id, OWNER, note.trim(), now);
    }
    if (approval.accept) {
      if (!['awaiting_review','awaiting_approval'].includes(task.status) || task.delivery_state) throw new Error('This delivery is no longer awaiting approval.');
      approval.accept();
      return;
    }
    if (decision==='reject' && task.stage==='review' && task.status==='awaiting_approval') {
      const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
      if (project.auto_pipeline) return rework(task,project,note,true);
    }
    const nextStatus = decision === 'approve' ? 'completed' : 'changes_requested';
    if (decision === 'reject') {
      const worker = db.prepare(`SELECT r.agent_id FROM runs r JOIN tasks t ON t.id=r.task_id JOIN projects p ON p.id=t.project_id
        JOIN team_members m ON m.team_id=p.team_id AND m.agent_id=r.agent_id
        WHERE t.id=? AND t.stage='review' AND r.status='completed' AND m.role IN ('Worker','Developer')
        ORDER BY r.started_at DESC LIMIT 1`).get(approval.task_id);
      if (worker) db.prepare("UPDATE tasks SET stage='implement',agent_id=? WHERE id=?").run(worker.agent_id, approval.task_id);
    }
    const changed = db.prepare(`UPDATE tasks SET status=?,progress=CASE WHEN ?='completed' THEN 100 WHEN stage='implement' THEN 25 ELSE progress END,updated_at=?
      WHERE id=? AND status IN ('awaiting_review','awaiting_approval')`).run(nextStatus, nextStatus, now, approval.task_id);
    if (!changed.changes) throw new Error('This delivery is no longer awaiting approval.');
    recordEvent(approval.task_id, 'status_changed', 'Human Owner', `${approval.title}：${decision === 'approve' ? '已批准' : '要求修改'}${note ? `；${note}` : ''}`);
  } else {
    recordEvent(approval.task_id, 'github_comment_decision', 'Human Owner', `GitHub 评论审批：${decision === 'approve' ? '已发布' : '已拒绝'}${note ? `；${note}` : ''}`);
  }
  if (decision === 'reject' && note.trim()) {
    db.prepare(`INSERT INTO messages (id,task_id,sender,recipient,body,created_at) VALUES (?,?,'Human Owner','assigned Agent',?,?)`)
      .run(newId(), approval.task_id, note.trim(), now);
  }
}

export function requestGitHubComment(taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task?.issue_number) throw new Error('任务没有关联 GitHub Issue');
  const lastMessage = db.prepare("SELECT body FROM messages WHERE task_id=? AND sender NOT IN ('GitHub','Check') ORDER BY created_at DESC LIMIT 1").get(taskId);
  const body = lastMessage?.body || 'Agent Hub 已收集任务进度。';
  const existing = db.prepare("SELECT * FROM approvals WHERE task_id=? AND kind='github_comment' AND body=? AND status='pending'").get(taskId, body);
  if (existing) return existing;
  const id = newId();
  db.prepare(`INSERT INTO approvals (id,task_id,kind,title,body,status,created_at)
    VALUES (?,?, 'github_comment', ?, ?, 'pending', ?)`)
    .run(id, taskId, `发布到 GitHub #${task.issue_number}`, body, nowIso());
  recordEvent(taskId, 'github_publish_requested', 'Human Owner', 'GitHub 评论已提交人工审批。');
  emit('approval.updated', { approvalId: id });
  return db.prepare('SELECT * FROM approvals WHERE id=?').get(id);
}

export function postLocalStatus(taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  const latest = db.prepare("SELECT body FROM messages WHERE task_id=? AND sender<>'Check' ORDER BY created_at DESC LIMIT 1").get(taskId);
  const id = newId();
  db.prepare(`INSERT INTO approvals (id,task_id,kind,title,body,status,created_at)
    VALUES (?,?, 'acceptance', ?, ?, 'pending', ?)`)
    .run(id, taskId, `人工验收：${task.title}`, latest?.body || task.description, nowIso());
  return db.prepare('SELECT * FROM approvals WHERE id=?').get(id);
}

export function getOverview() {
  const counts = Object.fromEntries(db.prepare('SELECT status,COUNT(*) AS count FROM tasks GROUP BY status').all().map((row) => [row.status, row.count]));
  const running = db.prepare(`SELECT t.*,p.name AS project_name,a.name AS agent_name,a.provider AS agent_provider
    FROM tasks t JOIN projects p ON p.id=t.project_id LEFT JOIN agents a ON a.id=t.agent_id WHERE t.status='running' ORDER BY t.updated_at DESC`).all();
  const approvals = db.prepare("SELECT COUNT(*) AS count FROM approvals WHERE status='pending'").get().count;
  const recent = db.prepare('SELECT * FROM events ORDER BY created_at DESC LIMIT 12').all();
  const projects = db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all();
  // parallel tells the interface that this server supports the parallel workflow.
  return { parallel: true, counts, running, approvals, recent, projects, active: activeTasks.size, maxParallel: MAX_PARALLEL };
}

export function listTeams() {
  const teams = db.prepare(`SELECT t.*,o.name AS orchestrator_name,d.name AS dispatcher_name,
    (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id=t.id) AS member_count,
    (SELECT COUNT(*) FROM projects p WHERE p.team_id=t.id) AS project_count
    FROM teams t LEFT JOIN agents o ON o.id=t.orchestrator_agent_id LEFT JOIN agents d ON d.id=t.dispatcher_agent_id
    ORDER BY t.created_at`).all();
  return teams.map((team) => ({
    ...team,
    members: db.prepare(`SELECT tm.team_id,tm.agent_id,tm.role,tm.permissions_json,tm.model_override,a.name,a.provider,COALESCE(NULLIF(tm.model_override,''),a.model) AS model,a.command,a.mode,a.intake,a.enabled
      FROM team_members tm JOIN agents a ON a.id=tm.agent_id WHERE tm.team_id=? ORDER BY
      CASE tm.role WHEN 'Main Orchestrator' THEN 0 WHEN 'Dispatcher' THEN 1 WHEN 'Worker' THEN 2 WHEN 'Developer' THEN 3 WHEN 'Reviewer' THEN 4 ELSE 5 END,a.name`).all(team.id),
  }));
}

function insertMembers(teamId, members, now) {
  const team = db.prepare('SELECT orchestrator_agent_id,dispatcher_agent_id FROM teams WHERE id=?').get(teamId);
  const insert = db.prepare('INSERT INTO team_members (team_id,agent_id,role,permissions_json,model_override,created_at) VALUES (?,?,?,?,?,?)');
  for (const member of members) {
    if (member.copy_of) {
      const name = member.name?.trim();
      if (!name || name.length > 100) throw new Error('Give each copy a display name of up to 100 characters.');
      if (db.prepare('SELECT 1 FROM agents WHERE name=? COLLATE NOCASE').get(name)) throw new Error(`An agent named ${name} already exists.`);
      const copied = db.prepare(`INSERT INTO agents (id,name,provider,role,model,fallback_model,command,mode,enabled,created_at,updated_at)
        SELECT ?,?,provider,?,COALESCE(NULLIF(?,''),model),fallback_model,command,mode,enabled,?,? FROM agents WHERE id=? AND mode='cli'`)
        .run(member.agent_id,name,member.role || 'Worker',member.model_override?.trim() || '',now,now,member.copy_of);
      if (!copied.changes) throw new Error('Choose an existing CLI agent to duplicate.');
      recordEvent(null,'agent_copied','Human Owner',`Created ${name}.`);
    }
    const agent = db.prepare('SELECT provider FROM agents WHERE id=?').get(member.agent_id);
    if (!agent) throw new Error('团队成员中包含未知 Agent');
    const web = agent.provider === 'gemini-web';
    const permissions = ['repo:read'];
    if (!web && Array.isArray(member.permissions) && member.permissions.includes('repo:write')) permissions.push('repo:write');
    const role = member.agent_id === team.orchestrator_agent_id ? 'Main Orchestrator'
      : member.agent_id === team.dispatcher_agent_id ? 'Dispatcher'
      : ['Main Orchestrator','Dispatcher'].includes(member.role) ? 'Worker' : member.role || 'Worker';
    insert.run(teamId, member.agent_id, role, JSON.stringify(permissions), web ? '' : member.model_override?.trim() || '', now);
  }
}

// Assign permanent IDs here, including when a new copy takes a leadership position.
function resolveCopies(input) {
  const ids = new Map();
  const members = (Array.isArray(input.members) ? input.members : []).map(member => {
    if (!member.copy_of) return member;
    if (!/^copy:[a-z0-9-]+$/i.test(member.agent_id) || ids.has(member.agent_id)) throw new Error('Invalid agent copy.');
    const id = newId();
    ids.set(member.agent_id,id);
    return { ...member, agent_id:id };
  });
  return { ...input,members,orchestrator_agent_id:ids.get(input.orchestrator_agent_id) || input.orchestrator_agent_id,
    dispatcher_agent_id:ids.get(input.dispatcher_agent_id) || input.dispatcher_agent_id };
}

export function createTeam(input) {
  input = resolveCopies(input);
  const name = input.name?.trim();
  const members = Array.isArray(input.members) ? input.members : [];
  if (!name) throw new Error('团队名称为必填项');
  if (!members.length) throw new Error('团队至少需要一位 Agent 成员');
  const ids = new Set(members.map((member) => member.agent_id));
  if (ids.size !== members.length) throw new Error('团队成员不能重复');
  for (const member of members) {
    if (!db.prepare('SELECT id FROM agents WHERE id=?').get(member.copy_of || member.agent_id)) throw new Error('团队成员中包含未知 Agent');
  }
  if (!ids.has(input.orchestrator_agent_id)) throw new Error('主控 Agent 必须属于当前团队');
  if (input.dispatcher_agent_id && !ids.has(input.dispatcher_agent_id)) throw new Error('Dispatcher 必须属于当前团队');
  const now = nowIso();
  const id = newId();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('PRAGMA defer_foreign_keys=ON');
    db.prepare(`INSERT INTO teams (id,name,description,orchestrator_agent_id,dispatcher_agent_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, name, input.description?.trim() || '', input.orchestrator_agent_id, input.dispatcher_agent_id || null, now, now);
    insertMembers(id, members, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  recordEvent(null, 'team_created', 'Human Owner', `已创建团队 ${name}，包含 ${members.length} 个 Agent。`);
  emit('team.updated', { teamId: id });
  return listTeams().find((team) => team.id === id);
}

export function updateTeam(teamId, input) {
  input = resolveCopies(input);
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(teamId);
  if (!team) throw new Error('找不到 Agent Team');
  const members = Array.isArray(input.members) ? input.members : [];
  if (!members.length) throw new Error('团队至少需要一位 Agent 成员');
  const ids = new Set(members.map((member) => member.agent_id));
  if (ids.size !== members.length || !ids.has(input.orchestrator_agent_id)) throw new Error('成员重复，或 Main Orchestrator 未包含在团队中');
  if (input.dispatcher_agent_id && !ids.has(input.dispatcher_agent_id)) throw new Error('Dispatcher 必须属于当前团队');
  const now = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('PRAGMA defer_foreign_keys=ON');
    db.prepare('UPDATE teams SET name=?,description=?,orchestrator_agent_id=?,dispatcher_agent_id=?,updated_at=? WHERE id=?')
      .run(input.name?.trim() || team.name, input.description?.trim() || '', input.orchestrator_agent_id, input.dispatcher_agent_id || null, now, teamId);
    db.prepare('DELETE FROM team_members WHERE team_id=?').run(teamId);
    insertMembers(teamId, members, now);
    if (db.prepare('SELECT 1 FROM projects WHERE team_id=? AND auto_pipeline=1').get(teamId)) teamPipeline(teamId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  recordEvent(null, 'team_updated', 'Human Owner', `已更新团队 ${input.name || team.name}。`);
  emit('team.updated', { teamId });
  return listTeams().find((item) => item.id === teamId);
}

export function addAgent(input) {
  const web = input.provider === 'gemini-web';
  if (web) input = { ...input, command: '', mode: 'manual', model: '', fallback_model: '' };
  if (!input.name?.trim() || !input.provider || !web && !(input.command?.trim() || input.mode === 'manual' && input.intake)) throw new Error('名稱、Provider 與 CLI 命令為必填項');
  const known = new Set(['antigravity', 'codex', 'opencode', 'claude', 'gemini', 'gemini-web', 'grok', 'cursor', 'qoder', 'zcode', 'workbuddy', 'custom']);
  if (!known.has(input.provider)) throw new Error('不支持的 Provider');
  if (input.provider === 'custom' && input.mode !== 'manual') throw new Error('自定义 Provider 尚未接入可验证的权限协议，请使用人工接力模式。');
  const team = input.team_id ? db.prepare('SELECT id FROM teams WHERE id=?').get(input.team_id) : db.prepare('SELECT id FROM teams ORDER BY created_at LIMIT 1').get();
  if (input.team_id && !team) throw new Error('找不到指定 Agent Team');
  const now = nowIso();
  const id = newId();
  const role = input.role?.trim() || 'Worker';
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`INSERT INTO agents (id,name,provider,role,model,fallback_model,command,mode,intake,enabled,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.name.trim(), input.provider, role, input.model?.trim() || '',
        input.fallback_model?.trim() || '', (input.command || '').trim(), input.mode === 'manual' ? 'manual' : 'cli', Number(!web && input.mode === 'manual' && !!input.intake), input.enabled === false ? 0 : 1, now, now);
    if (team) {
      const permissions = ['repo:read', ...(web || ['Reviewer', 'QA'].includes(role) ? [] : ['repo:write'])];
      db.prepare('INSERT INTO team_members (team_id,agent_id,role,permissions_json,created_at) VALUES (?,?,?,?,?)')
        .run(team.id, id, role, JSON.stringify(permissions), now);
    }
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
  db.prepare('DELETE FROM app_settings WHERE key=?').run(`removed_agent:${input.provider}`);
  if (input.mode === 'manual') db.prepare('INSERT OR REPLACE INTO app_settings (key,value) VALUES (?,?)').run(`agent_mode:${id}`, 'manual');
  emit('agent.updated', { agentId: id });
  if (team) emit('team.updated', { teamId: team.id });
  return db.prepare('SELECT * FROM agents WHERE id=?').get(id);
}

export function updateAgent(agentId, input) {
  const current = db.prepare('SELECT * FROM agents WHERE id=?').get(agentId);
  if (!current) throw new Error('找不到 Agent');
  if (current.provider === 'gemini-web') input = { ...input, command: '', mode: 'manual', model: '', fallback_model: '' };
  const next = { ...current, ...input, provider: current.provider };
  next.intake = Number(next.mode === 'manual' && !!next.intake && current.provider !== 'gemini-web');
  if (next.provider === 'custom' && next.mode !== 'manual') throw new Error('自定义 Provider 尚未接入可验证的权限协议，请使用人工接力模式。');
  db.prepare(`UPDATE agents SET name=?,role=?,model=?,fallback_model=?,command=?,mode=?,intake=?,enabled=?,updated_at=?,managed=0 WHERE id=?`)
    .run(next.name, next.role, next.model || '', next.fallback_model || '', next.command, next.mode || 'cli', next.intake, next.enabled ? 1 : 0, nowIso(), agentId);
  if (input.mode === 'manual') db.prepare('INSERT OR REPLACE INTO app_settings (key,value) VALUES (?,?)').run(`agent_mode:${agentId}`, 'manual');
  if (input.mode === 'cli') db.prepare('DELETE FROM app_settings WHERE key=?').run(`agent_mode:${agentId}`);
  if (!next.enabled || !(next.mode === 'cli' || takesIntake(next))) {
    db.prepare("UPDATE tasks SET status='draft',updated_at=? WHERE agent_id=? AND status IN ('queued','waiting_member') AND check_pending=0").run(nowIso(), agentId);
  }
  emit('agent.updated', { agentId });
  return db.prepare('SELECT * FROM agents WHERE id=?').get(agentId);
}

export function removeAgent(agentId) {
  const agent = db.prepare('SELECT * FROM agents WHERE id=?').get(agentId);
  if (!agent) throw new Error('Agent not found');
  const runningTasks = db.prepare("SELECT id FROM tasks WHERE agent_id=? AND status='running'").all(agentId);
  if (runningTasks.length) throw new Error('Pause or cancel this Agent’s running tasks before removing it.');

  const affectedTasks = db.prepare('SELECT id FROM tasks WHERE agent_id=?').all(agentId);
  const teams = db.prepare('SELECT team_id FROM team_members WHERE agent_id=?').all(agentId).map(({ team_id }) => team_id);
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const task of affectedTasks) {
      recordEvent(task.id, 'agent_removed', 'Human Owner', `${agent.name} was removed; the task is now unassigned.`);
    }
    db.prepare("UPDATE tasks SET status='draft',updated_at=? WHERE agent_id=? AND status IN ('queued','waiting_member') AND check_pending=0").run(nowIso(), agentId);
    db.prepare('DELETE FROM agents WHERE id=?').run(agentId);
    db.prepare('DELETE FROM app_settings WHERE key=?').run(`agent_mode:${agentId}`);
    if (!db.prepare('SELECT 1 FROM agents WHERE provider=?').get(agent.provider)) {
      db.prepare('INSERT OR REPLACE INTO app_settings (key,value) VALUES (?,?)').run(`removed_agent:${agent.provider}`, nowIso());
    }
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
  emit('agent.updated', { agentId, removed: true });
  for (const task of affectedTasks) emit('task.updated', { taskId: task.id });
  for (const teamId of teams) emit('team.updated', { teamId });
  return { id: agentId, name: agent.name, provider: agent.provider, removed: true, unassignedTasks: affectedTasks.length };
}

export function connectDetectedAgents(tools) {
  const profiles = [
    { provider: 'antigravity', name: 'Antigravity · Orchestrator', role: 'Main Orchestrator', command: tools.agy?.path || 'agy', mode: 'cli', tool: 'agy', ready: () => tools.agy?.available },
    { provider: 'gemini', name: 'Gemini CLI · Worker', role: 'Worker', command: tools.gemini?.path || 'gemini', mode: 'cli', tool: 'gemini', ready: () => tools.gemini?.authenticated },
    { provider: 'codex', name: 'Codex · Builder', role: 'Worker', command: tools.codex?.path || 'codex', mode: 'cli', tool: 'codex', ready: () => tools.codex?.authenticated },
    { provider: 'claude', name: 'Claude Code · Reviewer', role: 'Reviewer', command: tools.claude?.path || 'claude', mode: 'cli', ready: () => tools.claude?.authenticated },
    { provider: 'opencode', name: 'OpenCode · Dispatcher', role: 'Dispatcher', command: tools.opencode?.path || 'opencode', mode: 'cli', tool: 'opencode', ready: () => tools.opencode?.model_status === 'available' },
    { provider: 'workbuddy', name: 'WorkBuddy · CodeBuddy Worker', role: 'Worker', command: tools.codebuddy?.path || 'codebuddy', mode: 'cli', tool: 'codebuddy', ready: () => tools.codebuddy?.available },
    { provider: 'grok', name: 'Grok Build · Worker', role: 'Worker', command: tools.grok?.path || 'grok', mode: 'cli', ready: () => tools.grok?.available },
    { provider: 'cursor', name: 'Cursor Agent · Worker', role: 'Worker', command: tools.cursor_cli?.path || 'cursor-agent', mode: tools.cursor_cli?.authenticated ? 'cli' : 'manual', ready: () => tools.cursor_cli?.authenticated || tools.cursor?.available },
    { provider: 'qoder', name: 'Qoder IDE · Manual', role: 'Worker', command: 'qoder-desktop', mode: 'manual', tool: 'qoder_desktop', ready: () => tools.qoder_desktop?.available },
    { provider: 'zcode', name: 'ZCode IDE · Manual', role: 'Worker', command: 'zcode-desktop', mode: 'manual', tool: 'zcode_desktop', ready: () => tools.zcode_desktop?.available },
  ];
  const team = db.prepare('SELECT id FROM teams ORDER BY created_at LIMIT 1').get();
  if (!team) return [];
  const connected = [];
  for (const profile of profiles) {
    const tool = tools[profile.tool || profile.provider];
    if (db.prepare('SELECT key FROM app_settings WHERE key=?').get(`removed_agent:${profile.provider}`)) continue;
    if (!tool?.available) continue;
    const existing = db.prepare('SELECT * FROM agents WHERE provider=? ORDER BY managed DESC,created_at LIMIT 1').get(profile.provider);
    if (existing && !existing.managed) continue;
    if (!profile.ready()) {
      if (existing?.enabled && profile.provider === 'gemini' && existing.mode === 'cli') {
        db.prepare("UPDATE agents SET mode='manual',updated_at=? WHERE id=?").run(nowIso(), existing.id);
        recordEvent(null, 'agent_auth_required', 'Agent Hub', 'Gemini CLI 缺少非交互认证配置，暂停自动派遣；完成 CLI 登录后重启服务即可恢复。');
        emit('agent.updated', { agentId: existing.id });
      }
      continue;
    }
    if (existing) {
      const manuallyConfigured = db.prepare("SELECT value FROM app_settings WHERE key=?").get(`agent_mode:${existing.id}`)?.value === 'manual';
      if (manuallyConfigured) continue;
      const autoEnableOpenCode = profile.provider === 'opencode'
        && db.prepare("SELECT value FROM app_settings WHERE key='agent_cli_autodetect_opencode'").get()?.value === existing.id;
      // Editing an Agent clears managed, so a managed Claude that is off was never turned off by the user.
      const autoEnable = autoEnableOpenCode || profile.provider === 'claude' && !existing.enabled;
      const cliReady = profile.provider === 'antigravity' ? tools.agy?.available
        : profile.provider === 'cursor' && tools.cursor_cli?.authenticated
          || profile.provider === 'grok' && tools.grok?.available
          || profile.provider === 'gemini' && tools.gemini?.authenticated
          || profile.provider === 'codex' && tools.codex?.authenticated
          || profile.provider === 'claude' && tools.claude?.authenticated
          || profile.provider === 'opencode' && tools.opencode?.model_status === 'available'
          || profile.provider === 'workbuddy' && tools.codebuddy?.available;
      if (cliReady && (existing.enabled || autoEnable) && (existing.mode !== 'cli' || existing.command !== profile.command || existing.name !== profile.name || autoEnable)) {
        db.prepare("UPDATE agents SET name=?,command=?,mode='cli',enabled=1,updated_at=? WHERE id=?").run(profile.name, profile.command, nowIso(), existing.id);
        if (autoEnableOpenCode) db.prepare("DELETE FROM app_settings WHERE key='agent_cli_autodetect_opencode'").run();
        recordEvent(null, 'agent_connected', 'Agent Hub', `已检测到 ${profile.provider} CLI，并启用官方自动运行适配器。`);
        emit('agent.updated', { agentId: existing.id });
        connected.push(existing.id);
      }
      continue;
    }
    const now = nowIso();
    const id = newId();
    db.prepare(`INSERT INTO agents (id,name,provider,role,model,fallback_model,command,mode,enabled,created_at,updated_at,managed)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`).run(id, profile.name, profile.provider, profile.role, '', '', profile.command, profile.mode, 1, now, now);
    const permissions = profile.role === 'Reviewer' || profile.role === 'QA' ? ['repo:read'] : ['repo:read', 'repo:write'];
    db.prepare('INSERT INTO team_members (team_id,agent_id,role,permissions_json,created_at) VALUES (?,?,?,?,?)')
      .run(team.id, id, profile.role, JSON.stringify(permissions), now);
    recordEvent(null, 'agent_connected', 'Agent Hub', profile.mode === 'manual'
      ? `已将 ${profile.name} 桌面端加入默认团队，可直接打开任务 Worktree。`
      : `已将 ${profile.provider} CLI 加入默认团队。`);
    emit('agent.updated', { agentId: id });
    emit('team.updated', { teamId: team.id });
    connected.push(id);
  }
  return connected;
}

export function addTaskEvent(taskId, type, actor, detail) {
  recordEvent(taskId, type, actor, detail);
  emit('activity.updated', { taskId });
}

export function allowedTaskTransitions() { return Object.fromEntries(Object.entries(transitions).map(([key, values]) => [key, [...values]])); }
