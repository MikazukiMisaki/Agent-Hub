import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-upgrade-'));
const repo = path.join(root, 'repo');
const data = path.join(root, 'data');
let server;
after(async () => {
  if (server && server.exitCode === null) { server.kill(); await new Promise(resolve => server.once('exit', resolve)); }
  rmSync(root, { recursive: true, force: true });
});

const port = 20_000 + process.pid % 20_000;
function call(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path: url, headers, agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk)).on('end', () => {
        const raw = Buffer.concat(chunks);
        let json; try { json = JSON.parse(raw); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    }).on('error', reject);
    req.end(body);
  });
}
const post = (url, value) => call('POST', url, JSON.stringify(value), { 'content-type': 'application/json' });

let output = '';
async function launch() {
  output = '';
  server = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], { env: { ...process.env, AGENT_HUB_DATA_DIR: data, AGENT_HUB_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', chunk => { output += chunk; }); server.stderr.on('data', chunk => { output += chunk; });
  for (let i = 0; i < 100; i += 1) {
    const ready = await call('GET', '/api/tasks').catch(() => null);
    if (ready) return ready;
    await delay(100);
  }
  assert.fail(output);
}

async function until(id, status) {
  let row;
  for (let i = 0; i < 300; i += 1) {
    row = (await call('GET', `/api/tasks/${id}`)).json;
    if (row.status === status) return row;
    await delay(50);
  }
  assert.fail(`Task stayed ${row.status}: ${JSON.stringify(row.events.slice(0, 4))}`);
}

// The columns that version 0.1 did not have yet.
const added = { agents: ['intake'], projects: ['check_command', 'check_timeout', 'auto_accept'],
  tasks: ['check_pending', 'check_tree', 'intake_head', 'intake_undo', 'intake_report', 'owner_check', 'owner_steps', 'owner_record', 'owner_check_from', 'stop_reason', 'commit_subject'],
  approvals: ['decided_by', 'evidence', 'reason', 'tree', 'note'], runs: ['verdict', 'tree'] };

test('a database from the previous version opens with its data, and the hand-in works over HTTP', async () => {
  mkdirSync(repo);
  const { makeZip, db, engine } = await import('./helpers/hub.mjs');
  const { runCommand } = await import('../server/util.mjs');
  const git = args => runCommand('git', args, { cwd: repo });
  await git(['init', '--initial-branch=main']);
  writeFileSync(path.join(repo, 'app.txt'), 'start\n');
  await git(['add', '.']);
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-m', 'initial']);

  // Fill a database, then take the new columns away again.
  const member = engine.addAgent({ name: 'Manual', provider: 'custom', role: 'Worker', mode: 'manual', command: 'none' });
  const team = engine.createTeam({ name: 'Old', orchestrator_agent_id: member.id, members: [{ agent_id: member.id, role: 'Worker', permissions: ['repo:read', 'repo:write'] }] });
  const project = await engine.createProject({ name: 'Old project', path: repo, team_id: team.id });
  const task = engine.createTask({ title: 'Old task', description: 'x', project_id: project.id, agent_id: member.id });
  mkdirSync(data);
  db.exec(`VACUUM INTO '${path.join(data, 'agent-hub.sqlite').replaceAll("'", "''")}'`);
  const old = new DatabaseSync(path.join(data, 'agent-hub.sqlite'));
  for (const [table, columns] of Object.entries(added)) for (const column of columns) old.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  old.close();

  const ready = await launch();
  assert.ok(ready.json.some(item => item.id === task.id));
  const saved = (await call('GET', '/api/projects')).json.find(item => item.id === project.id);
  assert.equal(saved.check_command, '');
  assert.equal(saved.check_timeout, 10);
  assert.equal(saved.auto_accept, 0, 'An existing project keeps deciding by hand');

  const checkUrl = `/api/tasks/${task.id}/owner-check`;
  assert.equal((await post(checkUrl, { needed: true, steps: 'Open the shop', record: 'Version' })).json.owner_steps, 'Open the shop');
  assert.equal((await post(checkUrl, { needed: false })).json.owner_check, 0);

  // The old manual member keeps its old behaviour until the owner opens the intake.
  assert.equal((await post(`/api/tasks/${task.id}/run`, {})).status >= 400, true);
  assert.equal((await call('PATCH', `/api/agents/${member.id}`, JSON.stringify({ intake: true }), { 'content-type': 'application/json' })).status, 200);
  const queued = await post(`/api/tasks/${task.id}/run`, {});
  assert.ok(queued.status < 300, queued.raw.toString());
  await until(task.id, 'waiting_member');

  const zip = await call('GET', `/api/tasks/${task.id}/package`);
  assert.equal(zip.raw.readUInt32LE(0), 0x04034b50);
  assert.match(zip.headers['content-disposition'], /attachment/);
  assert.match((await call('GET', `/api/tasks/${task.id}/brief`)).json.brief, /# Old task/);
  const body = makeZip([{ name: 'repo/app.txt', data: 'new\n' }]);
  const type = { 'content-type': 'application/zip' };
  assert.equal((await call('POST', `/api/tasks/${task.id}/import`, body, { ...type, origin: 'https://example.invalid' })).status, 403);
  assert.equal((await call('POST', `/api/tasks/${task.id}/import`, Buffer.from('x'), type)).status, 400);
  assert.equal((await call('POST', `/api/tasks/${task.id}/import`, Buffer.alloc(51 * 1024 * 1024), type).catch(() => ({ status: 413 }))).status, 413);
  assert.deepEqual((await call('POST', `/api/tasks/${task.id}/import`, body, type)).json.files, ['app.txt']);
  assert.ok((await post(`/api/tasks/${task.id}/submit`, { report: 'done' })).status < 300);
  assert.equal((await call('GET', `/api/tasks/${task.id}`)).json.status, 'awaiting_review');
  assert.equal((await post(`/api/tasks/${task.id}/submit`, { report: 'again' })).status, 409);
});

test('a check that a crash interrupted starts again after the restart, without a second hand-in', async () => {
  const { makeZip, checkScript, root: helperRoot } = await import('./helpers/hub.mjs');
  const flag = path.join(helperRoot, 'go'), pidFile = path.join(helperRoot, 'pid');
  const slow = checkScript('crash', `const fs = require('node:fs');
if (fs.existsSync(${JSON.stringify(flag)})) process.exit(0);
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const project = (await call('GET', '/api/projects')).json.find(item => item.name === 'Old project');
  const member = (await call('GET', '/api/agents')).json.find(item => item.name === 'Manual');
  assert.equal((await call('PATCH', `/api/projects/${project.id}`, JSON.stringify({ check_command: slow }), { 'content-type': 'application/json' })).status, 200);
  const created = await post('/api/tasks', { title: 'Crash', description: 'x', project_id: project.id, agent_id: member.id, status: 'queued' });
  assert.equal(created.status, 201, created.raw.toString());
  const { id } = created.json;
  await until(id, 'waiting_member');
  await call('POST', `/api/tasks/${id}/import`, makeZip([{ name: 'repo/app.txt', data: 'crash\n' }]), { 'content-type': 'application/zip' });
  await post(`/api/tasks/${id}/submit`, { report: 'done' });
  for (let i = 0; i < 200 && !existsSync(pidFile); i += 1) await delay(50);
  server.kill('SIGKILL');
  await new Promise(resolve => server.once('exit', resolve));
  writeFileSync(flag, '');
  await launch();
  const row = await until(id, 'awaiting_review');
  assert.equal(row.runs.filter(run => run.stage === 'check').length, 2);
  assert.equal(row.runs.filter(run => run.stage !== 'check').length, 1);
  let alive = true;
  try { process.kill(Number(readFileSync(pidFile, 'utf8')), 0); } catch { alive = false; }
  if (alive && process.platform === 'linux') alive = !/\) Z /.test(readFileSync(`/proc/${readFileSync(pidFile, 'utf8')}/stat`, 'utf8'));
  assert.equal(alive, false, 'The interrupted check is still running');
});
