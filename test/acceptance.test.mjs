import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkScript, db, engine, setup, settle } from './helpers/hub.mjs';

const { asksForOwner, commitSubject, ownerCheckIn, setOwnerCheck } = await import('../server/acceptance.mjs');
const { processDelivery, retryDelivery } = await import('../server/delivery.mjs');
const { runCommand } = await import('../server/util.mjs');
const { importWork, submitWork } = await import('../server/intake.mjs');
const { git } = await import('../server/git-tools.mjs');

const DONE = ['completed', 'awaiting_approval', 'awaiting_review', 'changes_requested', 'failed', 'delivery_failed'];
const AUTO = { auto_accept: true, rework_limit: 2 };
const start = (project, description, extra = {}) => engine.createTask({ project_id: project.id, title: 'Change the greeting', description, pipeline: true, status: 'queued', ...extra });
const approvals = id => engine.listApprovals().filter(item => item.task_id === id);
const log = async (cwd, ref = 'HEAD') => (await runCommand('git', ['log', '--format=%B', '-1', ref], { cwd })).stdout;
const count = async (cwd, ref) => Number((await runCommand('git', ['rev-list', '--count', ref], { cwd })).stdout);

test('a real-client check is found in plain text, and a denial is not', () => {
  for (const text of ['改完后需要实机验收', '在实机上，请验证牌面。', 'Test this on the real client.', 'Confirm in the official client that it does not crash',
    '无需改动代码，实机验收由负责人来做', '实机上不需要重启就能确认效果', 'It has no crash on the real device, please confirm', 'Fix the bug.\n- check on a physical device']) {
    assert.ok(asksForOwner(text), text);
  }
  for (const text of ['不需要实机验收', '本任务无需在实机上测试', '实机验收不需要', 'No real client is needed to test this', 'You do not need to test it in the real client',
    'Add a client check to the parser', '以实机为准', '']) assert.equal(asksForOwner(text), '', text);
  assert.deepEqual(ownerCheckIn('ok\n**OWNER CHECK:** Open the shop | RECORD: version\nVERDICT: PASS'), { steps: 'Open the shop', record: 'version' });
  assert.equal(ownerCheckIn('The real client was not tested.\nOWNER CHECK: none.\nVERDICT: PASS').steps, '');
  assert.ok(ownerCheckIn('Somebody must confirm this in the real client.\nVERDICT: PASS').steps);
  assert.equal(commitSubject('COMMIT: Greet the player on start'), 'Greet the player on start');
  for (const bad of ['Fixes #12 in parser', 'Edit C:\\Users\\me\\app', 'Thanks @someone for this', 'short', 'See /home/me/app for it']) assert.equal(commitSubject(`COMMIT: ${bad}`), '', bad);
});

test('with the switch off the owner still decides and nothing is committed', async () => {
  const { project } = await setup();
  assert.equal(project.auto_accept, 0);
  const task = await settle(start(project, 'GOOD FIRST').id, DONE);
  assert.equal(task.status, 'awaiting_approval');
  await engine.decideApproval(approvals(task.id)[0].id, 'approve');
  assert.equal(engine.getTask(task.id).status, 'completed');
  assert.equal((await runCommand('git', ['rev-parse', 'HEAD'], { cwd: task.worktree })).stdout, task.base_sha);
  assert.equal(approvals(task.id)[0].decided_by, 'Human Owner');
});

