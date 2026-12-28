import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkScript, db, engine, makeZip, settle, setup } from './helpers/hub.mjs';

const { importWork, submitWork, taskBrief, taskPackage, undoImport } = await import('../server/intake.mjs');
const { readZip, safePath } = await import('../server/unzip.mjs');
const { runCommand } = await import('../server/util.mjs');
const { git: gitTool, reviewSnapshot } = await import('../server/git-tools.mjs');
const good = checkScript('good', "if (require('node:fs').readFileSync('app.txt', 'utf8') !== 'good\\n') { console.error('expected good'); process.exit(3); }");
const start = (project, extra = {}) => engine.createTask({ title: 'Change app', description: 'CHECK EXPECTED', project_id: project.id, status: 'queued', ...extra });
const file = (task, name) => path.join(task.worktree, name);
const read = (task, name) => readFileSync(file(task, name), 'utf8');
// Git for Windows checks text files out with CRLF by default. Test both settings on every system: the worktree follows
// the setting, and what Git records keeps LF.
const lineEndings = [{ crlf: false, eol: '\n' }, { crlf: true, eol: '\r\n' }];
const setLineEndings = (repo, crlf) => runCommand('git', ['config', 'core.autocrlf', String(crlf)], { cwd: repo });
const recorded = async (task, name) => {
  const { tree } = await reviewSnapshot(task.worktree);
  return gitTool(task.worktree, ['cat-file', 'blob', `${tree}:${name}`]);
};
const done = ['awaiting_approval', 'awaiting_review', 'failed', 'changes_requested'];
const wait = id => settle(id, ['waiting_member', ...done]);

