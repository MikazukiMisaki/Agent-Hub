// Work for members that no CLI can start. The Hub writes a brief and a package, the owner carries them over,
// and the files that come back go through the same check and review as a run.
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { db, dataDir, newId, nowIso, parseJson, publicTask, recordEvent } from './db.mjs';
import { changedFiles, git, reviewSnapshot, treeOf } from './git-tools.mjs';
import { addNote, openAcceptance, queueCheck, startReviewStage } from './stages.mjs';
import { readZip, safePath } from './unzip.mjs';

const busy = new Set();
const conflict = message => Object.assign(new Error(message), { statusCode: 409 });

// Files change only while the member holds the task, and one request at a time.
async function exclusive(taskId, action) {
  if (busy.has(taskId)) throw conflict('Another hand-in for this task is still being processed.');
  busy.add(taskId);
  try { return await action(); } finally { busy.delete(taskId); }
}

function waiting(taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) throw Object.assign(new Error('找不到任务'), { statusCode: 404 });
  if (task.status !== 'waiting_member') throw conflict('This task is not waiting for a member.');
  if (!task.worktree || !existsSync(task.worktree)) throw conflict('The worktree of this task is missing.');
  return task;
}

const details = task => ({
  project: db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id),
  agent: db.prepare('SELECT * FROM agents WHERE id=?').get(task.agent_id),
});

export async function offerToMember(task, agent, emit) {
  const { head } = await reviewSnapshot(task.worktree);
  const result = db.prepare(`UPDATE tasks SET status='waiting_member',progress=25,intake_head=CASE WHEN intake_head='' THEN ? ELSE intake_head END,updated_at=?
    WHERE id=? AND status='queued' AND agent_id=? AND stage=? AND check_pending=0`).run(head, nowIso(), task.id, agent.id, task.stage);
  if (!result.changes) return;
  recordEvent(task.id, 'member_waiting', 'Agent Hub', `The brief for ${agent.name} is ready. Hand it over and bring the finished files back.`);
  emit?.('task.updated', { taskId: task.id });
}

const cut = (text, limit) => text.length > limit ? `${text.slice(0, limit)}\n[… ${text.length - limit} characters left out …]` : text;

export function taskBrief(taskId) {
  const task = waiting(taskId);
  const { project, agent } = details(task);
  const owned = task.stage === 'part' ? parseJson(task.part_files, []) : [];
  const revisions = db.prepare("SELECT detail FROM events WHERE task_id=? AND type='rework_queued' AND actor='Human Owner' ORDER BY rowid").all(task.id);
  const notes = db.prepare('SELECT sender,recipient,body FROM messages WHERE task_id=? ORDER BY rowid DESC LIMIT 12').all(task.id).reverse();
  const list = items => items.map(item => `- ${item}`).join('\n');
  return [
    `# ${task.title}`,
    list([`Project: ${project.name}`, `Member: ${agent.name}`, `Role: ${agent.role || 'Worker'}`, `Branch: ${task.branch}`, `Task ID: ${task.id}`]),
    revisions.length ? `## Owner decisions\n\nThese change the acceptance criteria. Later ones win over earlier ones and over the task text.\n\n${revisions.map((row, i) => `${i + 1}. ${row.detail}`).join('\n')}` : '',
    `## Task\n\n${task.description || task.title}`,
    owned.length ? `## Paths you own\n\n${list(owned.map(file => file || 'the whole repository'))}\n\nOther members work on the rest at the same time. Leave their paths alone.` : '',
    notes.length ? `## Notes so far\n\n${notes.map(note => `### ${note.sender} to ${note.recipient || 'team'}\n\n${cut(note.body, 9000)}`).join('\n\n')}` : '',
    project.check_command ? `## Check\n\nAgent Hub runs this command after the hand-in. Only a zero exit code goes on to review.\n\n    ${project.check_command}` : '',
    `## How to hand in

The package holds the current files under \`repo/\`. Work on those files, not on an older copy.

Return one of these:

1. A ZIP file with
   - \`repo/…\`: every file you added or changed, complete, at its path in the repository. Leave out files you did not touch, dependencies and build output.
   - \`REPORT.md\`: what you changed, which checks you ran and their results, and what is left open.
   - \`DELETE.txt\`: only if files should be removed, one repository path per line.
2. A patch in \`git diff\` format, with the report as text.

State only results you have seen yourself. If something could not be checked, say so in the report.`,
  ].filter(Boolean).join('\n\n') + '\n';
}

