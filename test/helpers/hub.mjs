// A throwaway Hub with fake CLIs. Import this first: it sets the data folder before the server modules load.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32, deflateRawSync } from 'node:zlib';

export const root = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-flow-'));
process.env.AGENT_HUB_DATA_DIR = path.join(root, 'data');
export const { db } = await import('../../server/db.mjs');
export const engine = await import('../../server/engine.mjs');
const { runCommand } = await import('../../server/util.mjs');
engine.initializeEngine(() => {});
process.once('exit', () => { try { db.close(); rmSync(root, { recursive: true, force: true }); } catch { /* Windows may hold a handle */ } });

// The fake agent plans, edits app.txt and reviews. The task text says what to write.
const script = path.join(root, 'agent.cjs');
writeFileSync(script, `
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
const say = result => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result }));
if (prompt.includes('Plan this for several workers')) {
  const part = (title, worker, files) => ({ title, worker, files, instructions: 'Build ' + title });
  say('CONTRACT\\n\`\`\`json\\n' + JSON.stringify({ waves: [[part('left', 'member', ['left']), part('right', 'worker', ['right'])]] }) + '\\n\`\`\`');
} else if (prompt.includes('Plan only.')) say('PLAN');
else if (prompt.includes('You are an independent')) {
  if (prompt.includes('CHECK EXPECTED') && !prompt.includes('Automatic check passed')) throw Error('The reviewer did not see the check');
  const reviewer = prompt.includes('independent Reviewer');
  if (prompt.includes('EDITS IN REVIEW')) fs.writeFileSync('app.txt', 'edited by the reviewer\\n');
  const reject = prompt.includes('ALWAYS REJECT') || prompt.includes('REVIEWER REJECTS') && reviewer || prompt.includes('REJECT ONCE') && !prompt.includes('Broken line');
  if (reject) say('Broken line\\nVERDICT: CHANGES_REQUESTED');
  else say('Fine\\n' + (prompt.includes('ASK OWNER') ? '**OWNER CHECK:** Start the client and open the shop | RECORD: the client version\\n' : 'OWNER CHECK: none\\n')
    + (prompt.includes('WITH SUBJECT') ? 'COMMIT: Greet the player on start\\n' : '') + 'VERDICT: PASS');
} else if (prompt.includes('REPORT ONLY')) say('A report');
else if (prompt.includes('Build your part')) { fs.mkdirSync('right', { recursive: true }); fs.writeFileSync('right/index.txt', 'right\\n'); say('Part done'); }
else {
  fs.writeFileSync('app.txt', (prompt.includes('Automatic check failed') || prompt.includes('Broken line')) && !prompt.includes('NEVER FIX') || prompt.includes('GOOD FIRST') ? 'good\\n' : 'bad\\n');
  if (prompt.includes('WORKER COMMITS')) require('node:child_process').execSync('git add -A && git commit -m own');
  say('Worker report');
}`);
export const command = path.join(root, process.platform === 'win32' ? 'agent.cmd' : 'agent');
writeFileSync(command, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
chmodSync(command, 0o755);

// The path is quoted for both cmd.exe and sh.
export function checkScript(name, body) {
  const file = path.join(root, `${name}.cjs`);
  writeFileSync(file, body);
  return `"${process.execPath}" "${file}"`;
}

let count = 0;
export async function setup(options = {}, manual = false, extra = []) {
  const name = `p${count += 1}`;
  const repo = path.join(root, name);
  mkdirSync(repo);
  const run = args => runCommand('git', args, { cwd: repo });
  await run(['init', '--initial-branch=main']);
  await run(['config', 'user.name', 'Test']);
  await run(['config', 'user.email', 'test@example.invalid']);
  writeFileSync(path.join(repo, 'app.txt'), 'start\n');
  writeFileSync(path.join(repo, 'old.txt'), 'old\n');
  writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  await run(['add', '.']);
  await run(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial']);
  const add = (label, role, extra = {}) => engine.addAgent({ name: label, provider: 'claude', role, command, ...extra });
  const lead = add(`lead ${name}`, 'Main Orchestrator');
  const worker = add('worker', 'Worker');
  const reviewer = add('reviewer', 'Reviewer');
  const member = manual ? engine.addAgent({ name: 'member', provider: 'custom', role: 'Worker', mode: 'manual', intake: true }) : null;
  const others = extra.map(item => add(item.name, item.role, item));
  const rows = [lead, worker, reviewer, ...(member ? [member] : []), ...others];
  const team = engine.createTeam({ name, orchestrator_agent_id: lead.id, members: rows.map(agent => ({ agent_id: agent.id, role: agent.role,
    permissions: agent.role === 'Worker' || extra.some(item => item.name === agent.name && item.write) ? ['repo:read', 'repo:write'] : ['repo:read'] })) });
  const project = await engine.createProject({ name, path: repo, team_id: team.id, auto_pipeline: true, ...options });
  return { repo, team, project, lead, worker, reviewer, member, others };
}

export async function settle(id, statuses, tries = 600) {
  for (let i = 0; i < tries; i += 1) {
    const task = engine.getTask(id);
    if (statuses.includes(task.status)) return task;
    await delay(50);
  }
  throw new Error(`Task stayed ${engine.getTask(id).status}: ${engine.getTask(id).events.map(event => event.detail).join(' | ')}`);
}

// Small ZIP writer. Every field can be overridden to build broken files.
export function makeZip(files) {
  const local = [], directory = [];
  let at = 0;
  for (const { name, data = '', mode = 0, flags = 0x800, size, sum, store } of files) {
    const raw = Buffer.from(data), packed = store ? raw : deflateRawSync(raw), label = Buffer.isBuffer(name) ? name : Buffer.from(name);
    const head = Buffer.alloc(30), row = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(flags, 6); head.writeUInt16LE(store ? 0 : 8, 8);
    head.writeUInt32LE(sum ?? crc32(raw), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(size ?? raw.length, 22); head.writeUInt16LE(label.length, 26);
    row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(mode ? 0x314 : 20, 4); head.copy(row, 6, 4, 30); row.writeUInt32LE((mode << 16) >>> 0, 38); row.writeUInt32LE(at, 42);
    local.push(head, label, packed); directory.push(row, label);
    at += 30 + label.length + packed.length;
  }
  const table = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(table.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, table, end]);
}
