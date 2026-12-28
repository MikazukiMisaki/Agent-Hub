import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { db, nowIso, recordEvent } from './db.mjs';
import { git, reviewSnapshot, treeOf } from './git-tools.mjs';
import { authorsOf, autoAccepts, independentReviewer, teamPipeline } from './pipeline.mjs';

// Automatic acceptance: a member who did not write the work decides, and the Hub commits or delivers it.
// Everything a person has to decide or do ends in an open approval with a reason. Nothing passes in silence.

export const OWNER = 'Human Owner';

const TARGET = /实机|真机|(?:官方|正式|真实)客户端|\b(?:real|official|actual|live|physical)\s+(?:\w+\s+)?(?:client|device|hardware|machine)s?\b|\bon[- ]device\b/i;
const ACTION = /验收|测试|确认|验证|检查|核对|复核|试跑|需要|必须|\b(?:check|test|verif|confirm|accept|validat|try|need|requir|must)\w*/i;
// Only a negation that belongs to the client itself counts. "Confirm in the client that it does not crash" still asks for a check.
const RULED_OUT_BEFORE = /(?:(?:不需要|无需|不用|不必|没有必要|免去?).{0,12}|\bnot (?:need|require)\w*.{0,24}|n['’]t (?:need|require)\w*.{0,24}|\bno\s+|\bwithout\s+(?:an?\s+|the\s+)?)$/i;
const RULED_OUT_AFTER = /^(?:\s*(?:check|test)\w*)?\s*(?:验收|测试|确认|验证|检查)?\s*(?:不需要|无需|不用|不必|(?:is|are)(?: not|n['’]t) (?:needed|required|necessary)|(?:is|are) unnecessary)\s*(?:了|\.)?$/i;

// Finds a sentence that asks for a check in the real client. A sentence that rules it out does not count.
export function asksForOwner(text) {
  for (const sentence of String(text || '').split(/[。；;!?！？\n]|\.(?=\s|$)/)) {
    if (!TARGET.test(sentence) || !ACTION.test(sentence)) continue;
    const asked = sentence.split(/[，,]/).some(clause => {
      const found = TARGET.exec(clause);
      return found && !RULED_OUT_BEFORE.test(clause.slice(0, found.index)) && !RULED_OUT_AFTER.test(clause.slice(found.index + found[0].length));
    });
    if (asked) return sentence.replace(/^[\s#>*-]+/, '').trim().slice(0, 500);
  }
  return '';
}

// The reviewer states this on its own line, so a clear "none" also settles what the rest of the report says.
export function ownerCheckIn(report) {
  const line = /^[\s*_`#>-]*OWNER[ _]CHECK[*_`]*\s*[:：]\s*(.+)$/im.exec(report || '');
  if (!line) return { steps: asksForOwner(report), record: '' };
  const text = line[1].replace(/^[\s*_`]+|[\s*_`]+$/g, '');
  if (/^(?:none|no|n\/a|not needed|not required|nothing|无|没有|不需要|无需)[\s.。!]*$/i.test(text)) return { steps: '', record: '' };
  const [steps, record = ''] = text.split(/\|\s*RECORD\s*[:：]/i);
  return { steps: steps.trim().slice(0, 2000), record: record.trim().slice(0, 1000) };
}

// A reviewer can only add a check for the owner, never remove one.
export function noteReviewerCheck(taskId, report, actor) {
  const { steps, record } = ownerCheckIn(report);
  if (!steps || db.prepare('SELECT owner_check FROM tasks WHERE id=?').get(taskId).owner_check) return;
  db.prepare("UPDATE tasks SET owner_check=1,owner_steps=?,owner_record=?,owner_check_from='reviewer' WHERE id=?").run(steps, record, taskId);
  recordEvent(taskId, 'owner_check_set', actor, steps);
}

// The mark may be missing although the task text asks for the check. An explicit choice by the owner stands.
function readTaskText(task) {
  if (task.owner_check || task.owner_check_from === 'owner') return;
  const notes = db.prepare('SELECT body FROM messages WHERE task_id=? AND sender=? ORDER BY rowid').all(task.id, OWNER);
  const steps = [task.title, task.description, ...notes.map(item => item.body)].map(asksForOwner).find(Boolean);
  if (!steps) return;
  db.prepare("UPDATE tasks SET owner_check=1,owner_steps=?,owner_check_from='task' WHERE id=?").run(steps, task.id);
  recordEvent(task.id, 'owner_check_set', 'Agent Hub', steps);
}

export function setOwnerCheck(taskId, input) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw new Error('找不到任务');
  if (['completed', 'cancelled'].includes(task.status) || ['merge', 'close', 'commit'].includes(task.delivery_state)) {
    throw new Error('This task is already accepted, so the owner check cannot change.');
  }
  const { steps, record } = ownerCheckInput(input);
  const needed = Number(!!input.needed);
  db.prepare("UPDATE tasks SET owner_check=?,owner_steps=?,owner_record=?,owner_check_from='owner',updated_at=? WHERE id=?")
    .run(needed, needed ? steps : '', needed ? record : '', nowIso(), taskId);
  recordEvent(taskId, needed ? 'owner_check_set' : 'owner_check_cleared', OWNER, steps);
}

export function ownerCheckInput(input) {
  const steps = String(input.steps ?? '').trim(), record = String(input.record ?? '').trim();
  if (steps.length > 2000 || record.length > 1000) throw new Error('Keep the steps under 2,000 characters and the notes to record under 1,000.');
  return { steps, record };
}

// One line that is safe to put into a public commit: no paths, mentions, issue numbers or closing keywords.
export function commitSubject(report) {
  const line = /^[\s*_`#>-]*COMMIT[*_`]*\s*[:：]\s*(.+)$/im.exec(report || '')?.[1].replace(/[*_`]/g, '').trim() || '';
  return line.length >= 8 && line.length <= 100 && !/[\\@\0-\x1f]|#\d|(?:^|\s)(?:\/|~\/|[A-Za-z]:)|:\/\//.test(line) ? line : '';
}

export async function commitMessage(task) {
  const stat = (await git(task.worktree, ['diff', '--shortstat', task.delivery_head, task.delivery_tree])).trim();
  const approval = db.prepare("SELECT decided_by FROM approvals WHERE task_id=? AND tree=? AND status='approved' ORDER BY rowid DESC LIMIT 1").get(task.id, task.delivery_tree);
  const facts = [stat && `${stat}.`, lastCheck(task.id)?.passed && 'The automatic check passed.',
    passedReview(task.id, task.delivery_tree) && 'An independent review passed.', approval?.decided_by === OWNER && 'Accepted by the project owner.'].filter(Boolean);
  const subject = task.commit_subject || task.title.replace(/\s+/g, ' ').trim().slice(0, 100);
  return [subject, facts.join('\n'), task.issue_number ? `Refs #${task.issue_number}` : ''].filter(Boolean).join('\n\n');
}

function lastCheck(taskId) {
  const run = db.prepare("SELECT status,model,exit_code FROM runs WHERE task_id=? AND stage='check' ORDER BY rowid DESC LIMIT 1").get(taskId);
  return run ? { passed: run.status === 'completed', command: run.model, exit_code: run.exit_code } : null;
}

const passedReview = (taskId, tree) => !!db.prepare("SELECT 1 FROM runs WHERE task_id=? AND tree=? AND stage='review' AND verdict='PASS'").get(taskId, tree);

// What the decision rests on. The approvals page shows it, so every accepted task can be traced later.
function evidenceFor(taskId, tree, files) {
  const names = db.prepare(`SELECT DISTINCT agent_name FROM runs WHERE agent_name<>'' AND stage IN ('','implement','integrate','part')
    AND (task_id=? OR task_id IN (SELECT id FROM tasks WHERE parent_id=?))`).all(taskId, taskId).map(run => run.agent_name);
  const reviews = tree ? db.prepare("SELECT agent_name AS name,stage,verdict FROM runs WHERE task_id=? AND tree=? AND verdict<>'' ORDER BY rowid").all(taskId, tree) : [];
  return JSON.stringify({ authors: names, check: lastCheck(taskId), files, reviews });
}

function insertApproval(task, { kind = 'review', title = '', body, tree = '', files = null, reason = '', acceptedBy = '' }) {
  const at = nowIso();
  db.prepare("UPDATE approvals SET status='superseded',decided_at=? WHERE task_id=? AND kind IN ('acceptance','review') AND status='pending'").run(at, task.id);
  db.prepare(`INSERT INTO approvals (id,task_id,kind,title,body,status,created_at,decided_at,decided_by,evidence,reason,tree) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(randomUUID(), task.id, kind, title || `审核：${task.title}`, body, acceptedBy ? 'approved' : 'pending', at, acceptedBy ? at : null,
      acceptedBy, evidenceFor(task.id, tree, files), reason, tree);
}

export const STOPS = {
  owner_check: 'A check that only the owner can do is still open.',
  no_reviewer: 'No independent reviewer is available. Every reviewer in the team worked on this task, or is turned off.',
  reviewers_disagree: 'The reviewers disagree about the same files.',
  review_rejected: 'The review asked for changes and no automatic revision is left.',
  check_failed: 'The check failed and no automatic revision is left.',
};

export function stopForOwner(task, { reason, body = '', tree = '', files = null }) {
  readTaskText(db.prepare('SELECT * FROM tasks WHERE id=?').get(task.id));
  const text = body || db.prepare("SELECT body FROM messages WHERE task_id=? AND sender NOT IN ('Check','GitHub') ORDER BY rowid DESC LIMIT 1").get(task.id)?.body || task.description || task.title;
  insertApproval(task, { body: text, tree, files, reason });
  db.prepare("UPDATE tasks SET status='awaiting_approval',stage='review',stop_reason=?,check_pending=0,progress=92,updated_at=? WHERE id=?").run(reason, nowIso(), task.id);
  recordEvent(task.id, 'owner_stop', 'Agent Hub', STOPS[reason]);
}

// Sends finished work to a member who had no part in it. Only writes to the database.
export function sendToReview(task, project, actor, stage = '') {
  const pick = independentReviewer(teamPipeline(project.team_id), task.id, stage);
  if (!pick) {
    stopForOwner(task, { reason: 'no_reviewer' });
    return null;
  }
  db.prepare(`UPDATE tasks SET status='queued',stage=?,agent_id=?,attempts=0,retry_at='',delivery_tree='',stop_reason='',commit_subject='',progress=82,updated_at=? WHERE id=?`)
    .run(pick.stage, pick.agent.id, nowIso(), task.id);
  recordEvent(task.id, 'handoff', actor, `Handed off to ${pick.agent.name} (${pick.stage}).`);
  return pick.agent;
}

// The same files got a pass and a rejection.
export function verdictsDiffer(taskId, tree) {
  return db.prepare("SELECT COUNT(DISTINCT verdict) AS count FROM runs WHERE task_id=? AND tree=? AND verdict<>''").get(taskId, tree).count > 1;
}

export function reviewReports(taskId, tree) {
  const runs = db.prepare("SELECT agent_name,stage,verdict,finished_at FROM runs WHERE task_id=? AND tree=? AND verdict<>'' ORDER BY rowid").all(taskId, tree);
  return runs.map(run => {
    const report = db.prepare('SELECT body FROM messages WHERE task_id=? AND sender=? AND created_at=? LIMIT 1').get(taskId, run.agent_name, run.finished_at);
    return `${run.agent_name} (${run.stage}): ${run.verdict}\n${(report?.body || '').slice(-6000)}`;
  }).join('\n\n----\n\n');
}

// A review passed. Accept the result, or stop and say what the owner has to do.
export function acceptReviewed({ task, project, reviewer, snapshot, files, report }) {
  const live = db.prepare('SELECT * FROM tasks WHERE id=?').get(task.id);
  const tree = snapshot.tree;
  if (authorsOf(task.id).has(reviewer.id)) return stopForOwner(live, { reason: 'no_reviewer', body: report, tree, files });
  if (verdictsDiffer(task.id, tree)) return stopForOwner(live, { reason: 'reviewers_disagree', body: reviewReports(task.id, tree), tree, files });
  readTaskText(live);
  db.prepare('UPDATE tasks SET commit_subject=? WHERE id=?').run(commitSubject(report), task.id);
  if (db.prepare('SELECT owner_check FROM tasks WHERE id=?').get(task.id).owner_check) {
    // With a pull request the owner can look at the reviewed branch, so publish it first and ask after the GitHub checks.
    if (project.auto_delivery && files) return deliver(live, project, snapshot, 'owner_check');
    return stopForOwner(live, { reason: 'owner_check', body: report, tree, files });
  }
  insertApproval(live, { body: report, tree, files, acceptedBy: reviewer.name });
  recordEvent(task.id, 'auto_accepted', reviewer.name, files ? `Accepted ${files} changed files after an independent review.` : 'Accepted the report after an independent review.');
  if (files) deliver(live, project, snapshot);
  else completeReport(task.id);
}

function completeReport(taskId) {
  db.prepare("UPDATE tasks SET status='completed',stage='',progress=100,stop_reason='',updated_at=? WHERE id=?").run(nowIso(), taskId);
}

function deliver(task, project, snapshot, reason = '') {
  db.prepare(`UPDATE tasks SET status='delivering',stage='review',delivery_state=?,delivery_head=?,delivery_tree=?,delivery_attempts=0,retry_at='',delivery_error='',
    stop_reason=?,progress=95,updated_at=? WHERE id=?`).run(project.auto_delivery ? 'publish' : 'commit', snapshot.head, snapshot.tree, reason, nowIso(), task.id);
}

export async function changedSince(task, tree) {
  const base = await treeOf(task.worktree, task.delivery_head || task.base_sha || 'HEAD');
  return (await git(task.worktree, ['diff', '--no-renames', '--name-only', '-z', base, tree])).split('\0').filter(Boolean);
}

// The owner accepts what an open approval shows. Compare the files again, because the worktree may have changed since.
export async function ownerAcceptance(approval, task, project) {
  if (!autoAccepts(project) || task.delivery_state || task.pr_url || !task.worktree || !existsSync(task.worktree)) return null;
  const snapshot = await reviewSnapshot(task.worktree);
  if (approval.tree && approval.tree !== snapshot.tree) {
    const files = (await git(task.worktree, ['diff', '--no-renames', '--name-only', '-z', approval.tree, snapshot.tree])).split('\0').filter(Boolean);
    throw new Error(`These files changed after the review: ${files.slice(0, 10).join(', ')}. Restore them, or send the task back for a new review.`);
  }
  if (snapshot.tree === await treeOf(task.worktree, 'HEAD')) return null;
  return () => {
    db.prepare('UPDATE approvals SET tree=? WHERE id=?').run(snapshot.tree, approval.id);
    deliver(task, project, snapshot);
    recordEvent(task.id, 'delivery_accepted', OWNER, project.auto_delivery ? 'Accepted. Publishing the changes.' : 'Accepted. Committing the changes.');
  };
}

// A merge needs an accepted approval for exactly these files, and the owner's own one while an owner check is open.
export function clearToMerge(task, project) {
  if (!autoAccepts(project)) return false;
  const row = db.prepare("SELECT decided_by FROM approvals WHERE task_id=? AND tree=? AND tree<>'' AND kind IN ('review','acceptance') AND status='approved' ORDER BY rowid DESC LIMIT 1").get(task.id, task.delivery_tree);
  return !!row && (!task.owner_check || row.decided_by === OWNER);
}

export function askForMerge(task, body) {
  insertApproval(task, { title: task.title, body, tree: task.delivery_tree, reason: task.owner_check ? 'owner_check' : '' });
  if (task.owner_check) recordEvent(task.id, 'owner_stop', 'Agent Hub', STOPS.owner_check);
}

// A CLI may commit on its own. The review compares one set of uncommitted changes, so undo the commits and keep the files.
export async function foldCommits(task) {
  const start = task.delivery_head || task.base_sha;
  const head = (await git(task.worktree, ['rev-parse', 'HEAD'])).trim();
  if (!start || head === start) return;
  const linear = await git(task.worktree, ['merge-base', '--is-ancestor', start, head]).then(() => true, () => false);
  if (!linear) throw new Error('Unexpected commits on the task branch. Check the branch history before delivery.');
  await git(task.worktree, ['reset', '--soft', start]);
  recordEvent(task.id, 'commits_folded', 'Agent Hub', 'Commits made by the member were turned back into uncommitted changes. The files are the same.');
}

export const SAFETY = '\nNever start model training, open a desktop app or game client, or change credentials, sign-ins or security settings. If the task needs one of these, leave it out and say so for the owner.';
export const REVIEWER_LINES = '\nYour verdict decides whether this work is accepted. Before the verdict line, write one line that starts with OWNER CHECK: and say what only a person can confirm, for example in the real client or on a real device, followed by "| RECORD: " and what to note down. Write "OWNER CHECK: none" if nothing is left for a person.';
export const COMMIT_LINE = '\nAlso write one line that starts with COMMIT: and describes the change in at most 72 characters, without names, paths or issue numbers.';