export async function taskPackage(taskId) {
  const task = waiting(taskId);
  const brief = taskBrief(taskId);
  const { tree } = await reviewSnapshot(task.worktree);
  const folder = path.join(dataDir, 'prompts', `package-${randomUUID()}`);
  // Git accepts forward slashes everywhere and takes the name of an added file from the last one.
  const inside = name => path.join(folder, name).replaceAll('\\', '/');
  mkdirSync(folder, { recursive: true });
  try {
    writeFileSync(path.join(folder, 'BRIEF.md'), brief);
    // The files keep the line endings stored in Git, so a returned file does not differ in every line.
    await git(task.worktree, ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=zip', `--output=${inside('package.zip')}`,
      `--add-file=${inside('BRIEF.md')}`, '--prefix=repo/', tree], { timeout: 120_000 });
    return { name: `${task.branch.replace(/^agent-hub\//, '').replace(/[^\w.-]+/g, '-') || task.id}.zip`, data: readFileSync(path.join(folder, 'package.zip')) };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

// Never follow a link out of the worktree, and never replace a folder with a file.
function target(root, name) {
  const parts = safePath(name).split('/');
  let at = root;
  parts.forEach((part, i) => {
    at = path.join(at, part);
    const info = lstatSync(at, { throwIfNoEntry: false });
    if (info?.isSymbolicLink()) throw new Error(`Links in the worktree cannot be changed by a hand-in: ${name}`);
    if (info && (i < parts.length - 1 ? !info.isDirectory() : !info.isFile())) throw new Error(`A folder and a file have the same name: ${name}`);
  });
  return at;
}

function layout(entries) {
  const tops = new Set(entries.map(entry => entry.name.split('/')[0]));
  const inside = name => entries.some(entry => entry.name.startsWith(name));
  // Many tools put everything into one extra folder.
  const root = !inside('repo/') && tops.size === 1 ? `${[...tops][0]}/` : '';
  const text = name => entries.find(entry => entry.name.toLowerCase() === (root + name).toLowerCase())?.data.toString('utf8').replace(/^\uFEFF/, '') || '';
  const files = entries.filter(entry => entry.name.startsWith(`${root}repo/`)).map(entry => ({ ...entry, name: entry.name.slice(root.length + 5) }));
  const removed = text('DELETE.txt').split(/\r?\n/).map(line => line.trim().replace(/^[-*] /, '').replace(/^`|`$/g, '').replace(/^\.?\/?repo\//, '')).filter(line => line && !line.startsWith('#'));
  if (!files.length && !removed.length) throw new Error('The ZIP needs a folder named repo with the changed files at their repository paths.');
  return { files, removed, report: text('REPORT.md').trim().slice(0, 60_000) };
}

async function ignored(cwd, names) {
  if (!names.length) return new Set();
  const found = await git(cwd, ['check-ignore', '-z', '--stdin'], { input: `${names.join('\0')}\0`, diff: true });
  return new Set(found.split('\0').filter(Boolean));
}

async function applyZip(task, buffer) {
  const { files, removed, report } = layout(readZip(buffer));
  // Check every path first, so that a bad one leaves the worktree as it was.
  const paths = new Map(files.map(file => [file.name, target(task.worktree, file.name)]));
  const gone = removed.map(name => target(task.worktree, name));
  const skip = await ignored(task.worktree, files.map(file => file.name));
  const writes = files.filter(file => !skip.has(file.name)).map(file => [paths.get(file.name), file.data]);
  for (const [file, data] of writes) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  const missing = removed.filter((name, i) => !existsSync(gone[i]));
  for (const file of gone) rmSync(file, { force: true });
  return { report, warnings: [
    skip.size ? `Skipped ${skip.size} files that .gitignore leaves out: ${[...skip].slice(0, 5).join(', ')}` : '',
    missing.length ? `Listed in DELETE.txt but not found: ${missing.slice(0, 5).join(', ')}` : '',
  ].filter(Boolean) };
}

async function applyPatch(task, text) {
  const fenced = /^[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*$/m.exec(text);
  const body = `${(fenced && !/^(diff --git|--- )/m.test(text.slice(0, fenced.index)) ? fenced[2] : text).replace(/\r\n/g, '\n').replace(/\n+$/, '')}\n`;
  if (!/^(diff --git |--- )/m.test(body)) throw new Error('No patch found. Paste the output of git diff.');
  if (/^(new file mode|new mode|old mode|deleted file mode) (120000|160000)$/m.test(body) || /^index [0-9a-f]+\.\.[0-9a-f]+ (120000|160000)$/m.test(body)) {
    throw new Error('Links and submodules cannot be changed by a hand-in.');
  }
  const names = [...body.matchAll(/^(?:---|\+\+\+) (?!\/dev\/null)([^\t\n]+)/gm)].map(match => match[1]);
  const level = names.length && names.every(name => !/^"?[ab]\//.test(name)) ? '-p0' : '-p1';
  const args = ['apply', '--recount', '--whitespace=nowarn', level];
  let last;
  // A pasted patch loses CRLF line endings, so allow for that in a second try.
  for (const extra of [[], ['--ignore-whitespace']]) {
    try {
      await git(task.worktree, [...args, ...extra, '--check', '-'], { input: body });
      await git(task.worktree, [...args, ...extra, '-'], { input: body });
      return { report: '', warnings: extra.length ? ['The patch only applied after differences in spaces or line endings were ignored.'] : [] };
    } catch (error) { last ||= error; }
  }
  throw new Error(`The patch does not fit the current files:\n${last.message}`);
}

const changes = async (cwd, from, to) => (await git(cwd, ['diff', '--no-renames', '--name-only', '-z', from, to])).split('\0').filter(Boolean);

async function restore(cwd, tree) {
  await git(cwd, ['add', '-A', '--', '.']);
  await git(cwd, ['read-tree', '--reset', '-u', tree]);
  await git(cwd, ['reset', '-q', 'HEAD']);
}

export function importWork(taskId, input, emit) {
  return exclusive(taskId, async () => {
    const task = waiting(taskId);
    const { tree: before } = await reviewSnapshot(task.worktree);
    let result;
    try { result = Buffer.isBuffer(input) ? await applyZip(task, input) : await applyPatch(task, String(input || '')); }
    catch (error) {
      if ((await reviewSnapshot(task.worktree)).tree !== before) await restore(task.worktree, before);
      throw error;
    }
    const { tree: after } = await reviewSnapshot(task.worktree);
    const files = await changes(task.worktree, before, after);
    const owned = task.stage === 'part' ? parseJson(task.part_files, []).filter(Boolean) : [];
    const outside = owned.length ? files.filter(file => !owned.some(own => file === own || file.startsWith(`${own.replace(/\/+$/, '')}/`))) : [];
    if (outside.length) result.warnings.push(`Outside the paths of this part: ${outside.slice(0, 5).join(', ')}`);
    if (!files.length) result.warnings.push('Nothing changed. The files are the same as in the worktree.');
    db.prepare('UPDATE tasks SET intake_undo=?,intake_report=CASE WHEN ?<>\'\' THEN ? ELSE intake_report END,updated_at=? WHERE id=?')
      .run(files.length ? `${before}:${after}` : task.intake_undo, result.report, result.report, nowIso(), taskId);
    if (files.length) recordEvent(taskId, 'work_imported', 'Human Owner', `${files.length} files changed: ${files.slice(0, 20).join(', ')}${files.length > 20 ? ' …' : ''}`);
    emit?.('task.updated', { taskId });
    return { files, warnings: result.warnings, report: result.report };
  });
}

export function undoImport(taskId, emit) {
  return exclusive(taskId, async () => {
    const task = waiting(taskId);
    const [before, after] = task.intake_undo.split(':');
    if (!before) throw conflict('There is no import to undo.');
    if ((await reviewSnapshot(task.worktree)).tree !== after) throw conflict('Files changed after the import, so it cannot be undone safely.');
    await restore(task.worktree, before);
    db.prepare("UPDATE tasks SET intake_undo='',intake_report='',updated_at=? WHERE id=?").run(nowIso(), taskId);
    recordEvent(taskId, 'import_undone', 'Human Owner', 'The last import was undone.');
    emit?.('task.updated', { taskId });
    return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
  });
}

export function submitWork(taskId, input, emit) {
  return exclusive(taskId, async () => {
    const task = waiting(taskId);
    const { project, agent } = details(task);
    const report = String(input.report || task.intake_report || '').trim();
    if (!report) throw new Error('Add the member’s report before handing in.');
    if (report.length > 60_000) throw new Error('The report is too long.');
    if ((await git(task.worktree, ['branch', '--show-current'])).trim() !== task.branch) throw conflict('The checked-out branch does not match the task branch.');
    if ((await changedFiles(task.worktree)).some(file => file.conflict)) throw conflict('Resolve the merge conflicts in the worktree first.');
    const { head, tree } = await reviewSnapshot(task.worktree);
    if (head !== task.intake_head) {
      // A member who worked in the folder may have committed. The Hub reviews one set of uncommitted changes.
      const linear = await git(task.worktree, ['merge-base', '--is-ancestor', task.intake_head, head]).then(() => true, () => false);
      if (!linear) throw conflict('The branch history changed. Restore the original commit before handing in.');
      await git(task.worktree, ['reset', '--soft', task.intake_head]);
      recordEvent(taskId, 'commits_folded', 'Agent Hub', 'Commits made by the member were turned back into uncommitted changes. The files are the same.');
    }
    const changed = tree !== await treeOf(task.worktree, task.base_sha || task.intake_head);
    if (!changed && task.stage) throw new Error('No files have changed yet. Import the finished work first.');
    db.exec('BEGIN IMMEDIATE');
    try {
      waiting(taskId);
      const now = nowIso();
      db.prepare(`INSERT INTO runs (id,task_id,agent_id,agent_name,provider,status,exit_code,output,model,started_at,finished_at,stage)
        VALUES (?,?,?,?,?,'completed',0,?,'manual',?,?,?)`).run(newId(), taskId, agent.id, agent.name, agent.provider, report, now, now, task.stage);
      db.prepare("UPDATE tasks SET intake_head='',intake_undo='',intake_report='',delivery_tree='',updated_at=? WHERE id=?").run(now, taskId);
      addNote(taskId, agent.name, 'team', report, now);
      recordEvent(taskId, 'work_submitted', agent.name, 'The finished work was handed in.');
      if (task.stage === 'part') db.prepare("UPDATE tasks SET status='completed',progress=100 WHERE id=?").run(taskId);
      else if (project.check_command && changed) queueCheck(taskId, project.check_command);
      else if (task.stage) startReviewStage(task, project, agent.name);
      else openAcceptance(task, project, agent.name, report);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    emit?.('task.updated', { taskId });
    return publicTask(db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId));
  });
}