test('an independent reviewer accepts and the Hub commits on the task branch only', async () => {
  const { project, repo, reviewer } = await setup({ ...AUTO, check_command: checkScript('pass', 'process.exit(0)') });
  const task = await settle(start(project, 'GOOD FIRST WITH SUBJECT').id, DONE);
  assert.equal(task.status, 'completed', task.events[0].detail);
  const [row, ...rest] = approvals(task.id);
  assert.equal(rest.length, 0);
  assert.equal(row.status, 'approved');
  assert.equal(row.decided_by, reviewer.name);
  const evidence = JSON.parse(row.evidence);
  assert.deepEqual(evidence.authors, ['worker']);
  assert.equal(evidence.check.passed, true);
  assert.equal(evidence.files, 1);
  assert.deepEqual(evidence.reviews, [{ name: 'reviewer', stage: 'review', verdict: 'PASS' }]);
  const message = await log(task.worktree);
  assert.match(message, /^Greet the player on start\n\n1 file changed.*\nThe automatic check passed\.\nAn independent review passed\.$/s);
  assert.equal((await git(task.worktree, ['status', '--porcelain'])), '');
  assert.equal(await count(repo, task.branch), 2);
  assert.equal(await count(repo, 'main'), 1);
});

test('a rejected review goes back within the limit, then stops for the owner', async () => {
  const { project } = await setup(AUTO);
  const fixed = await settle(start(project, 'REJECT ONCE').id, DONE);
  assert.equal(fixed.status, 'completed', fixed.events[0].detail);
  assert.equal(fixed.rework_count, 1);
  const { project: strict } = await setup({ ...AUTO, rework_limit: 0 });
  const held = await settle(start(strict, 'ALWAYS REJECT').id, DONE);
  assert.equal(held.status, 'changes_requested');
  assert.equal(held.stop_reason, 'review_rejected');
  assert.equal(approvals(held.id).length, 0);
});

test('a check that keeps failing stops for the owner', async () => {
  const command = checkScript('good-only', "process.exit(require('node:fs').readFileSync('app.txt', 'utf8') === 'good\\n' ? 0 : 1)");
  const { project } = await setup({ ...AUTO, rework_limit: 1, check_command: command });
  const task = await settle(start(project, 'NEVER FIX').id, DONE);
  assert.equal(task.status, 'changes_requested');
  assert.equal(task.stop_reason, 'check_failed');
  assert.equal(task.runs.filter(run => run.stage === 'check').length, 2);
  assert.equal(task.runs.some(run => run.stage === 'review'), false);
});

test('a marked real-client check stops for the owner, who then releases the commit', async () => {
  const { project } = await setup(AUTO);
  const created = start(project, 'GOOD FIRST', { owner_check: true, owner_steps: 'Open the shop in the client', owner_record: 'Client version' });
  const task = await settle(created.id, DONE);
  assert.equal(task.status, 'awaiting_approval');
  assert.equal(task.stop_reason, 'owner_check');
  assert.equal(task.owner_steps, 'Open the shop in the client');
  const [row] = approvals(task.id);
  assert.equal(row.status, 'pending');
  assert.equal(row.reason, 'owner_check');
  assert.equal(await count(task.worktree, 'HEAD'), 1);
  await engine.decideApproval(row.id, 'approve', 'Version 1.2, shop opens');
  const done = await settle(task.id, ['completed', 'delivery_failed']);
  assert.equal(done.status, 'completed', done.delivery_error);
  assert.match(await log(task.worktree), /Accepted by the project owner\./);
  assert.equal(approvals(task.id)[0].note, 'Version 1.2, shop opens');
  assert.ok(done.messages.some(item => item.sender === 'Human Owner' && item.body.includes('shop opens')));
});

test('an unmarked real-client check still stops, from the task text or from the reviewer', async () => {
  const { project } = await setup(AUTO);
  const [fromText, fromReviewer, cleared, both] = await Promise.all([
    settle(start(project, 'GOOD FIRST\n改完后需要实机验收。').id, DONE),
    settle(start(project, 'GOOD FIRST ASK OWNER').id, DONE),
    (async () => {
      const task = engine.createTask({ project_id: project.id, title: 'Change', description: 'GOOD FIRST 需要实机验收', pipeline: true });
      setOwnerCheck(task.id, { needed: false });
      engine.queueTask(task.id);
      return settle(task.id, DONE);
    })(),
    (async () => {
      const task = engine.createTask({ project_id: project.id, title: 'Change', description: 'GOOD FIRST ASK OWNER', pipeline: true });
      setOwnerCheck(task.id, { needed: false });
      engine.queueTask(task.id);
      return settle(task.id, DONE);
    })(),
  ]);
  assert.deepEqual([fromText.status, fromText.owner_check_from, fromText.owner_steps], ['awaiting_approval', 'task', '改完后需要实机验收']);
  assert.deepEqual([fromReviewer.status, fromReviewer.owner_check_from, fromReviewer.owner_record], ['awaiting_approval', 'reviewer', 'the client version']);
  assert.equal(cleared.status, 'completed');
  assert.equal(both.status, 'awaiting_approval');
  assert.throws(() => setOwnerCheck(cleared.id, { needed: true, steps: 'late' }), /already accepted/);
});

