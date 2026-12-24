import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-parallel-'));
process.env.AGENT_HUB_DATA_DIR = path.join(root, 'data');
process.env.AGENT_HUB_RETRY_DELAY_MS = '50';
const { db } = await import('../server/db.mjs');
const engine = await import('../server/engine.mjs');
const { commandSpec, finalMessage } = await import('../server/adapters.mjs');
const { describeFiles, parsePlan, planningContext } = await import('../server/parallel.mjs');
const { fitSections, splitDiff } = await import('../server/evidence.mjs');
const { nextStep } = await import('../server/pipeline.mjs');
const { orphanTree, stopOrphans } = await import('../server/orphans.mjs');
const { runCommand, powershellArgs } = await import('../server/util.mjs');

engine.initializeEngine(() => {});
// The engine keeps polling, so remove the files only when the process ends.
process.once('exit', () => { try { db.close(); rmSync(root, { recursive: true, force: true }); } catch { /* Windows may hold a handle */ } });

const log = path.join(root, 'log.jsonl');
const script = path.join(root, 'agent.cjs');
writeFileSync(script, `
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
const at = name => args[args.indexOf(name) + 1];
const raw = args.includes('--prompt-file') ? fs.readFileSync(at('--prompt-file'), 'utf8') : fs.readFileSync(0, 'utf8');
const agy = args.includes('--input-format');
const prompt = agy ? JSON.parse(raw).message.content : raw;
const who = at('--model');
const start = Date.now();
const say = text => {
  if (args[0] === 'exec') {
    console.log(JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5' }));
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));
  } else if (agy) console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: text } }));
  else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }));
};
const write = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
const done = (stage, text) => setTimeout(() => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ who, stage, start, end: Date.now(), conflict: prompt.includes('Overlapping edit in shared.txt') }) + '\\n');
  say(text);
// Worktrees are added one at a time, over a second each on Windows. Parts must outlast that to overlap.
}, stage === 'part' ? 5000 : 0);
if (prompt.includes('Plan this for several workers')) {
  const part = (title, worker, files) => ({ title, worker, files, instructions: 'Build ' + title });
  const waves = [[part('skeleton', 'codex', ['src/core'])],
    [part('player', 'codex', ['src/player']), part('enemies', 'antigravity', ['src/enemies/**']), part('sound', 'grok', ['src/sound']), part('levels', 'deepseek', ['src/levels', 'shared.txt'])]];
  done('plan', 'CONTRACT: tick(dt)\\n\`\`\`json\\n' + JSON.stringify({ waves }) + '\\n\`\`\`');
} else if (prompt.includes('Build your part now')) {
  if (!prompt.includes('CONTRACT: tick(dt)')) throw Error('No contract');
  const title = /Your part: (\\w+)/.exec(prompt)[1];
  if (title === 'sound' && who === 'grok') { console.error('quota exhausted'); process.exit(1); }
  if (title !== 'skeleton' && !fs.existsSync('src/core/index.js')) throw Error('Skeleton missing');
  write('src/' + (title === 'skeleton' ? 'core' : title) + '/index.js', title + '\\n');
  if (['player', 'levels'].includes(title)) write('shared.txt', title + '\\n');
  done('part', title + ' done');
} else if (prompt.includes('Several workers built parts')) {
  write('src/main.js', 'main\\n');
  done('integrate', 'INTEGRATED');
} else done(prompt.includes('Check each acceptance criterion') ? 'qa' : 'review', 'Looks right\\n**VERDICT: PASS**');
`);
const command = path.join(root, process.platform === 'win32' ? 'agent.cmd' : 'agent');
writeFileSync(command, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
chmodSync(command, 0o755);

async function repository(name) {
  const repo = path.join(root, name);
  mkdirSync(repo);
  await runCommand('git', ['init', '--initial-branch=main'], { cwd: repo });
  writeFileSync(path.join(repo, 'shared.txt'), 'base\n');
  await runCommand('git', ['add', '.'], { cwd: repo });
  await runCommand('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial'], { cwd: repo });
  return repo;
}

