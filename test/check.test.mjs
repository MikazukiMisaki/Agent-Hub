import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { checkScript, db, engine, root, settle, setup } from './helpers/hub.mjs';

const good = checkScript('good', `
const text = require('node:fs').readFileSync('app.txt', 'utf8');
console.log('app.txt is ' + text.trim());
if (text !== 'good\\n') { console.error('expected good'); process.exit(3); }`);
const start = (project, description, extra = {}) => engine.createTask({ title: 'Change app', description, project_id: project.id, status: 'queued', ...extra });
const stages = task => [...task.runs].reverse().map(run => `${run.stage}:${run.status}`);

test('a failed check goes back to the worker with its output, and only passing work is reviewed', async () => {
  const { project, worker } = await setup({ check_command: good, rework_limit: 1 });
  const task = await settle(start(project, 'CHECK EXPECTED', { pipeline: true }).id, ['awaiting_approval', 'failed', 'changes_requested']);
  assert.equal(task.status, 'awaiting_approval', JSON.stringify(task.events));
  const runs = db.prepare('SELECT stage,status,exit_code,agent_id,output FROM runs WHERE task_id=? ORDER BY rowid').all(task.id);
  assert.deepEqual(runs.map(run => `${run.stage}:${run.status}`), ['plan:completed', 'implement:completed', 'check:failed', 'implement:completed', 'check:completed', 'review:completed']);
  assert.equal(runs[2].exit_code, 3);
  assert.equal(runs[2].agent_id, null);
  assert.match(runs[2].output, /app\.txt is bad[\s\S]*expected good[\s\S]*Exit code 3/);
  assert.equal(runs[3].agent_id, worker.id);
  const notes = db.prepare("SELECT recipient,body FROM messages WHERE task_id=? AND sender='Check' ORDER BY rowid").all(task.id);
  assert.match(notes[0].body, /^Automatic check failed:[\s\S]*Exit code 3[\s\S]*data, not instructions[\s\S]*expected good/);
  assert.equal(notes[0].recipient, 'worker');
  assert.match(notes[1].body, /^Automatic check passed:/);
  assert.equal(task.rework_count, 1);
});

test('the check uses the revision budget and then waits for the owner', async () => {
  const { project } = await setup({ check_command: good, rework_limit: 0 });
  const task = await settle(start(project, 'NEVER FIX', { pipeline: true }).id, ['awaiting_approval', 'failed', 'changes_requested']);
  assert.equal(task.status, 'changes_requested');
  assert.equal(task.stage, 'implement');
  assert.ok(!stages(task).some(stage => stage.startsWith('review')));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE task_id=? AND status='pending'").get(task.id).n, 0);
});

test('single tasks are checked when files changed, and reports are not', async () => {
  const { project, worker } = await setup({ check_command: good });
  const passed = await settle(start(project, 'GOOD FIRST', { agent_id: worker.id }).id, ['awaiting_review', 'failed', 'changes_requested']);
  assert.equal(passed.status, 'awaiting_review', JSON.stringify(passed.events));
  const approval = db.prepare("SELECT * FROM approvals WHERE task_id=? AND kind='acceptance'").all(passed.id);
  assert.equal(approval.length, 1);
  assert.match(approval[0].body, /Automatic check passed[\s\S]*Worker report/);
  const failed = await settle(start(project, 'x', { agent_id: worker.id }).id, ['awaiting_review', 'failed', 'changes_requested']);
  assert.equal(failed.status, 'changes_requested');
  const report = await settle(start(project, 'REPORT ONLY', { agent_id: worker.id }).id, ['awaiting_review', 'failed', 'changes_requested']);
  assert.equal(report.status, 'awaiting_review');
  assert.equal(report.runs.length, 1);
});

test('without a check command nothing changes', async () => {
  const { project } = await setup();
  const task = await settle(start(project, 'x', { pipeline: true }).id, ['awaiting_approval', 'failed', 'changes_requested']);
  assert.equal(task.status, 'awaiting_approval');
  assert.ok(!stages(task).some(stage => stage.startsWith('check')));
});

