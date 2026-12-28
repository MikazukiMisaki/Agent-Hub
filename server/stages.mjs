import { randomUUID } from 'node:crypto';
import { db, newId, nowIso, recordEvent } from './db.mjs';
import { autoAccepts, nextStep, teamPipeline } from './pipeline.mjs';
import { sendToReview } from './acceptance.mjs';

// Moves a task on after its files are ready. Used by finished runs, the automatic check and work handed in by a member.
// Every function here only writes to the database, so callers can wrap it in their own transaction.

export function addNote(taskId, sender, recipient, body, at = nowIso()) {
  db.prepare('INSERT INTO messages (id,task_id,sender,recipient,body,created_at) VALUES (?,?,?,?,?,?)')
    .run(newId(), taskId, sender, recipient, body, at);
}

// The check runs from the queue. The stage and the member stay as they are until the result is known.
export function queueCheck(taskId, command) {
  db.prepare("UPDATE tasks SET status='queued',check_pending=1,attempts=0,retry_at='',progress=80,updated_at=? WHERE id=?").run(nowIso(), taskId);
  recordEvent(taskId, 'check_queued', 'Agent Hub', `Automatic check queued: ${command}`);
}

export function startReviewStage(task, project, actor) {
  if (autoAccepts(project)) return sendToReview(task, project, actor);
  const team = teamPipeline(project.team_id);
  const { next } = nextStep({ stage: task.stage, text: '', hasQA: !!team.qa, reworks: 0, limit: 0 });
  db.prepare("UPDATE tasks SET status='queued',stage=?,agent_id=?,attempts=0,retry_at='',delivery_tree='',progress=82,updated_at=? WHERE id=?")
    .run(next, team[next].id, nowIso(), task.id);
  recordEvent(task.id, 'handoff', actor, `Handed off to ${team[next].name} (${next}).`);
  return team[next];
}

export function openAcceptance(task, project, actor, summary) {
  if (autoAccepts(project)) return sendToReview(task, project, actor);
  db.prepare("UPDATE tasks SET status='awaiting_review',progress=82,updated_at=? WHERE id=?").run(nowIso(), task.id);
  db.prepare("INSERT INTO approvals (id,task_id,kind,title,body,status,created_at) VALUES (?,?,'acceptance',?,?,'pending',?)")
    .run(randomUUID(), task.id, `验收：${task.title}`, summary, nowIso());
  recordEvent(task.id, 'handoff_ready', actor, '工作结果已收集，等待 Reviewer 或 Human Owner 验收。');
}
