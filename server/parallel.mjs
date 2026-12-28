import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { db, newId, nowIso, parseJson, recordEvent } from './db.mjs';
import { git, reviewSnapshot } from './git-tools.mjs';
import { hasTerminal, substitute, teamPipeline } from './pipeline.mjs';

const MAX_WAVES = 5;
const MAX_PARTS = 12;

const unclear = message => Object.assign(new Error(message), { code: 'UNCLEAR_PLAN' });

// Reduce a path or glob to the file or directory it covers.
function scope(value) {
  const parts = String(value).replaceAll('\\', '/').replace(/^\.\//, '').split('/').filter(Boolean);
  if (/^([a-z]:)?\//i.test(String(value).replaceAll('\\', '/')) || parts.includes('..')) throw unclear(`Use paths inside the repository: ${value}`);
  const glob = parts.findIndex(part => /[*?{[]/.test(part));
  return (glob < 0 ? parts : parts.slice(0, glob)).join('/');
}

const covers = (owner, file) => owner === '' || owner === file || file.startsWith(`${owner}/`);

// Contracts often hold code blocks in other languages, so pair the fences line by line.
function fencedBlocks(text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  let open;
  lines.forEach((line, index) => {
    const fence = /^\s*(`{3,})\s*([^`]*)$/.exec(line);
    if (!fence) return;
    if (!open) open = { start: index, ticks: fence[1].length };
    else if (fence[1].length >= open.ticks && !fence[2].trim()) {
      blocks.push({ start: open.start, end: index, body: lines.slice(open.start + 1, index).join('\n') });
      open = undefined;
    }
  });
  return { lines, blocks };
}

export function parsePlan(text, workers) {
  const { lines, blocks } = fencedBlocks(text);
  const planBlocks = blocks.filter(block => block.body.includes('"waves"'));
  const plan = parseJson(planBlocks.at(-1)?.body || '');
  if (!Array.isArray(plan?.waves)) throw unclear('The plan needs one JSON block with a "waves" list.');
  if (!plan.waves.length) return null;
  if (plan.waves.length > MAX_WAVES || plan.waves.flat().length > MAX_PARTS) throw unclear(`Use at most ${MAX_WAVES} waves and ${MAX_PARTS} parts.`);
  let turn = 0;
  const waves = plan.waves.map(wave => {
    if (!Array.isArray(wave) || !wave.length) throw unclear('Each wave needs at least one part.');
    const parts = wave.map(part => {
      const title = String(part?.title || '').trim().slice(0, 120);
      const instructions = String(part?.instructions || '').trim();
      if (!title || !instructions || !Array.isArray(part.files) || !part.files.length) throw unclear('Each part needs a title, files and instructions.');
      // A lead may answer with the provider instead of the name. Accept it when only one worker matches.
      const wanted = String(part.worker || '').trim().toLowerCase();
      const sameProvider = workers.filter(worker => worker.provider === wanted);
      const named = workers.find(worker => worker.name.toLowerCase() === wanted) || (sameProvider.length === 1 ? sameProvider[0] : undefined);
      const terminal = part.terminal === true;
      const able = terminal ? workers.filter(hasTerminal) : workers;
      if (!able.length) throw unclear(`"${title}" needs a terminal, but no worker has one. Plan it without commands.`);
      if (named && !able.includes(named)) throw unclear(`"${title}" needs a terminal, but ${named.name} has none. Choose ${able.map(worker => worker.name).join(' or ')}.`);
      return { title, instructions, terminal, files: part.files.map(scope), worker: named || able[turn++ % able.length] };
    });
    parts.forEach((part, index) => {
      for (const other of parts.slice(index + 1)) {
        const clash = part.files.find(a => other.files.some(b => covers(a, b) || covers(b, a)));
        if (clash !== undefined) throw unclear(`"${part.title}" and "${other.title}" run at the same time but share ${clash || 'the whole repository'}. Give them separate paths or put them in different waves.`);
      }
    });
    return parts;
  });
  return { waves, contract: lines.filter((_, index) => !planBlocks.some(block => index >= block.start && index <= block.end)).join('\n').trim() };
}

// Cursor still takes the prompt on the command line, which Windows limits to 32,767 characters.
const FILE_LIST_LIMIT = 20_000;

// Group files by folder so the plan covers the whole repository. When that is still too long,
// shorten the longest folders first, then fold deep folders into their parents. Counts stay exact.
export function describeFiles(files, limit = FILE_LIST_LIMIT) {
  const render = (depth, names) => {
    const folders = new Map();
    for (const file of files) {
      const parts = file.split('/');
      const folder = parts.slice(0, Math.min(depth, parts.length - 1)).join('/');
      if (!folders.has(folder)) folders.set(folder, []);
      folders.get(folder).push(parts.slice(folder ? folder.split('/').length : 0).join('/'));
    }
    return [...folders].map(([folder, list]) => {
      const more = list.length - names;
      const shown = list.slice(0, names).join(', ');
      return `${folder ? `${folder}/` : './'} (${list.length}): ${shown}${more > 0 ? `${shown ? ', ' : ''}[${more} more not listed]` : ''}`;
    }).join('\n');
  };
  let text = render(Infinity, Infinity);
  for (const names of [200, 100, 50, 25, 10, 3, 0]) {
    if (text.length <= limit) return text;
    text = render(Infinity, names);
  }
  for (let depth = 6; text.length > limit && depth >= 0; depth--) text = render(depth, 0);
  return text;
}

export async function planningContext(cwd, workers) {
  // -z keeps names outside ASCII readable. Git escapes them otherwise.
  const files = (await git(cwd, ['ls-files', '-z'])).split('\0').filter(Boolean);
  const list = describeFiles(files);
  return `\n\nWorkers available (use these exact names): ${workers.map(worker => `${worker.name} [${worker.provider}, ${worker.mode === 'manual' ? 'works outside the Hub from a written brief and returns files, cannot run commands here' : hasTerminal(worker) ? 'can run commands' : 'no terminal, edits files only'}]`).join(', ')}
Files in the repository (${files.length}), grouped by folder:\n${list}${list.includes(' more not listed]') ? '\nSome names are left out. Look inside those folders before you assign paths in them.' : ''}`;
}

// Runs inside the transaction that records the finished plan.
export function createParts(task, plan, now) {
  db.prepare("UPDATE tasks SET status='cancelled',updated_at=? WHERE parent_id=? AND status IN ('draft','queued','waiting_member','paused','failed')").run(now, task.id);
  db.prepare('UPDATE tasks SET wave=0 WHERE parent_id=?').run(task.id);
  const insert = db.prepare(`INSERT INTO tasks (id,project_id,title,description,status,priority,source,source_id,agent_id,loop_key,created_at,updated_at,stage,parent_id,wave,part_files,base_sha,needs_terminal)
    VALUES (?,?,?,?,?,?,'local',?,?,?,?,?,'part',?,?,?,?,?)`);
  plan.waves.forEach((parts, index) => {
    for (const part of parts) {
      const others = parts.filter(item => item !== part).map(item => `- ${item.title}: ${item.files.join(', ') || 'whole repository'}`).join('\n');
      const description = `Overall goal: ${task.title}\n${task.description}\n\nShared plan and contracts:\n${plan.contract}\n\nYour part: ${part.title}\n${part.instructions}\n\nPaths you own:\n${part.files.map(file => `- ${file || 'whole repository'}`).join('\n')}${others ? `\n\nOther workers are building these parts at the same time in separate copies. You cannot see their work, so rely on the contracts and leave their paths alone:\n${others}` : ''}`;
      const id = newId();
      insert.run(id, task.project_id, `${task.title} · ${part.title}`, description, index ? 'draft' : 'queued', task.priority, id, part.worker.id,
        `${task.project_id}:${id}`, now, now, task.id, index + 1, JSON.stringify(part.files), task.base_sha, Number(part.terminal));
      recordEvent(id, 'task_created', 'Agent Hub', `Wave ${index + 1} · ${part.worker.name}`);
    }
  });
  db.prepare('UPDATE tasks SET wave=1,parts_head=? WHERE id=?').run(task.base_sha, task.id);
  recordEvent(task.id, 'parts_created', 'Agent Hub', `${plan.waves.flat().length} parts in ${plan.waves.length} waves.`);
}

async function withIndex(cwd, tree, change) {
  const index = path.join((await git(cwd, ['rev-parse', '--absolute-git-dir'])).trim(), `parts-${randomUUID()}`);
  try {
    await git(cwd, ['read-tree', tree], { index });
    await change(index);
    return (await git(cwd, ['write-tree'], { index })).trim();
  } finally { await unlink(index).catch(() => {}); }
}

const commitTree = async (cwd, tree, parent, message) => (await git(cwd, ['-c', 'user.name=Agent Hub', '-c', 'user.email=agent-hub@localhost',
  'commit-tree', tree, '-p', parent, '-m', message])).trim();

// Merge one wave without touching any branch. If two parts changed the same lines, the owner of the path wins
// and the other change is reported to the integrator.
export async function mergeWave(cwd, base, parts) {
  let head = base;
  let merged = [];
  const dropped = [];
  for (const part of parts) {
    const { tree } = await reviewSnapshot(part.worktree);
    if (tree === (await git(cwd, ['rev-parse', `${base}^{tree}`])).trim()) continue;
    const commit = await commitTree(cwd, tree, base, part.title);
    const lines = (await git(cwd, ['-c', 'merge.renames=false', 'merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', head, commit], { diff: true })).split('\0').filter(Boolean);
    let result = lines[0];
    const conflicts = [...new Set(lines.slice(1))];
    if (conflicts.length) {
      const previous = head;
      result = await withIndex(cwd, result, async index => {
        for (const file of conflicts) {
          const mine = part.files.some(owner => covers(owner, file));
          const winner = mine ? commit : previous;
          const entry = (await git(cwd, ['ls-tree', '-z', winner, '--', file])).split('\0')[0];
          await git(cwd, ['update-index', '--force-remove', '--', file], { index });
          if (entry) {
            const [mode, , sha] = entry.split('\t')[0].split(' ');
            await git(cwd, ['update-index', '--add', '--cacheinfo', `${mode},${sha},${file}`], { index });
          }
          const lost = await git(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', base, mine ? previous : commit, '--', file]);
          dropped.push({ file, from: mine ? merged.join(', ') : part.title, diff: lost.slice(0, 6000) });
        }
      });
    }
    head = await commitTree(cwd, result, base, `Merged ${part.title}`);
    merged = [...merged, part.title];
  }
  return { head, merged, dropped };
}

const busy = new Set();

async function advance(parent, emit) {
  const parts = db.prepare('SELECT * FROM tasks WHERE parent_id=? AND wave=? ORDER BY rowid').all(parent.id, parent.wave)
    .map(part => ({ ...part, files: parseJson(part.part_files, []) }));
  const team = teamPipeline(db.prepare('SELECT team_id FROM projects WHERE id=?').get(parent.project_id).team_id);
  for (const part of parts.filter(item => item.status === 'failed' && !item.rework_count)) {
    // One other worker takes over before the owner has to step in.
    const other = substitute(team, part.id, 'part', part.agent_id, !!part.needs_terminal);
    db.prepare('UPDATE tasks SET rework_count=1 WHERE id=?').run(part.id);
    if (!other) continue;
    db.prepare("UPDATE tasks SET status='queued',agent_id=?,attempts=0,retry_at='',updated_at=? WHERE id=? AND status='failed'").run(other.id, nowIso(), part.id);
    recordEvent(part.id, 'task_reassigned', 'Agent Hub', `Previous worker failed. Reassigned to ${other.name}.`);
    emit('task.updated', { taskId: part.id });
    return;
  }
  const stuck = parts.filter(part => part.status === 'failed' && part.rework_count);
  if (stuck.length && !parts.some(part => ['queued', 'running', 'waiting_member'].includes(part.status))) {
    const detail = `Wave ${parent.wave} is waiting for you. Retry or cancel: ${stuck.map(part => part.title).join(', ')}.`;
    const last = db.prepare("SELECT detail,created_at FROM events WHERE task_id=? AND type='parts_blocked' ORDER BY rowid DESC LIMIT 1").get(parent.id);
    // Report each block once, and again only if a part was retried and failed again.
    if (last?.detail !== detail || stuck.some(part => part.updated_at > last.created_at)) {
      recordEvent(parent.id, 'parts_blocked', 'Agent Hub', detail);
      emit('task.updated', { taskId: parent.id });
    }
    return;
  }
  // A cancelled part is one the owner chose to skip.
  if (parts.some(part => !['completed', 'cancelled'].includes(part.status))) return;
  const { head, merged, dropped } = await mergeWave(parent.worktree, parent.parts_head, parts.filter(part => part.status === 'completed'));
  const following = db.prepare('SELECT id FROM tasks WHERE parent_id=? AND wave=?').all(parent.id, parent.wave + 1);
  if (!following.length) {
    await git(parent.worktree, ['read-tree', '--reset', '-u', head]);
    await git(parent.worktree, ['reset', '-q', 'HEAD']);
  }
  const now = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    const live = db.prepare("SELECT status,wave FROM tasks WHERE id=?").get(parent.id);
    if (live.status !== 'waiting_parts' || live.wave !== parent.wave) { db.exec('ROLLBACK'); return; }
    const note = db.prepare('INSERT INTO messages (id,task_id,sender,recipient,body,created_at) VALUES (?,?,?,?,?,?)');
    for (const part of parts) {
      const report = part.status === 'completed' && db.prepare('SELECT sender,body FROM messages WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(part.id);
      if (report) note.run(newId(), parent.id, report.sender, team.integrate.name, `${part.title}\n${report.body.slice(-3000)}`, now);
    }
    for (const item of dropped) note.run(newId(), parent.id, 'Agent Hub', team.integrate.name, `Overlapping edit in ${item.file}. This change from ${item.from} was left out of the merge. Add whatever is still needed:\n${item.diff}`, now);
    recordEvent(parent.id, 'parts_merged', 'Agent Hub', `Wave ${parent.wave}: merged ${merged.length} parts${dropped.length ? `, ${dropped.length} overlapping edits left to the integrator` : ''}.`);
    if (following.length) {
      db.prepare('UPDATE tasks SET wave=wave+1,parts_head=?,progress=MIN(70,progress+15),updated_at=? WHERE id=?').run(head, now, parent.id);
      db.prepare("UPDATE tasks SET status='queued',base_sha=?,updated_at=? WHERE parent_id=? AND wave=? AND status='draft'").run(head, now, parent.id, parent.wave + 1);
    } else {
      db.prepare("UPDATE tasks SET status='queued',stage='integrate',agent_id=?,attempts=0,retry_at='',parts_head=?,progress=75,updated_at=? WHERE id=?")
        .run(team.integrate.id, head, now, parent.id);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export async function pumpParts(emit) {
  for (const parent of db.prepare("SELECT * FROM tasks WHERE status='waiting_parts'").all()) {
    if (busy.has(parent.id)) continue;
    busy.add(parent.id);
    try { await advance(parent, emit); }
    catch (error) {
      db.prepare("UPDATE tasks SET status='failed',stage='plan',updated_at=? WHERE id=? AND status='waiting_parts'").run(nowIso(), parent.id);
      recordEvent(parent.id, 'parts_failed', 'Agent Hub', error.message);
    } finally { busy.delete(parent.id); }
    if (db.prepare('SELECT status,wave FROM tasks WHERE id=?').get(parent.id).status !== 'waiting_parts') emit('task.updated', { taskId: parent.id });
  }
}
