import { db, newId, nowIso, recordEvent } from './db.mjs';
import { assertGitIdle, baseBranch, githubName, commitReviewed, gitStatus, publishReviewed } from './git.mjs';
import { gh, git } from './git-tools.mjs';
import { autoAccepts, reworkTarget, teamPipeline } from './pipeline.mjs';
import { askForMerge, clearToMerge, commitMessage } from './acceptance.mjs';

const active = new Set();
const githubCLI = { command:gh, repositoryName:githubName };
const later = seconds => new Date(Date.now()+seconds*1000).toISOString();
const transient = /timed out|timeout|temporar|rate limit|network|connection|could not resolve host|HTTP 5\d\d|TLS handshake/i;

export function validateDelivery(project) {
  if (!project.auto_delivery) return;
  if (!project.auto_pipeline || !/^[\w.-]+\/[\w.-]+$/.test(project.github_repo || '')) {
    throw new Error('Automatic delivery requires a GitHub repository and the team workflow.');
  }
}

export async function fetchBase(project) {
  const base = baseBranch(project);
  const origin = (await git(project.path,['remote','get-url','origin'])).trim();
  if (githubName(origin).toLowerCase() !== project.github_repo.toLowerCase()) throw new Error('Origin does not match the project repository.');
  await git(project.path,['check-ref-format',`refs/heads/${base}`]);
  const ref = `refs/remotes/origin/${base}`;
  await git(project.path,['fetch','--no-tags','origin',`refs/heads/${base}:${ref}`],{timeout:120_000});
  return (await git(project.path,['rev-parse','--verify',ref])).trim();
}

function validateIssue(task, repo) {
  if (task.source === 'github' || task.issue_number) {
    const url = `https://github.com/${repo}/issues/${task.issue_number}`;
    if (!Number.isSafeInteger(task.issue_number) || task.issue_number < 1 || task.issue_url?.toLowerCase() !== url.toLowerCase()) {
      throw new Error('The linked issue does not match the project repository.');
    }
  }
}

function update(task, state, status='delivering', head=task.delivery_head) {
  db.prepare(`UPDATE tasks SET status=?,delivery_state=?,delivery_head=?,delivery_error='',retry_at='',delivery_attempts=0,
    progress=CASE WHEN ?='completed' THEN 100 ELSE 95 END,stop_reason=CASE WHEN ?='completed' THEN '' ELSE stop_reason END,updated_at=? WHERE id=?`).run(status,state,head,status,status,nowIso(),task.id);
}