function makeTeam(name, rows) {
  const members = rows.map(([label, provider, role, cli = command]) => ({
    agent_id: engine.addAgent({ name: label, provider, role, command: cli }).id, role, model_override: label.split(' ')[0],
    permissions: ['Worker', 'Developer'].includes(role) ? ['repo:read', 'repo:write'] : ['repo:read'] }));
  return engine.createTeam({ name, orchestrator_agent_id: members[0].agent_id, members });
}

async function settle(id, statuses, tries = 1200) {
  for (let i = 0; i < tries; i++) {
    const task = engine.getTask(id);
    if (statuses.includes(task.status)) return task;
    await delay(50);
  }
  assert.fail(`Task stayed ${engine.getTask(id).status}: ${engine.getTask(id).events.map(event => event.detail).join(' | ')}`);
}

test('five agents plan, build in parallel, merge, integrate and review one task', async () => {
  const repo = await repository('game');
  const team = makeTeam('Parallel', [['claude', 'claude', 'Main Orchestrator'], ['codex', 'codex', 'Worker'], ['antigravity', 'antigravity', 'Developer'],
    ['grok', 'grok', 'Developer'], ['deepseek', 'workbuddy', 'Developer'], ['reviewer', 'claude', 'Reviewer']]);
  const project = await engine.createProject({ name: 'Game', path: repo, team_id: team.id, auto_pipeline: true });
  const task = engine.createTask({ title: 'Build a game', description: 'A small game.', project_id: project.id, parallel: true, status: 'queued' });
  const finished = await settle(task.id, ['awaiting_approval', 'failed', 'changes_requested']);
  assert.equal(finished.status, 'awaiting_approval', JSON.stringify(finished.events.slice(0, 4)));
  const runs = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  const parts = runs.filter(run => run.stage === 'part').slice(1);
  assert.equal(parts.length, 4);
  const together = parts.filter(run => run.who !== 'codex' || run.start < Math.min(...parts.map(item => item.end)));
  assert.ok(together.filter(run => parts.some(other => other !== run && other.start < run.end && run.start < other.end)).length >= 3, 'Parts did not overlap');
  assert.deepEqual(runs.filter(run => run.stage !== 'part').map(run => run.stage), ['plan', 'integrate', 'review']);
  for (const file of ['core', 'player', 'enemies', 'sound', 'levels']) assert.ok(existsSync(path.join(finished.worktree, 'src', file, 'index.js')), file);
  // The owner of shared.txt wins and the integrator is told about the other edit.
  assert.equal(readFileSync(path.join(finished.worktree, 'shared.txt'), 'utf8').trim(), 'levels');
  assert.equal(runs.find(run => run.stage === 'integrate').conflict, true);
  // Grok failed, so another worker took over its part.
  const sound = db.prepare("SELECT * FROM tasks WHERE parent_id=? AND title LIKE '%sound'").get(task.id);
  assert.equal(sound.status, 'completed');
  assert.notEqual(sound.agent_id, team.members.find(member => member.name === 'grok').agent_id);
  assert.equal(readdirSync(path.join(process.env.AGENT_HUB_DATA_DIR, 'prompts')).length, 0);
  assert.equal((await runCommand('git', ['log', '--oneline', 'main'], { cwd: repo })).stdout.split('\n').length, 1);
});