test('a member outside the Hub gets a package, and the returned ZIP goes through check, rework and review', async () => {
  const { project, member } = await setup({ check_command: good, rework_limit: 1 }, true);
  const { id } = start(project, { pipeline: true });
  let task = await wait(id);
  assert.equal(task.status, 'waiting_member', JSON.stringify(task.events));
  assert.equal(task.agent_id, member.id);
  assert.equal(task.stage, 'implement');

  const files = Object.fromEntries(readZip((await taskPackage(id)).data).map(item => [item.name, item.data.toString()]));
  assert.deepEqual(Object.keys(files).sort(), ['BRIEF.md', 'repo/.gitignore', 'repo/app.txt', 'repo/old.txt']);
  assert.equal(files['repo/app.txt'], 'start\n');
  assert.match(files['BRIEF.md'], /# Change app[\s\S]*CHECK EXPECTED[\s\S]*PLAN[\s\S]*## Check[\s\S]*DELETE\.txt/);

  const first = await importWork(id, makeZip([{ name: 'handin/repo/app.txt', data: 'bad\n' }, { name: 'handin/REPORT.md', data: 'First try' }]));
  assert.deepEqual(first, { files: ['app.txt'], warnings: [], report: 'First try' });
  await submitWork(id, {});
  task = await settle(id, done.concat('waiting_member'));
  // The queue may still show the old state for a moment, so wait for the rework.
  for (let i = 0; i < 200 && !engine.getTask(id).rework_count; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  task = await wait(id);
  assert.equal(task.status, 'waiting_member');
  assert.equal(task.agent_id, member.id, 'Rework goes back to the member who did the work');
  assert.match(taskBrief(id), /Automatic check failed[\s\S]*expected good/);
  assert.equal(task.intake_report, '');

  await importWork(id, makeZip([{ name: 'repo/app.txt', data: 'good\n' }, { name: 'repo/new/file.txt', data: 'new\n' }, { name: 'DELETE.txt', data: '- repo/old.txt\n# note\n' }]));
  await submitWork(id, { report: 'Second try' });
  task = await settle(id, done);
  assert.equal(task.status, 'awaiting_approval', JSON.stringify(task.events));
  assert.equal(read(task, 'new/file.txt'), 'new\n');
  assert.equal(existsSync(file(task, 'old.txt')), false);
  assert.deepEqual(db.prepare('SELECT stage,status FROM runs WHERE task_id=? ORDER BY rowid').all(id).map(run => `${run.stage}:${run.status}`),
    ['plan:completed', 'implement:completed', 'check:failed', 'implement:completed', 'check:completed', 'review:completed']);
  await assert.rejects(importWork(id, makeZip([{ name: 'repo/app.txt', data: 'late\n' }])), { statusCode: 409 });
});

for (const { crlf, eol } of lineEndings) test(`single tasks accept patches, undo imports and keep commits as one set of changes (autocrlf ${crlf})`, async () => {
  const { repo, project, member } = await setup({}, true);
  await setLineEndings(repo, crlf);
  const { id } = start(project, { agent_id: member.id });
  let task = await wait(id);
  assert.equal(task.status, 'waiting_member', JSON.stringify(task.events));
  const patch = '--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n-start\n+patched\n';
  assert.deepEqual((await importWork(id, `Here it is\n\`\`\`diff\n${patch}\`\`\`\n`)).files, ['app.txt']);
  await assert.rejects(importWork(id, patch), /does not fit/);
  assert.equal(read(task, 'app.txt'), `patched${eol}`);
  assert.equal(await recorded(task, 'app.txt'), 'patched\n');
  await undoImport(id);
  assert.equal(read(task, 'app.txt'), `start${eol}`);
  assert.equal(await recorded(task, 'app.txt'), 'start\n');
  await assert.rejects(undoImport(id), { statusCode: 409 });
  // A patch copied from a Windows editor has CRLF line endings.
  assert.deepEqual(await importWork(id, patch.replaceAll('\n', '\r\n')), { files: ['app.txt'], warnings: [], report: '' });
  assert.equal(await recorded(task, 'app.txt'), 'patched\n');
  await undoImport(id);
  await assert.rejects(importWork(id, 'no patch'), /No patch found/);
  await assert.rejects(importWork(id, 'diff --git a/l b/l\nnew file mode 120000\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+/etc/passwd\n'), /Links/);
  await assert.rejects(importWork(id, '--- a/../x.txt\n+++ b/../x.txt\n@@ -0,0 +1 @@\n+x\n'), /does not fit/);

  // The owner edits after an import, so undo would lose that edit.
  await importWork(id, patch);
  writeFileSync(file(task, 'extra.txt'), 'mine\n');
  await assert.rejects(undoImport(id), /Files changed after the import/);

  const git = args => runCommand('git', args, { cwd: task.worktree });
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  await git(['add', '-A']);
  await git(['-c', 'user.name=M', '-c', 'user.email=m@example.invalid', 'commit', '-m', 'member']);
  await assert.rejects(submitWork(id, {}), /report/);
  await submitWork(id, { report: 'Done' });
  task = await settle(id, done);
  assert.equal(task.status, 'awaiting_review');
  assert.equal((await git(['rev-parse', 'HEAD'])).stdout.trim(), head);
  assert.equal(read(task, 'extra.txt'), 'mine\n');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE task_id=? AND kind='acceptance' AND status='pending'").get(id).n, 1);
});

test('a bad ZIP is refused and leaves the worktree as it was', async () => {
  const { project, member } = await setup({}, true);
  const { id } = start(project, { agent_id: member.id });
  const task = await wait(id);
  const refuse = (files, error) => assert.rejects(importWork(id, Buffer.isBuffer(files) ? files : makeZip([{ name: 'repo/app.txt', data: 'changed\n' }, ...files])), error);
  await refuse([{ name: 'repo/../../out.txt', data: 'x' }], /cannot be used/);
  await refuse([{ name: '/abs.txt', data: 'x' }], /cannot be used/);
  await refuse([{ name: 'repo/.git/config', data: 'x' }], /cannot be used/);
  await refuse([{ name: 'repo/sub/.GIT/hooks/pre-commit', data: 'x' }], /cannot be used/);
  await refuse([{ name: 'repo/link', data: '/etc', mode: 0o120777 }], /Links/);
  await refuse([{ name: 'repo/APP.txt', data: 'x' }], /same name/);
  await refuse([{ name: 'repo/a.txt', data: 'x', sum: 1 }], /damaged/);
  await refuse([{ name: 'repo/a.txt', data: 'x'.repeat(5000), size: 10 }], /damaged/);
  await refuse([{ name: 'repo/a.txt', data: 'x', size: 300 * 1024 * 1024 }], /200 MB/);
  await refuse([{ name: 'repo/a.txt', data: 'x', flags: 0x801 }], /Encrypted/);
  await refuse([{ name: Buffer.from([0x72, 0x65, 0x70, 0x6f, 0x2f, 0xff]), data: 'x' }], /UTF-8/);
  await refuse([{ name: 'repo/old.txt/inner.txt', data: 'x' }], /same name/);
  await refuse(Buffer.from('not a zip'), /complete ZIP/);
  await refuse(makeZip([{ name: 'app.txt', data: 'x' }, { name: 'b.txt', data: 'x' }]), /folder named repo/);
  assert.equal((await runCommand('git', ['status', '--porcelain'], { cwd: task.worktree })).stdout, '');
  if (process.platform !== 'win32') {
    const outside = path.join(task.worktree, '..', 'outside');
    mkdirSync(outside); symlinkSync(outside, file(task, 'folder'));
    await refuse([{ name: 'repo/folder/x.txt', data: 'x' }], /Links/);
    assert.equal(existsSync(path.join(outside, 'x.txt')), false);
    rmSync(file(task, 'folder'));
  }
  for (const name of ['a/CON', 'nul.txt', 'a:b', 'a.', 'a//b', 'C:\\x', 'git~1/x', 'a\0b']) assert.throws(() => safePath(name), /cannot be used/, name);
  assert.equal(safePath('a\\b.txt'), 'a/b.txt');

  const mixed = await importWork(id, makeZip([{ name: 'repo\\app.txt', data: 'ok\n', store: true }, { name: 'repo/node_modules/x.js', data: 'x' }, { name: 'DELETE.txt', data: 'gone.txt' }, { name: '__MACOSX/repo/._app.txt', data: 'x' }]));
  assert.deepEqual(mixed.files, ['app.txt']);
  assert.equal(mixed.warnings.length, 2);
  assert.equal(existsSync(file(task, 'node_modules')), false);
});

for (const { crlf, eol } of lineEndings) test(`parts can go to a member while other workers build theirs (autocrlf ${crlf})`, async () => {
  const { repo, project, member } = await setup({ check_command: checkScript('parts', "for (const f of ['left/index.txt', 'right/index.txt']) require('node:fs').readFileSync(f)") }, true);
  await setLineEndings(repo, crlf);
  const { id } = start(project, { parallel: true });
  let part;
  for (let i = 0; i < 400 && part?.status !== 'waiting_member'; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 50));
    part = db.prepare("SELECT * FROM tasks WHERE parent_id=? AND agent_id=?").get(id, member.id);
  }
  assert.equal(part?.status, 'waiting_member', JSON.stringify(engine.getTask(id).events));
  assert.match(taskBrief(part.id), /## Paths you own\n\n- left/);
  const result = await importWork(part.id, makeZip([{ name: 'repo/left/index.txt', data: 'left\n' }, { name: 'repo/other.txt', data: 'x' }, { name: 'REPORT.md', data: 'Left done' }]));
  assert.match(result.warnings[0], /Outside the paths of this part: other\.txt/);
  await submitWork(part.id, {});
  // The integration step is implementation work too, but it needs a CLI.
  const task = await settle(id, done);
  assert.equal(task.status, 'awaiting_approval', JSON.stringify(task.events));
  for (const name of ['left', 'right']) {
    assert.equal(read(task, `${name}/index.txt`), `${name}${eol}`);
    assert.equal(await recorded(task, `${name}/index.txt`), `${name}\n`);
  }
  assert.ok(task.runs.some(run => run.stage === 'check' && run.status === 'completed'));
});

test('waiting work can be paused, resumed, handed to a CLI worker and cancelled', async () => {
  const { project, member, worker } = await setup({ check_command: good }, true);
  const { id } = start(project, { pipeline: true });
  let task = await wait(id);
  await importWork(id, makeZip([{ name: 'repo/notes.txt', data: 'draft\n' }]));
  engine.pauseTask(id);
  assert.equal(engine.getTask(id).status, 'paused');
  await assert.rejects(submitWork(id, { report: 'x' }), { statusCode: 409 });
  engine.resumeTask(id);
  task = await wait(id);
  assert.equal(task.status, 'waiting_member');
  assert.equal(read(task, 'notes.txt'), 'draft\n');
  engine.reassignTask(id, worker.id);
  task = await settle(id, done);
  assert.equal(read(task, 'notes.txt'), 'draft\n');
  assert.ok(task.runs.some(run => run.agent_id === worker.id));

  const other = start(project, { agent_id: member.id });
  await wait(other.id);
  engine.cancelTask(other.id);
  assert.equal(engine.getTask(other.id).status, 'cancelled');
  assert.throws(() => engine.addAgent({ name: 'no command', provider: 'custom', role: 'Worker' }));
});