test('nobody accepts their own work', async () => {
  // The only reviewer wrote the work, so the orchestrator decides. Without anyone else, the owner does.
  const { project, reviewer, lead } = await setup(AUTO);
  db.prepare("UPDATE team_members SET permissions_json='[\"repo:read\",\"repo:write\"]' WHERE agent_id=?").run(reviewer.id);
  const task = engine.createTask({ project_id: project.id, title: 'By the reviewer', description: 'GOOD FIRST', agent_id: reviewer.id, status: 'queued' });
  const done = await settle(task.id, DONE);
  assert.equal(done.status, 'completed', done.events[0].detail);
  assert.equal(approvals(task.id)[0].decided_by, lead.name);

  db.prepare("UPDATE team_members SET permissions_json='[\"repo:read\",\"repo:write\"]' WHERE agent_id=?").run(lead.id);
  const alone = engine.createTask({ project_id: project.id, title: 'By both', description: 'GOOD FIRST', agent_id: lead.id });
  const at = new Date().toISOString();
  db.prepare("INSERT INTO runs (id,task_id,agent_id,agent_name,status,started_at,stage) VALUES ('earlier-run',?,?,?,'failed',?,'')").run(alone.id, reviewer.id, reviewer.name, at);
  engine.queueTask(alone.id);
  const stopped = await settle(alone.id, DONE);
  assert.equal(stopped.status, 'awaiting_approval');
  assert.equal(stopped.stop_reason, 'no_reviewer');
  assert.equal(stopped.runs.some(run => run.stage === 'review'), false);
  await engine.decideApproval(approvals(alone.id)[0].id, 'approve');
  assert.equal((await settle(alone.id, ['completed', 'delivery_failed'])).status, 'completed');
});

test('reviewers who disagree about the same files stop for the owner', async () => {
  const { project } = await setup({ ...AUTO, rework_limit: 0 }, false, [{ name: 'tester', role: 'QA' }]);
  const task = await settle(start(project, 'GOOD FIRST REVIEWER REJECTS').id, DONE);
  assert.equal(task.status, 'awaiting_approval');
  assert.equal(task.stop_reason, 'reviewers_disagree');
  const [row] = approvals(task.id);
  assert.match(row.body, /tester \(qa\): PASS[\s\S]*reviewer \(review\): CHANGES_REQUESTED/);
  await engine.decideApproval(row.id, 'reject', 'Follow the reviewer');
  assert.notEqual(engine.getTask(task.id).stop_reason, 'reviewers_disagree');
  engine.cancelTask(task.id);
});

test('a pass after a rejection of the same files is not accepted', async () => {
  // The worker writes the same file again, so the second verdict contradicts the first one.
  const { project } = await setup(AUTO);
  const task = await settle(start(project, 'REJECT ONCE NEVER FIX').id, DONE);
  assert.equal(task.stop_reason, 'reviewers_disagree');
  engine.cancelTask(task.id);
});

test('files that change during or after the review are never committed', async () => {
  const { project } = await setup(AUTO);
  const edited = await settle(start(project, 'GOOD FIRST EDITS IN REVIEW').id, DONE);
  assert.equal(edited.status, 'failed');
  assert.equal(approvals(edited.id).length, 0);

  const held = await settle(start(project, 'GOOD FIRST', { owner_check: true }).id, DONE);
  writeFileSync(path.join(held.worktree, 'late.txt'), 'late\n');
  await assert.rejects(engine.decideApproval(approvals(held.id)[0].id, 'approve'), /late\.txt/);
  assert.equal(engine.getTask(held.id).status, 'awaiting_approval');
  assert.equal(await count(held.worktree, 'HEAD'), 1);
});