test('plans must use separate paths in a wave and may decline to split', () => {
  const workers = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const plan = waves => `Notes\n\`\`\`json\n${JSON.stringify({ waves })}\n\`\`\``;
  const part = (title, ...files) => ({ title, files, instructions: 'x' });
  assert.equal(parsePlan(plan([]), workers), null);
  assert.throws(() => parsePlan('No block', workers), { code: 'UNCLEAR_PLAN' });
  assert.throws(() => parsePlan(plan([[part('one', 'src'), part('two', 'src/ui/*.js')]]), workers), /share/);
  assert.throws(() => parsePlan(plan([[part('one', '../other')]]), workers), /inside the repository/);
  assert.throws(() => parsePlan(plan([[part('one', 'C:\\other')]]), workers), /inside the repository/);
  const parsed = parsePlan(plan([[part('one', './src/a/**'), { ...part('two', 'src\\b'), worker: 'a' }], [part('three', 'src/a')]]), workers);
  assert.deepEqual(parsed.waves[0].map(item => [item.files[0], item.worker.id]), [['src/a', 'a'], ['src/b', 'a']]);
  assert.equal(parsed.contract, 'Notes');
  const byProvider = parsePlan(plan([[{ ...part('one', 'src'), worker: 'workbuddy' }]]), [workers[0], { id: 'w', name: 'WorkBuddy DeepSeek', provider: 'workbuddy' }]);
  assert.equal(byProvider.waves[0][0].worker.id, 'w');
  // Real plans put code blocks in other languages before the waves block.
  const contract = 'Layout\n```\nsrc/\n```\n```json\n{"type":"module"}\n```\n```js\nexport const A = 1;\n```\nMore rules';
  const mixed = parsePlan(`${contract}\n${plan([[part('one', 'src')]]).replace('Notes\n', '')}\nDone`, workers);
  assert.equal(mixed.waves[0][0].title, 'one');
  assert.equal(mixed.contract, `${contract}\nDone`);
});