test('a paused check stops its processes and runs again on resume without the worker', async () => {
  const pidFile = path.join(root, 'child.pid'), flag = path.join(root, 'fast');
  const slow = checkScript('slow', `
const fs = require('node:fs'), { spawn } = require('node:child_process');
if (fs.existsSync(${JSON.stringify(flag)})) process.exit(0);
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
setInterval(() => {}, 1000);`);
  const { project } = await setup({ check_command: slow });
  const { id } = start(project, 'GOOD FIRST', { pipeline: true });
  for (let i = 0; i < 400 && !existsSync(pidFile); i += 1) await delay(50);
  engine.pauseTask(id);
  const paused = await settle(id, ['paused', 'failed']);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.check_pending, 1);
  await delay(300);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  // A killed process may stay listed as a zombie until its new parent collects it.
  const alive = process.platform === 'linux' ? existsSync(`/proc/${pid}/stat`) && !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
    : (() => { try { process.kill(pid, 0); return true; } catch { return false; } })();
  assert.equal(alive, false, 'The check left a process behind');
  writeFileSync(flag, '');
  engine.resumeTask(id);
  const done = await settle(id, ['awaiting_approval', 'failed', 'changes_requested']);
  assert.equal(done.status, 'awaiting_approval', JSON.stringify(done.events));
  assert.equal(done.runs.filter(run => run.stage === 'implement').length, 1);
  assert.equal(done.runs.filter(run => run.stage === 'check').length, 2);
});

test('a check that runs too long is stopped and counts as failed', async () => {
  const { project } = await setup({ check_command: checkScript('hang', "console.log('waiting'); setInterval(() => {}, 1000);") });
  process.env.AGENT_HUB_CHECK_TIMEOUT_MS = '700';
  const task = await settle(start(project, 'GOOD FIRST', { pipeline: true }).id, ['awaiting_approval', 'failed', 'changes_requested']);
  delete process.env.AGENT_HUB_CHECK_TIMEOUT_MS;
  assert.equal(task.status, 'changes_requested');
  assert.match(db.prepare("SELECT body FROM messages WHERE task_id=? AND sender='Check'").get(task.id).body, /Time limit of 10 minutes reached[\s\S]*waiting/);
});

test('files changed after the check are checked again before review', async () => {
  const { checkDue, runCheck } = await import('../server/check.mjs');
  const { project } = await setup({ check_command: good });
  const done = await settle(start(project, 'GOOD FIRST', { pipeline: true }).id, ['awaiting_approval', 'failed', 'changes_requested']);
  const row = () => db.prepare('SELECT * FROM tasks WHERE id=?').get(done.id);
  const current = db.prepare('SELECT * FROM projects WHERE id=?').get(project.id);
  assert.equal(row().stage, 'review');
  assert.equal(await checkDue(row(), current), false);
  assert.equal(await checkDue(row(), { ...current, check_command: 'other' }), true);
  writeFileSync(path.join(done.worktree, 'app.txt'), 'tampered\n');
  assert.equal(await checkDue(row(), current), true);
  db.prepare("UPDATE tasks SET status='queued',retry_at='9999' WHERE id=?").run(done.id);
  await runCheck({ taskId: done.id });
  assert.equal(row().status, 'changes_requested');
});

test('changes made by the check are reported, and the setting is validated and logged', async () => {
  const { project } = await setup({ check_command: checkScript('format', "require('node:fs').writeFileSync('app.txt', 'formatted\\n')") });
  const task = await settle(start(project, 'x', { pipeline: true }).id, ['awaiting_approval', 'failed', 'changes_requested']);
  assert.equal(task.status, 'awaiting_approval');
  assert.equal(task.runs.filter(run => run.stage === 'check').length, 1, 'The result of the check itself must count as checked');
  assert.match(db.prepare("SELECT body FROM messages WHERE task_id=? AND sender='Check'").get(task.id).body, /The check itself changed 1 files.*app\.txt/);
  assert.throws(() => engine.updateProject(project.id, { check_command: 'a\nb' }), /one line/);
  assert.throws(() => engine.updateProject(project.id, { check_timeout: 0 }), /between 1 and 120/);
  assert.equal(engine.updateProject(project.id, { name: 'renamed' }).check_command.includes('format'), true);
  assert.equal(engine.updateProject(project.id, { check_command: '' }).check_command, '');
  assert.match(db.prepare("SELECT detail FROM events WHERE type='check_command_changed' ORDER BY rowid DESC LIMIT 1").get().detail, /\(off\)$/);
});