test('a single task is reviewed too, own commits are folded, and a report completes without a commit', async () => {
  const { project, worker } = await setup(AUTO);
  const single = (title, description) => engine.createTask({ project_id: project.id, title, description, agent_id: worker.id, status: 'queued' });
  const [work, report, redo] = await Promise.all([
    settle(single('Own commits', 'GOOD FIRST WORKER COMMITS').id, DONE),
    settle(single('Report', 'REPORT ONLY').id, DONE),
    settle(single('Redo', 'REJECT ONCE').id, DONE),
  ]);
  assert.equal(work.status, 'completed', work.events[0].detail);
  assert.equal(await count(work.worktree, 'HEAD'), 2);
  assert.match(await log(work.worktree), /^Own commits/);
  assert.equal(report.status, 'completed', report.events[0].detail);
  assert.equal(await count(report.worktree, 'HEAD'), 1);
  assert.equal(approvals(report.id)[0].status, 'approved');
  assert.equal(redo.status, 'completed', redo.events[0].detail);
  assert.equal(redo.runs.filter(run => run.agent_id === worker.id).length, 2);
});

test('work handed in by a manual member is reviewed and committed', async () => {
  const { project, member } = await setup(AUTO, true);
  const task = engine.createTask({ project_id: project.id, title: 'By hand', description: 'Write it', agent_id: member.id, status: 'queued' });
  const waiting = await settle(task.id, ['waiting_member']);
  writeFileSync(path.join(waiting.worktree, 'app.txt'), 'by hand\n');
  await submitWork(task.id, { report: 'Done by hand' });
  const done = await settle(task.id, DONE);
  assert.equal(done.status, 'completed', done.events[0].detail);
  assert.deepEqual(JSON.parse(approvals(task.id)[0].evidence).authors, ['member']);
  assert.ok(importWork);
});

test('a commit that fails is reported, can be retried and is not repeated', async () => {
  const { project, repo } = await setup(AUTO);
  const hooks = path.join(repo, 'hooks');
  await runCommand('git', ['config', 'core.hooksPath', hooks], { cwd: repo });
  const { chmodSync, mkdirSync, rmSync } = await import('node:fs');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "style check says no" >&2\nexit 1\n');
  chmodSync(path.join(hooks, 'pre-commit'), 0o755);
  const task = await settle(start(project, 'GOOD FIRST').id, DONE);
  assert.equal(task.status, 'delivery_failed');
  assert.match(task.delivery_error, /style check says no/);
  rmSync(path.join(hooks, 'pre-commit'));
  retryDelivery(task.id);
  const done = await settle(task.id, ['completed', 'delivery_failed']);
  assert.equal(done.status, 'completed', done.delivery_error);
  assert.equal(await count(done.worktree, 'HEAD'), 2);
  // A restart between the commit and the status change must find the commit instead of adding one.
  db.prepare("UPDATE tasks SET status='delivering',delivery_state='commit',delivery_head=? WHERE id=?").run(task.delivery_head, task.id);
  await processDelivery(task.id);
  assert.equal(engine.getTask(task.id).status, 'completed');
  assert.equal(await count(done.worktree, 'HEAD'), 2);
});

test('the switch needs the team workflow and keeps its own history', async () => {
  const { project } = await setup();
  assert.throws(() => engine.updateProject(project.id, { auto_accept: true, auto_pipeline: false }), /requires the team workflow/);
  const on = engine.updateProject(project.id, { auto_accept: true });
  assert.deepEqual([on.auto_accept, on.rework_limit], [1, 2]);
  assert.equal(engine.updateProject(project.id, { name: 'renamed' }).auto_accept, 1);
});