test('parts that need a terminal only go to workers that have one', async () => {
  const workers = [{ id: 'g', name: 'Grok', provider: 'grok' }, { id: 'c', name: 'Codex', provider: 'codex' }];
  const plan = (...parts) => `\`\`\`json\n${JSON.stringify({ waves: [parts.map((part, index) => ({ title: `p${index}`, files: [`dir${index}`], instructions: 'x', ...part }))] })}\n\`\`\``;
  assert.throws(() => parsePlan(plan({ worker: 'Grok', terminal: true }), workers), error => error.code === 'UNCLEAR_PLAN' && /Choose Codex/.test(error.message));
  assert.throws(() => parsePlan(plan({ terminal: true }), [workers[0]]), /no worker has one/);
  const parts = parsePlan(plan({ terminal: true }, { worker: 'Grok' }, { worker: 'Codex', terminal: true }), workers).waves[0];
  assert.deepEqual(parts.map(part => [part.worker.id, part.terminal]), [['c', true], ['g', false], ['c', true]]);
  const context = await planningContext(await repository('abilities'), workers);
  assert.match(context, /Grok \[grok, no terminal/);
  assert.match(context, /Codex \[codex, can run commands\]/);
});

test('another worker finishes the integration when the first one fails', async () => {
  const script = path.join(root, 'standin.cjs');
  const seen = path.join(root, 'standin.jsonl');
  writeFileSync(script, `const fs = require('node:fs');
    const prompt = fs.readFileSync(0, 'utf8');
    const who = process.argv[process.argv.indexOf('--model') + 1];
    const say = result => console.log(JSON.stringify({ type: 'result', result }));
    if (prompt.includes('Plan this for several workers')) say('Contract\\n\`\`\`json\\n' + JSON.stringify({ waves: [[{ title: 'only', worker: 'spare', files: ['src'], instructions: 'Build it' }]] }) + '\\n\`\`\`');
    else if (prompt.includes('Build your part now')) { fs.mkdirSync('src'); fs.writeFileSync('src/a.js', 'a\\n'); say('Built'); }
    else if (prompt.includes('Several workers built parts')) {
      fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ who, told: prompt.includes('could not finish this stage') }) + '\\n');
      if (who !== 'spare') { console.error('quota exhausted'); process.exit(1); }
      say('Integrated');
    } else say('VERDICT: PASS');`);
  const cli = path.join(root, process.platform === 'win32' ? 'standin.cmd' : 'standin');
  writeFileSync(cli, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(cli, 0o755);
  const start = async (name, rows) => {
    const team = makeTeam(name, [[`lead ${name}`, 'claude', 'Main Orchestrator', cli], ...rows.map(([label, role]) => [`${label} ${name}`, 'claude', role, cli]), [`check ${name}`, 'claude', 'Reviewer', cli]]);
    const project = await engine.createProject({ name, path: await repository(name), team_id: team.id, auto_pipeline: true });
    const task = engine.createTask({ title: name, project_id: project.id, parallel: true, status: 'queued' });
    return settle(task.id, ['awaiting_approval', 'failed', 'changes_requested']);
  };
  const finished = await start('standin-ok', [['empty', 'Worker'], ['spare', 'Developer']]);
  assert.equal(finished.status, 'awaiting_approval', JSON.stringify(finished.events.slice(0, 4)));
  assert.deepEqual(readFileSync(seen, 'utf8').trim().split('\n').map(JSON.parse), [{ who: 'empty', told: false }, { who: 'spare', told: true }]);
  assert.equal(finished.events.filter(event => event.type === 'task_reassigned').length, 1);
  // Every worker gets one turn, then the task stops for the owner.
  const stopped = await start('standin-none', [['empty', 'Worker'], ['drained', 'Developer']]);
  assert.equal(stopped.status, 'failed');
  assert.equal(stopped.runs.filter(run => run.stage === 'integrate').length, 2);
});

test('the planner sees every folder of a large repository', async () => {
  const many = (folder, count) => Array.from({ length: count }, (_, index) => `${folder}/file-${index}.py`);
  const files = ['README.md', ...many('docs', 420), ...many('src/app', 160), ...many('tests', 130)];
  const all = describeFiles(files);
  for (const name of ['./ (1): README.md', 'docs/ (420)', 'src/app/ (160)', 'tests/ (130)', 'file-419.py']) assert.ok(all.includes(name), name);
  assert.doesNotMatch(all, /not listed/);
  const short = describeFiles(files, 3000);
  assert.ok(short.length <= 3000);
  for (const name of ['docs/ (420)', 'src/app/ (160)', 'tests/ (130)', 'more not listed']) assert.ok(short.includes(name), name);
  const deep = describeFiles(Array.from({ length: 5000 }, (_, index) => `packages/p${index}/src/index.js`), 3000);
  assert.ok(deep.length <= 3000);
  assert.ok(deep.includes('packages/ (5000)'));

  const large = path.join(root, 'large');
  mkdirSync(path.join(large, 'src'), { recursive: true });
  for (let index = 0; index < 401; index++) writeFileSync(path.join(large, `a${index}.txt`), '');
  writeFileSync(path.join(large, 'src', '卡牌.py'), '');
  await runCommand('git', ['init', '-q'], { cwd: large });
  await runCommand('git', ['add', '-A'], { cwd: large });
  const context = await planningContext(large, [{ name: 'A', provider: 'codex' }]);
  assert.match(context, /repository \(402\)/);
  assert.ok(context.includes('src/ (1): 卡牌.py'));
});

test('a transient failure is retried once, a permanent failure is not', async () => {
  const count = path.join(root, 'count');
  const flaky = path.join(root, 'flaky.cjs');
  writeFileSync(flaky, `const fs=require('node:fs');fs.readFileSync(0);fs.appendFileSync(${JSON.stringify(count)},'x');
    if(fs.readFileSync(${JSON.stringify(count)},'utf8').length===1){console.error('429 Too Many Requests');process.exit(1)}
    if(process.argv.includes('broken')){console.error('Not logged in');process.exit(1)}
    console.log(JSON.stringify({type:'result',result:'ok'}));`);
  const cli = path.join(root, process.platform === 'win32' ? 'flaky.cmd' : 'flaky');
  writeFileSync(cli, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${flaky}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${flaky}" "$@"\n`);
  chmodSync(cli, 0o755);
  const team = makeTeam('Flaky', [['steady', 'claude', 'Main Orchestrator', cli], ['broken', 'claude', 'Worker', cli]]);
  const project = await engine.createProject({ name: 'Flaky', path: await repository('flaky-repo'), team_id: team.id });
  const run = member => engine.queueTask(engine.createTask({ title: 'Try', project_id: project.id, agent_id: team.members.find(item => item.name === member).agent_id }).id).id;
  assert.equal((await settle(run('steady'), ['awaiting_review', 'failed'])).runs.length, 2);
  const failed = await settle(run('broken'), ['awaiting_review', 'failed']);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.runs.length, 1);
});

test('a part that both workers fail is reported to the owner once', async () => {
  const denied = path.join(root, 'denied.cjs');
  writeFileSync(denied, `const prompt = require('node:fs').readFileSync(0, 'utf8');
    if (!prompt.includes('Plan this for several workers')) { console.error('permission required'); process.exit(1); }
    const waves = [[{ title: 'only', files: ['src'], instructions: 'Build it' }]];
    console.log(JSON.stringify({ type: 'result', result: 'Contract\\n\`\`\`json\\n' + JSON.stringify({ waves }) + '\\n\`\`\`' }));`);
  const cli = path.join(root, process.platform === 'win32' ? 'denied.cmd' : 'denied');
  writeFileSync(cli, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${denied}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${denied}" "$@"\n`);
  chmodSync(cli, 0o755);
  const team = makeTeam('Denied', [['lead2', 'claude', 'Main Orchestrator', cli], ['one', 'claude', 'Worker', cli], ['two', 'claude', 'Developer', cli], ['check', 'claude', 'Reviewer', cli]]);
  const project = await engine.createProject({ name: 'Denied', path: await repository('denied-repo'), team_id: team.id, auto_pipeline: true });
  const task = engine.createTask({ title: 'Blocked', project_id: project.id, parallel: true, status: 'queued' });
  const blocked = () => engine.getTask(task.id).events.filter(event => event.type === 'parts_blocked');
  for (let i = 0; i < 600 && !blocked().length; i++) await delay(50);
  await delay(4000);
  assert.equal(blocked().length, 1);
  assert.match(blocked()[0].detail, /Retry or cancel: Blocked · only/);
  const part = db.prepare('SELECT id FROM tasks WHERE parent_id=?').get(task.id);
  assert.equal(new Set(engine.getTask(part.id).runs.map(run => run.agent_id)).size, 2);
  const failedParts = () => engine.listTasks().find(item => item.id === task.id).failed_parts;
  assert.equal(failedParts(), 1);
  // A part that is about to move to another worker does not need the owner. No await here, so the engine cannot step in.
  db.prepare('UPDATE tasks SET rework_count=0 WHERE id=?').run(part.id);
  const moving = failedParts();
  db.prepare('UPDATE tasks SET rework_count=1 WHERE id=?').run(part.id);
  assert.equal(moving, 0);
  assert.equal(engine.getOverview().parallel, true);
  engine.cancelTask(task.id);
});

test('adapters keep long prompts off the command line and match the Grok CLI', () => {
  const prompt = '审'.repeat(40_000);
  for (const provider of ['claude', 'codex', 'antigravity', 'workbuddy', 'grok']) {
    const spec = commandSpec({ provider, model: 'm', command: '' }, prompt, 'C:\\work', false, true);
    assert.ok(powershellArgs(spec.command, spec.args).join(' ').length < 32_000, provider);
    assert.ok((spec.stdin || spec.promptFile).includes(prompt), provider);
  }
  const grok = commandSpec({ provider: 'grok', command: '' }, 'x', '.', true, false).args;
  assert.ok(!grok.includes('--single'));
  assert.equal(grok[grok.indexOf('--output-format') + 1], 'streaming-messages-json');
  assert.ok(!grok.includes('--allow'));
  const writable = commandSpec({ provider: 'grok', command: '' }, 'x', '.', false, true).args;
  assert.equal(writable[writable.indexOf('--allow') + 1], 'Edit(./**)');
  assert.equal(writable[writable.indexOf('--disallowed-tools') + 1], 'run_terminal_command');
});

test('Codex errors only count when the turn does not complete', () => {
  const lines = (...events) => events.map(event => JSON.stringify(event)).join('\n');
  const reply = { type: 'item.completed', item: { type: 'agent_message', text: 'Done' } };
  assert.equal(finalMessage('codex', lines({ type: 'error', message: 'Reconnecting' }, reply, { type: 'turn.completed', usage: {} })).error, '');
  assert.match(finalMessage('codex', lines(reply, { type: 'turn.failed', error: { message: 'Limit' } })).error, /Limit/);
});

test('verdicts tolerate Markdown but not ambiguity', () => {
  const step = text => nextStep({ stage: 'review', text, hasQA: false, reworks: 0, limit: 1 });
  for (const text of ['VERDICT: PASS', '**VERDICT: PASS**', 'ok\n**VERDICT:** PASS.\n```', 'VERDICT：PASS']) assert.deepEqual(step(text), { approval: true }, text);
  assert.equal(step('`VERDICT: CHANGES_REQUESTED`').next, 'implement');
  for (const text of ['VERDICT: PASS or VERDICT: CHANGES_REQUESTED', 'NOT VERDICT: PASS', 'VERDICT: PASS\nbut fix this']) assert.throws(() => step(text), /no clear verdict/, text);
});

test('review evidence keeps every source file visible next to a huge generated file', () => {
  const diff = file => `diff --git a/${file} b/${file}\n`;
  const text = fitSections(splitDiff(`${diff('package-lock.json')}${'+x\n'.repeat(50_000)}${diff('src/big.js')}${'+y\n'.repeat(50_000)}${diff('src/core.js')}+REAL\n`));
  assert.ok(text.length < 41_000);
  assert.match(text, /REAL/);
  assert.match(text, /package-lock\.json • generated/);
  assert.match(text, /src\/big\.js truncated/);
});

test('leftover processes are matched by start time and stopped', async () => {
  const startedAt = '2026-01-01T00:00:00.000Z';
  const base = Date.parse(startedAt);
  const row = (pid, ppid, offset) => ({ pid, ppid, started: base + offset });
  assert.deepEqual(orphanTree([row(10, 1, 500), row(11, 10, 900), row(12, 11, 60_000), row(13, 1, 0)], 10, startedAt), [10, 11, 12]);
  assert.deepEqual(orphanTree([row(10, 1, 900_000), row(11, 10, 900), row(12, 10, 950_000)], 10, startedAt), [11]);
  const now = new Date().toISOString();
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  const closed = new Promise(resolve => child.once('exit', resolve));
  await delay(300);
  assert.equal(stopOrphans(child.pid, new Date(Date.now() - 600_000).toISOString()), true);
  assert.equal(child.exitCode, null);
  stopOrphans(child.pid, now);
  await Promise.race([closed, delay(5000).then(() => assert.fail('Process survived'))]);
});

test('workflow steps leave the manual handoff limit alone', async () => {
  const project = db.prepare("SELECT * FROM projects WHERE name='Game'").get();
  const task = db.prepare('SELECT * FROM tasks WHERE project_id=? AND parallel=1').get(project.id);
  const insert = db.prepare("INSERT INTO events (id,task_id,type,actor,detail,created_at) VALUES (?,?,'handoff','x','Handed off to y (qa).',?)");
  for (let i = 0; i < 9; i++) insert.run(`event-${i}`, task.id, new Date().toISOString());
  const worker = db.prepare("SELECT id FROM agents WHERE name='codex'").get();
  assert.equal(engine.handoffTask(task.id, { agent_id: worker.id }).agent_id, worker.id);
});

test('a signed-in Claude CLI is enabled unless the owner turned it off', () => {
  const tools = { claude: { available: true, authenticated: true, path: 'claude' } };
  const original = db.prepare("SELECT * FROM agents WHERE provider='claude' AND managed=1").get();
  assert.equal(original.enabled, 0);
  engine.connectDetectedAgents(tools);
  assert.equal(db.prepare('SELECT enabled FROM agents WHERE id=?').get(original.id).enabled, 1);
  engine.updateAgent(original.id, { enabled: false });
  engine.connectDetectedAgents(tools);
  assert.equal(db.prepare('SELECT enabled FROM agents WHERE id=?').get(original.id).enabled, 0);
});