function askOwner(task) {
  const report = db.prepare(`SELECT body FROM messages WHERE task_id=? AND recipient='Human Owner' AND external_id IS NULL ORDER BY rowid DESC LIMIT 1`).get(task.id);
  db.exec('BEGIN IMMEDIATE');
  try {
    update(task,'ready','awaiting_approval');
    askForMerge(task,report?.body || 'Independent review passed.');
    recordEvent(task.id,'delivery_ready','Agent Hub',`Ready for acceptance · ${task.pr_url} · ${task.delivery_head.slice(0,8)}`);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

// Called inside the acceptance transaction, or when a CI check rejects a change.
export function rework(task, project, note, human) {
  const { agent: worker, stage } = reworkTarget(teamPipeline(project.team_id), task.id, project);
  const run = human || task.rework_count < project.rework_limit;
  db.prepare(`UPDATE tasks SET status=?,stage=?,agent_id=?,progress=25,attempts=0,delivery_state='',delivery_tree='',check_pending=0,stop_reason='',
    rework_count=?,retry_at='',delivery_error='',updated_at=? WHERE id=?`)
    .run(run?'queued':'changes_requested',stage,worker.id,human ? 0 : task.rework_count+Number(run),nowIso(),task.id);
  db.prepare(`INSERT INTO messages (id,task_id,sender,recipient,body,created_at) VALUES (?,?,?,?,?,?)`)
    .run(newId(),task.id,human?'Human Owner':'GitHub checks',worker.name,note.trim() || 'Please revisit the requirements and revise your work.',nowIso());
  recordEvent(task.id,run?'rework_queued':'changes_requested',human?'Human Owner':'Agent Hub',note || 'Revision requested.');
}

function checkResult(pr) {
  if (pr.state !== 'OPEN' || pr.isDraft) throw new Error('The pull request must be open and ready for review.');
  if (pr.mergeStateStatus === 'DIRTY') throw new Error('GitHub reports a merge conflict. Resolve it before merging.');
  const pending = [];
  const failed = [];
  for (const check of pr.statusCheckRollup || []) {
    const result = check.conclusion || check.state || check.status;
    if (['SUCCESS','SKIPPED','NEUTRAL'].includes(result)) continue;
    if (['QUEUED','PENDING','IN_PROGRESS','WAITING','REQUESTED','EXPECTED'].includes(result)) pending.push(check);
    else failed.push(check.name || check.context || 'Unknown check');
  }
  return { failed, waiting:pending.length > 0 || pr.mergeStateStatus === 'UNKNOWN' };
}

async function closeIssue(task, repo, command) {
  const args = [String(task.issue_number),'--repo',repo];
  const closed = async () => JSON.parse(await command(['issue','view',...args,'--json','state'])).state === 'CLOSED';
  if (!await closed()) {
    await command(['issue','close',...args,'--reason','completed']);
    if (!await closed()) throw new Error('GitHub did not confirm issue closure. Retry delivery.');
  }
  db.prepare('UPDATE tasks SET issue_closed=1 WHERE issue_url=? COLLATE NOCASE').run(task.issue_url);
  recordEvent(task.id,'github_issue_closed','Agent Hub',`Closed ${repo}#${task.issue_number}.`);
}

export async function checkReport(task) {
  assertGitIdle(task.id);
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
  if (!project?.github_repo || task.source !== 'github' || task.pr_url || task.stage || task.issue_closed) throw new Error('Choose an open report-only issue without a PR.');
  validateIssue(task,project.github_repo);
  const status = await gitStatus('tasks',task.id);
  if (status.remote.toLowerCase() !== project.github_repo.toLowerCase() || !status.comparisonAvailable || status.files.length || status.committed.length ||
      (task.base_sha && task.base_sha !== status.head)) throw new Error('Report-only closure requires a clean task branch without unpublished changes.');
  assertGitIdle(task.id);
  return status.head;
}

export async function finishReport(id) {
  const task = db.prepare(`SELECT * FROM tasks WHERE id=? AND status='completed' AND delivery_state=''
    AND EXISTS (SELECT 1 FROM approvals WHERE task_id=tasks.id AND status='approved' AND kind IN ('review','acceptance'))`).get(id);
  if (!task) throw new Error('An accepted report is required.');
  const head = await checkReport(task);
  const result = db.prepare(`UPDATE tasks SET status='delivering',delivery_state='report',delivery_head=?,updated_at=?
    WHERE id=? AND status='completed' AND delivery_state='' AND pr_url='' AND issue_closed=0`).run(head,nowIso(),id);
  if (!result.changes) throw new Error('The task changed. Refresh and try again.');
  recordEvent(id,'delivery_requested','Human Owner',`Close accepted report #${task.issue_number}.`);
}

async function advance(task, project, github) {
  if (task.delivery_state === 'commit') {
    const { head } = await commitReviewed(task.id,await commitMessage(task));
    return update(task,'','completed',head);
  }
  const repo = project.github_repo;
  validateIssue(task,repo);
  const base = baseBranch(project);
  const command = args => github.command(project.path,args);
  if (task.delivery_state === 'report') {
    if (!task.issue_closed) {
      if (await checkReport(task) !== task.delivery_head) throw new Error('Task branch changed since acceptance.');
      await closeIssue(task,repo,command);
    }
    return update(task,'reported','completed');
  }
  if (task.delivery_state === 'publish') {
    const { head } = await publishReviewed(task.id,github,autoAccepts(project) ? await commitMessage(task) : '');
    update(task,'checks','delivering',head);
    return;
  }
  const prefix = `https://github.com/${repo}/pull/`;
  const number = task.pr_url.slice(prefix.length);
  if (!task.pr_url.toLowerCase().startsWith(prefix.toLowerCase()) || !/^\d+$/.test(number) || !task.delivery_head) throw new Error('Invalid delivery target.');
  const view = async () => {
    const pr = JSON.parse(await command(['pr','view',number,'--repo',repo,'--json',
      'state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,statusCheckRollup,mergeStateStatus,reviewDecision']));
    if (pr.isCrossRepository || pr.baseRefName !== base || pr.headRefName !== task.branch || pr.headRefOid !== task.delivery_head) {
      throw new Error('The PR branch, target or commit changed. A fresh review is required.');
    }
    return pr;
  };
  const pr = await view();
  if (pr.state !== 'MERGED') {
    if (task.delivery_state === 'close') throw new Error('Unable to confirm merge on GitHub.');
    const {failed,waiting} = checkResult(pr);
    if (failed.length) {
      const note = `Fix failing GitHub checks: ${failed.join(', ')}. Run the corresponding tests locally.`;
      if (task.delivery_state !== 'checks') throw new Error(note);
      db.exec('BEGIN IMMEDIATE');
      try { rework(task,project,note,false); db.exec('COMMIT'); }
      catch (error) { db.exec('ROLLBACK'); throw error; }
      return;
    }
    if (waiting) {
      if (Date.now()-Date.parse(task.updated_at) > 24*3600_000) throw new Error('GitHub checks are still pending. Retry when they finish.');
      db.prepare(`UPDATE tasks SET retry_at=?,delivery_error='',delivery_attempts=0 WHERE id=?`).run(later(30),task.id);
      return;
    }
  }
  if (task.delivery_state === 'checks') {
    if (!clearToMerge(task,project)) return askOwner(task);
    recordEvent(task.id,'delivery_accepted','Agent Hub',`GitHub checks passed. Merging the accepted changes · ${task.delivery_head.slice(0,8)}`);
    return update(task,'merge');
  }
  if (!['merge','close'].includes(task.delivery_state)) throw new Error('Invalid delivery phase.');
  if (pr.state !== 'MERGED') {
    if (['CHANGES_REQUESTED','REVIEW_REQUIRED'].includes(pr.reviewDecision) || !['CLEAN','HAS_HOOKS'].includes(pr.mergeStateStatus)) {
      throw new Error(`GitHub requires attention before merge (${pr.reviewDecision || pr.mergeStateStatus}).`);
    }
    const methods = JSON.parse(await command(['repo','view',repo,'--json','squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed']));
    const method = methods.squashMergeAllowed ? 'squash' : methods.mergeCommitAllowed ? 'merge' : methods.rebaseMergeAllowed ? 'rebase' : '';
    if (!method) throw new Error('No supported merge method enabled for this repository.');
    const result = JSON.parse(await command(['api','--method','PUT',`repos/${repo}/pulls/${number}/merge`,'-f',`sha=${task.delivery_head}`,'-f',`merge_method=${method}`]));
    if (!result.merged || (await view()).state !== 'MERGED') throw new Error('GitHub did not confirm the merge. Retry delivery.');
  }
  if (task.delivery_state !== 'close') {
    recordEvent(task.id,'github_merged','Agent Hub',`Merged ${task.pr_url} · ${task.delivery_head.slice(0,8)}`);
    update(task,'close');
  }
  if (task.issue_number) await closeIssue(task,repo,command);
  update(task,'done','completed');
}

// Each phase is durable. After a restart the remote is checked before any repeat write.
export async function processDelivery(id, emit=()=>{}, github=githubCLI) {
  if (active.has(id)) return;
  const task = db.prepare("SELECT * FROM tasks WHERE id=? AND status='delivering'").get(id);
  if (!task) return;
  active.add(id);
  try {
    const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
    await advance(task,project,github);
  } catch (error) {
    const retry = transient.test(error.message) && task.delivery_attempts < 3;
    db.prepare(`UPDATE tasks SET status=?,delivery_error=?,delivery_attempts=delivery_attempts+1,retry_at=?,updated_at=? WHERE id=?`)
      .run(retry?'delivering':'delivery_failed',error.message,retry?later(10*3**task.delivery_attempts):'',nowIso(),id);
    recordEvent(id,retry?'delivery_retry':'delivery_failed','Agent Hub',error.message);
  } finally { active.delete(id); emit('task.updated',{taskId:id}); }
}

export function pumpDeliveries(emit) {
  if (active.size >= 2) return;
  const due = db.prepare(`SELECT id FROM tasks WHERE status='delivering' AND retry_at<=? ORDER BY updated_at LIMIT 4`).all(nowIso());
  for (const {id} of due) {
    if (active.size >= 2) break;
    void processDelivery(id,emit);
  }
}

export function retryDelivery(id) {
  assertGitIdle(id);
  const result = db.prepare(`UPDATE tasks SET status='delivering',delivery_attempts=0,retry_at='',delivery_error='',updated_at=?
    WHERE id=? AND status='delivery_failed'`).run(nowIso(),id);
  if (!result.changes) throw new Error('Delivery is not waiting for a retry.');
  recordEvent(id,'delivery_retry','Human Owner','Resuming GitHub delivery.');
}

export async function reviseBlockedDelivery(id, note, command=gh) {
  assertGitIdle(id);
  const task = db.prepare(`SELECT * FROM tasks WHERE id=? AND status='delivery_failed' AND stage='review'
    AND delivery_state IN ('commit','publish','checks','merge') AND delivery_tree<>''`).get(id);
  if (!task || typeof note !== 'string') throw new Error('This delivery cannot be revised.');
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
  const head = (await git(task.worktree,['rev-parse','HEAD'])).trim();
  if (head !== task.delivery_head) {
    const [tree,parents] = (await git(task.worktree,['show','-s','--format=%T%n%P',head])).trim().split('\n');
    if (!['commit','publish'].includes(task.delivery_state) || parents?.trim() !== task.delivery_head || tree !== task.delivery_tree) {
      throw new Error('Restore the reviewed branch before sending it back.');
    }
  }
  if (task.pr_url) {
    const pr = JSON.parse(await command(project.path,['pr','view',task.pr_url,'--json','state,headRefName,headRefOid,baseRefName,isCrossRepository']));
    if (pr.state!=='OPEN' || pr.isCrossRepository || pr.headRefName!==task.branch || pr.baseRefName!==baseBranch(project)
      || ![head,task.delivery_head].includes(pr.headRefOid)) throw new Error('The PR is no longer open on the reviewed branch.');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db.prepare(`UPDATE tasks SET delivery_head=? WHERE id=? AND status='delivery_failed' AND updated_at=?`).run(head,id,task.updated_at);
    if (!result.changes) throw new Error('The task changed. Refresh and try again.');
    rework(task,project,note,true);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

// Explicitly finish a previously accepted task with an existing PR.
export async function finishAccepted(id) {
  assertGitIdle(id);
  const task = db.prepare(`SELECT * FROM tasks WHERE id=? AND status='completed' AND delivery_state='' AND pr_url<>''
    AND EXISTS (SELECT 1 FROM approvals WHERE task_id=tasks.id AND status='approved' AND kind IN ('review','acceptance'))`).get(id);
  if (!task) throw new Error('This task must have an accepted delivery and a linked PR.');
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
  validateIssue(task,project.github_repo);
  const head = (await git(task.worktree,['rev-parse','HEAD'])).trim();
  if ((await git(task.worktree,['status','--porcelain'])).trim()) throw new Error('The worktree contains unpublished changes.');
  assertGitIdle(id);
  const result = db.prepare(`UPDATE tasks SET status='delivering',delivery_state='merge',delivery_head=?,updated_at=?
    WHERE id=? AND status='completed' AND delivery_state='' AND pr_url=?`).run(head,nowIso(),id,task.pr_url);
  if (!result.changes) throw new Error('Delivery changed. Refresh the task.');
  recordEvent(id,'delivery_requested','Human Owner',`Finish ${task.pr_url} · ${head.slice(0,8)}`);
}
