import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const tempBase = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Temp', 'opencode') : os.tmpdir();
mkdirSync(tempBase, { recursive: true });
const tempRoot = mkdtempSync(path.join(tempBase, 'agent-hub-test-'));
process.env.AGENT_HUB_DATA_DIR = path.join(tempRoot, 'data');

const [{ db }, engine, { runCommand, powershellArgs }] = await Promise.all([
  import('../server/db.mjs'), import('../server/engine.mjs'), import('../server/util.mjs'),
]);
const { commandSpec, finalMessage, activityLabel } = await import('../server/adapters.mjs');

test('CLI activities only expose labels and model discovery deduplicates supported IDs',async()=>{
  const { codeBuddyModels }=await import('../server/models.mjs');
  assert.deepEqual(codeBuddyModels('--model <model>\nCurrently supported: (fast,\n smart-1, fast, some words)\n--version'),['fast','smart-1']);
  assert.equal(activityLabel('{"item":{"type":"command_execution","command":"example"}}'),'command');
  assert.equal(activityLabel('{"part":{"tool":"read"}}'),'reading');
  assert.equal(activityLabel('{"step_update":{"tool_name":"apply_patch"}}'),'editing');
  assert.equal(activityLabel('unstructured output'),'');
});

test('Antigravity must return a real handoff even when the CLI reports success', () => {
  const stream = response => [{event:'init',init:{model:'gemini-4-hydrogen-high'}},
    {event:'result',result:{status:'SUCCESS',response,usage:{total_tokens:55}}}].map(e => JSON.stringify(e)).join('\n');
  const empty = finalMessage('antigravity',stream(''));
  assert.ok(empty.error);
  assert.equal(empty.text,'');
  const valid = finalMessage('antigravity',stream('Read the README.'));
  assert.equal(valid.text,'Read the README.');
  assert.equal(valid.model,'gemini-4-hydrogen-high');
});

after(() => {
  try { db.close(); } catch { /* already closed */ }
  rmSync(tempRoot, { recursive: true, force: true });
});

test('Windows PowerShell preserves CLI arguments, stdin, and whitespace', { skip: process.platform !== 'win32' }, async () => {
  const bin = path.join(tempRoot, 'fake-cli-bin');
  mkdirSync(bin, { recursive: true });
  const cli = path.join(bin, 'fake-cli.cmd');
  writeFileSync(cli, '@echo off\r\necho ARG1=%1\r\necho ARG2=%2\r\nset /p "LINE="\r\necho INPUT=%LINE%\r\n');

  const args = powershellArgs(cli, ['exec', 'task with spaces']);
  const result = await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end('PROMPT_OK\n');
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /ARG1=exec/);
  assert.match(result.stdout, /ARG2="?task with spaces"?/);
  assert.match(result.stdout, /INPUT=PROMPT_OK/);
});

test('OpenCode and CodeBuddy CLI adapters preserve prompts, models, and permission modes', () => {
  const prompt = 'Implement the task in this isolated worktree.\n\nPreserve "quotes", 100% and A & B.\nFinal instruction.';
  const worktree = path.join(tempRoot, 'isolated-worktree');
  // OpenCode v2 removed --dir; the isolated worktree is passed as the process cwd.
  const openCode = commandSpec({ provider: 'opencode', command: 'opencode', model: 'opencode/big-pickle' }, prompt, worktree, false, true);
  assert.deepEqual(openCode.args, ['run', '--format', 'json', '--model', 'opencode/big-pickle']);

  const readOnly = commandSpec({ provider: 'opencode', command: 'opencode', model: '' }, prompt, worktree, true, false);
  assert.deepEqual(readOnly.args, ['run', '--format', 'json', '--agent', 'plan']);

  const codeBuddy = commandSpec({ provider: 'workbuddy', command: 'codebuddy', model: 'fast-model' }, prompt, worktree, false, true);
  assert.deepEqual(codeBuddy.args, ['-p', '--output-format', 'stream-json', '--tools', 'default', '--permission-mode', 'acceptEdits', '--model', 'fast-model']);
  const codeBuddyReview = commandSpec({ provider: 'workbuddy', command: 'codebuddy', model: '' }, prompt, worktree, true, false);
  assert.deepEqual(codeBuddyReview.args, ['-p', '--output-format', 'stream-json', '--tools', 'Read,Glob,Grep', '--permission-mode', 'plan']);
  const grok = commandSpec({ provider: 'grok' }, prompt, worktree, true, false);
  for (const spec of [openCode, readOnly, codeBuddy, codeBuddyReview]) assert.equal(spec.stdin, `${prompt}\n`);
  assert.equal(grok.promptFile, prompt);
});

test('OpenCode and CodeBuddy CLI discovery enables the configured team Agents', () => {
  const openCode = db.prepare("SELECT * FROM agents WHERE provider='opencode'").get();
  const codeBuddy = db.prepare("SELECT * FROM agents WHERE provider='workbuddy'").get();
  const originalOpenCodeMarker = db.prepare("SELECT value FROM app_settings WHERE key='agent_cli_autodetect_opencode'").get();
  try {
    const connected = engine.connectDetectedAgents({
      opencode: { available: true, model_status: 'available', path: 'opencode' },
      codebuddy: { available: true, path: 'codebuddy' },
    });
    assert.ok(connected.includes(openCode.id));
    assert.ok(connected.includes(codeBuddy.id));
    assert.equal(db.prepare('SELECT mode,enabled FROM agents WHERE id=?').get(openCode.id).mode, 'cli');
    assert.equal(db.prepare('SELECT enabled FROM agents WHERE id=?').get(openCode.id).enabled, 1);
    assert.equal(db.prepare('SELECT mode,enabled FROM agents WHERE id=?').get(codeBuddy.id).mode, 'cli');
  } finally {
    db.prepare('UPDATE agents SET name=?,command=?,mode=?,enabled=? WHERE id=?')
      .run(openCode.name, openCode.command, openCode.mode, openCode.enabled, openCode.id);
    db.prepare('UPDATE agents SET name=?,command=?,mode=?,enabled=? WHERE id=?')
      .run(codeBuddy.name, codeBuddy.command, codeBuddy.mode, codeBuddy.enabled, codeBuddy.id);
    if (originalOpenCodeMarker) db.prepare("INSERT OR REPLACE INTO app_settings (key,value) VALUES ('agent_cli_autodetect_opencode',?)").run(originalOpenCodeMarker.value);
  }
});

test('teams scope projects and enforce manual handoff boundaries', async () => {
  const repo = path.join(tempRoot, 'fixture-repo');
  mkdirSync(repo, { recursive: true });
  await runCommand('git', ['init', '--initial-branch=main'], { cwd: repo });
  await runCommand('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: repo });
  await runCommand('git', ['config', 'user.email', 'agent-hub-test@example.invalid'], { cwd: repo });
  writeFileSync(path.join(repo, 'README.md'), '# Fixture\n');
  await runCommand('git', ['add', 'README.md'], { cwd: repo });
  await runCommand('git', ['commit', '-m', 'fixture'], { cwd: repo });

  const agents = db.prepare('SELECT * FROM agents ORDER BY role').all();
  const codex = agents.find((agent) => agent.provider === 'codex');
  const dispatcher = agents.find((agent) => agent.provider === 'opencode');
  const workbuddy = agents.find((agent) => agent.provider === 'workbuddy');
  const claude = agents.find((agent) => agent.provider === 'claude');
  const team = engine.createTeam({
    name: 'Test Collaboration Team',
    description: 'isolated integration fixture',
    orchestrator_agent_id: codex.id,
    dispatcher_agent_id: dispatcher.id,
    members: [
      { agent_id: codex.id, role: 'Main Orchestrator', permissions: ['repo:read', 'repo:write'] },
      { agent_id: dispatcher.id, role: 'Dispatcher', permissions: ['repo:read'] },
      { agent_id: workbuddy.id, role: 'Reviewer', permissions: ['repo:read'] },
    ],
  });
  assert.equal(team.members.length, 3);
  assert.equal(team.orchestrator_agent_id, codex.id);

  const updatedTeam = engine.updateTeam(team.id, {
    name: 'Test Collaboration Team Updated',
    description: 'team edit regression check',
    orchestrator_agent_id: codex.id,
    dispatcher_agent_id: dispatcher.id,
    members: team.members.map((member) => ({
      agent_id: member.agent_id,
      role: member.role,
      permissions: JSON.parse(member.permissions_json),
    })),
  });
  assert.equal(updatedTeam.name, 'Test Collaboration Team Updated');
  assert.equal(updatedTeam.description, 'team edit regression check');
  assert.equal(updatedTeam.members.length, 3);

  const project = await engine.createProject({ name: 'Fixture', path: repo, team_id: team.id });
  assert.equal(project.base_ref, 'main');
  assert.equal(project.team_id, team.id);

  const task = engine.createTask({ project_id: project.id, title: 'Review the fixture', agent_id: codex.id });
  assert.equal(task.status, 'draft');
  assert.equal(task.agent_id, codex.id);
  assert.throws(() => engine.createTask({ project_id: project.id, title: 'Outside team', agent_id: claude.id }), /不属于/);

  engine.addMessage(task.id, { body: 'Please verify the README and report findings.' });
  engine.handoffTask(task.id, { agent_id: workbuddy.id, message: 'Classify the request and prepare a handoff.' });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages WHERE task_id=?').get(task.id).count, 2);
  assert.throws(() => engine.queueTask(task.id), /人工接力/);
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get(task.id).status, 'draft');

  const issueId = '204';
  db.prepare(`INSERT INTO tasks (id,project_id,title,status,source,source_id,issue_number,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('gh-one', project.id, 'Synced issue', 'draft', 'github', issueId, 204, new Date().toISOString(), new Date().toISOString());
  assert.throws(() => db.prepare(`INSERT INTO tasks (id,project_id,title,status,source,source_id,issue_number,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('gh-two', project.id, 'Duplicate issue', 'draft', 'github', issueId, 204, new Date().toISOString(), new Date().toISOString()), /UNIQUE/);
});

test('removing an Agent deletes its configuration, unassigns tasks, and preserves run history', async () => {
  const repo = path.join(tempRoot, 'agent-removal-repo');
  mkdirSync(repo, { recursive: true });
  await runCommand('git', ['init', '--initial-branch=main'], { cwd: repo });
  await runCommand('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: repo });
  await runCommand('git', ['config', 'user.email', 'agent-hub-test@example.invalid'], { cwd: repo });
  writeFileSync(path.join(repo, 'README.md'), '# Removal fixture\n');
  await runCommand('git', ['add', 'README.md'], { cwd: repo });
  await runCommand('git', ['commit', '-m', 'fixture'], { cwd: repo });

  const agent = engine.addAgent({ name: 'Removable Agent', provider: 'opencode', command: 'opencode' });
  const team = engine.createTeam({ name: 'Removal Test Team', orchestrator_agent_id: agent.id, members: [{ agent_id: agent.id, role: 'Main Orchestrator' }] });
  const project = await engine.createProject({ name: 'Removal fixture', path: repo, team_id: team.id });
  const task = engine.createTask({ project_id: project.id, title: 'Keep the audit history', agent_id: agent.id });
  db.prepare(`INSERT INTO runs (id,task_id,agent_id,agent_name,provider,status,output,model,started_at)
    VALUES (?,?,?,?,'opencode','completed','fixture output','fixture-model',?)`)
    .run('removal-run', task.id, agent.id, agent.name, new Date().toISOString());

  db.prepare("UPDATE tasks SET status='running' WHERE id=?").run(task.id);
  assert.throws(() => engine.removeAgent(agent.id), /running tasks/);
  db.prepare("UPDATE tasks SET status='queued' WHERE id=?").run(task.id);

  const result = engine.removeAgent(agent.id);
  assert.equal(result.removed, true);
  assert.equal(result.unassignedTasks, 1);
  assert.equal(db.prepare('SELECT id FROM agents WHERE id=?').get(agent.id), undefined);
  assert.equal(db.prepare('SELECT agent_id FROM tasks WHERE id=?').get(task.id).agent_id, null);
  assert.equal(engine.getTask(task.id).status, 'draft');
  assert.equal(db.prepare('SELECT agent_id FROM runs WHERE id=?').get('removal-run').agent_id, null);
  assert.equal(engine.getTask(task.id).runs[0].agent_name, 'Removable Agent');
  assert.equal(engine.getTask(task.id).runs[0].provider, 'opencode');
  assert.equal(db.prepare('SELECT orchestrator_agent_id FROM teams WHERE id=?').get(team.id).orchestrator_agent_id, null);
  assert.equal(engine.listTeams().find((item) => item.id === team.id).members.length, 0);
  assert.ok(!engine.connectDetectedAgents({ codebuddy: { available: true, path: 'codebuddy' } }).includes(agent.id));
});

test('new Agents join the selected team with role-aware repository permissions', () => {
  const team = db.prepare('SELECT id FROM teams ORDER BY created_at LIMIT 1').get();
  const agent = engine.addAgent({ name: 'Team Reviewer', provider: 'custom', command: 'manual-agent', mode: 'manual', role: 'Reviewer', team_id: team.id });
  const membership = db.prepare('SELECT role,permissions_json FROM team_members WHERE team_id=? AND agent_id=?').get(team.id, agent.id);
  assert.equal(membership.role, 'Reviewer');
  assert.deepEqual(JSON.parse(membership.permissions_json), ['repo:read']);
});

test('CLI copies can lead and review independently while a dual leader counts once',()=>{
  const original=db.prepare("SELECT * FROM agents WHERE provider='codex' ORDER BY created_at LIMIT 1").get();
  const team=engine.createTeam({name:'Copies',orchestrator_agent_id:'copy:lead',dispatcher_agent_id:'copy:lead',members:[
    {agent_id:original.id,role:'Dispatcher',permissions:['repo:write']},
    {agent_id:'copy:lead',copy_of:original.id,name:'Codex lead',role:'Worker',model_override:'planner'},
    {agent_id:'copy:review',copy_of:original.id,name:'Codex reviewer',role:'Reviewer',model_override:'critic'},
  ]});
  assert.equal(team.member_count,3);
  assert.equal(team.orchestrator_agent_id,team.dispatcher_agent_id);
  assert.deepEqual(team.members.map(m=>m.role),['Main Orchestrator','Worker','Reviewer']);
  const copy=db.prepare('SELECT * FROM agents WHERE id=?').get(team.orchestrator_agent_id);
  assert.equal(copy.managed,0);
  assert.equal(copy.model,'planner');
  assert.equal(copy.command,original.command);
  assert.equal(team.members[2].model,'critic');
  assert.throws(()=>engine.updateTeam(team.id,{...team,members:[...team.members,{agent_id:'copy:bad',copy_of:original.id,name:'Codex lead'}]}),/already exists/);
  assert.equal(engine.listTeams().find(t=>t.id===team.id).member_count,3);
});

test('Gemini Web stays manual, cannot write, and keeps a forwarded reply without a CLI run', async () => {
  const web = engine.addAgent({ name: 'Web review', provider: 'gemini-web', mode: 'cli', role: 'Worker' });
  assert.equal(web.mode, 'manual');
  const updated = engine.updateAgent(web.id, { mode: 'cli', provider: 'gemini', command: 'gemini' });
  assert.equal(updated.mode, 'manual');
  assert.equal(updated.command, '');
  const team = engine.createTeam({ name: 'Manual team', orchestrator_agent_id: web.id,
    members: [{ agent_id: web.id, role: 'Reviewer', permissions: ['repo:read', 'repo:write'] }] });
  assert.deepEqual(JSON.parse(team.members[0].permissions_json), ['repo:read']);
  const repo = path.join(tempRoot, 'manual-web');
  mkdirSync(repo);
  await runCommand('git', ['init', '--initial-branch=main'], { cwd: repo });
  const project = await engine.createProject({ name: 'Manual', path: repo, team_id: team.id });
  assert.throws(() => engine.updateProject(project.id, { auto_pipeline: true }), /three enabled CLI agents/);
  const task = engine.createTask({ title: 'Forward a question', project_id: project.id, agent_id: web.id, status: 'queued' });
  assert.equal(task.status, 'draft');
  assert.throws(() => engine.queueTask(task.id), /人工接力/);
  engine.addMessage(task.id, { sender: 'Gemini Web (manual)', body: 'A manually forwarded answer.' });
  const detail = engine.getTask(task.id);
  assert.equal(detail.messages[0].body, 'A manually forwarded answer.');
  assert.equal(detail.runs.length, 0);
});

test('team workflow passes context and a real diff, blocks empty edits, and sends QA changes back to the worker', async () => {
  const repo = path.join(tempRoot, 'team-workflow');
  mkdirSync(repo);
  await runCommand('git', ['init', '--initial-branch=main'], { cwd: repo });
  writeFileSync(path.join(repo, 'README.md'), 'Before\n');
  await runCommand('git', ['add', 'README.md'], { cwd: repo });
  await runCommand('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'initial'], { cwd: repo });
  const script = path.join(tempRoot, 'test-provider.cjs');
  writeFileSync(script, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const prompt = fs.readFileSync(args.includes('--prompt-file') ? args[args.indexOf('--prompt-file') + 1] : 0, 'utf8');
    const model = args[args.indexOf('--model') + 1];
    if (!prompt.includes('Check the last line.')) throw Error('Lost multiline issue');
    if (prompt.includes('Please revise.') && !prompt.includes('1. Please revise.')) throw Error('No updated acceptance criteria');
    if (model === 'planner') {
      if (!args.includes('plan')) throw Error('Writable planner');
      console.log(JSON.stringify({type:'text',part:{text:'PLAN_FROM_LEAD'}}));
    } else if (model === 'worker') {
      if (!args.includes('acceptEdits') || !prompt.includes('PLAN_FROM_LEAD')) throw Error('Missing plan');
      if (!prompt.includes('Task: No changes')) fs.writeFileSync('README.md','After\\n');
      console.log(JSON.stringify({type:'result',result:'WORKER_DONE'}));
    } else {
      if (!args.includes('plan') || !prompt.includes('+After') || !prompt.includes('WORKER_DONE')) throw Error('No evidence');
      if (model === 'reviewer' && !prompt.includes('QA_PASSED')) throw Error('Missing QA');
      const reject = model === 'qa' && (prompt.includes('Task: Reject') || (prompt.includes('Task: Revise once') && !prompt.includes('CHANGES_REQUESTED\\n')));
      console.log(JSON.stringify({type:'result',result:reject ? 'VERDICT: CHANGES_REQUESTED' : 'QA_PASSED\\nVERDICT: PASS'}));
    }
  `);
  const command = path.join(tempRoot, process.platform === 'win32' ? 'provider.cmd' : 'provider');
  writeFileSync(command, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(command, 0o755);
  const members = [['planner','opencode','Main Orchestrator'], ['worker','workbuddy','Worker'], ['qa','grok','QA'], ['reviewer','grok','Reviewer']]
    .map(([name, provider, role]) => ({ agent_id: engine.addAgent({ name, provider, role, command }).id, role, model_override: name,
      permissions: role === 'Worker' ? ['repo:read','repo:write'] : ['repo:read'] }));
  const team = engine.createTeam({ name: 'Automatic workflow', orchestrator_agent_id: members[0].agent_id, members });
  const project = await engine.createProject({ name: 'Workflow', path: repo, team_id: team.id, auto_pipeline: true });
  async function run(title) {
    const task = engine.createTask({ title, description: 'Line one.\n\nCheck the last line.', project_id: project.id, agent_id: members[1].agent_id });
    engine.queueTask(task.id, true);
    for (let i = 0; i < 400; i++) {
      const row = db.prepare('SELECT status FROM tasks WHERE id=?').get(task.id);
      if (!['running','queued'].includes(row.status)) return engine.getTask(task.id);
      await delay(50);
    }
    assert.fail('Workflow did not finish');
  }
  const passed = await run('Complete');
  assert.equal(passed.status, 'awaiting_approval', passed.runs[0]?.output.slice(-350));
  assert.deepEqual(passed.runs.map(r => r.model).reverse(), ['planner','worker','qa','reviewer']);
  assert.equal(passed.messages[1].recipient, 'qa');
  const approvals = engine.listApprovals().filter(a => a.task_id === passed.id);
  assert.deepEqual(approvals.map(a => a.kind), ['review']);
  await engine.decideApproval(approvals[0].id, 'reject', 'Please revise.');
  assert.equal(engine.getTask(passed.id).agent_id, members[1].agent_id);
  assert.equal(engine.getTask(passed.id).status,'queued');
  assert.equal(engine.getTask(passed.id).messages.at(-1).body,'Please revise.');
  const {runAgent}=await import('../server/adapters.mjs');
  const retry=await runAgent({taskId:passed.id,agentId:members[1].agent_id});
  assert.equal(retry.status,'queued',retry.output);
  assert.equal(engine.getTask(passed.id).stage,'qa');
  const empty = await run('No changes');
  assert.equal(empty.status, 'failed');
  assert.match(empty.runs[0].output, /no file changes/);
  const rejected = await run('Reject');
  assert.equal(rejected.status, 'changes_requested');
  assert.equal(rejected.agent_id, members[1].agent_id);
  assert.equal(rejected.runs.length, 3);
  assert.ok(!engine.listApprovals().some(a => [empty.id,rejected.id].includes(a.task_id)));
  assert.throws(() => engine.updateProject(project.id, { rework_limit: 3 }), /automatic revisions/);
  engine.updateProject(project.id, { rework_limit: 1 });
  const revised = await run('Revise once');
  assert.equal(revised.status, 'awaiting_approval', revised.runs[0]?.output.slice(-350));
  assert.deepEqual(revised.runs.map(r => r.stage).reverse(), ['plan', 'implement', 'qa', 'implement', 'qa', 'review']);
  assert.equal(revised.rework_count, 1);
  const held = await run('Reject repeatedly');
  assert.equal(held.status, 'changes_requested');
  assert.equal(held.rework_count, 1);
  assert.equal(held.runs.length, 5);
  assert.equal(held.events.filter(event => event.type === 'auto_rework').length, 1);
  const planned = engine.createTask({ project_id: project.id, pipeline: true, title: 'New workflow draft' });
  assert.equal(planned.agent_id, members[0].agent_id);
  assert.equal(planned.stage, 'plan');
  assert.equal(planned.status, 'draft');
});

test('orchestrator, worker, and reviewer complete a persisted worktree handoff', async () => {
  const repo = path.join(tempRoot, 'collaboration-repo');
  mkdirSync(repo, { recursive: true });
  await runCommand('git', ['init', '--initial-branch=main'], { cwd: repo });
  await runCommand('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: repo });
  await runCommand('git', ['config', 'user.email', 'agent-hub-test@example.invalid'], { cwd: repo });
  writeFileSync(path.join(repo, 'README.md'), '# Collaboration Fixture\n');
  await runCommand('git', ['add', 'README.md'], { cwd: repo });
  await runCommand('git', ['commit', '-m', 'fixture'], { cwd: repo });

  const cliDir = path.join(tempRoot, 'fake-agents');
  mkdirSync(cliDir, { recursive: true });
  const makeFakeCli = (name, output) => {
    const file = path.join(cliDir, process.platform === 'win32' ? `${name}.cmd` : name);
    const contents = process.platform === 'win32' ? `@echo off\r\necho ${output}\r\nexit /b 0\r\n` : `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${output}'\n`;
    writeFileSync(file, contents);
    if (process.platform !== 'win32') chmodSync(file, 0o755);
    return file;
  };
  const orchestrator = engine.addAgent({ name: 'Test Orchestrator', provider: 'codex', role: 'Main Orchestrator', command: makeFakeCli('orchestrator', 'ORCHESTRATOR_PLAN_READY') });
  const worker = engine.addAgent({ name: 'Test Worker', provider: 'codex', role: 'Worker', command: makeFakeCli('worker', 'WORKER_RESULT_READY') });
  const reviewer = engine.addAgent({ name: 'Test Reviewer', provider: 'codex', role: 'Reviewer', command: makeFakeCli('reviewer', 'REVIEW_AUDIT_READY') });
  const team = engine.createTeam({
    name: 'Pipeline Test Team',
    orchestrator_agent_id: orchestrator.id,
    members: [
      { agent_id: orchestrator.id, role: 'Main Orchestrator', permissions: ['repo:read'] },
      { agent_id: worker.id, role: 'Worker', permissions: ['repo:read', 'repo:write'] },
      { agent_id: reviewer.id, role: 'Reviewer', permissions: ['repo:read'] },
    ],
  });
  const project = await engine.createProject({ name: 'Pipeline Fixture', path: repo, team_id: team.id });
  const task = engine.createTask({ project_id: project.id, title: 'Implement and independently review a fixture change', description: 'Run through orchestrator, worker, and reviewer stages.', agent_id: orchestrator.id });

  const waitForStatus = async (expected) => {
    for (let attempt = 0; attempt < 160; attempt += 1) {
      const current = db.prepare('SELECT status FROM tasks WHERE id=?').get(task.id)?.status;
      if (current === expected) return;
      if (current === 'failed') assert.fail(`Pipeline run failed before reaching ${expected}`);
      await delay(50);
    }
    assert.fail(`Timed out waiting for task status ${expected}`);
  };

  engine.queueTask(task.id);
  await waitForStatus('awaiting_review');
  assert.match(db.prepare('SELECT output FROM runs WHERE task_id=? ORDER BY started_at DESC LIMIT 1').get(task.id).output, /ORCHESTRATOR_PLAN_READY/);

  engine.handoffTask(task.id, { agent_id: worker.id, message: 'Implement the approved work and preserve the orchestrator context.' });
  engine.queueTask(task.id);
  await waitForStatus('awaiting_review');
  assert.match(db.prepare('SELECT output FROM runs WHERE task_id=? ORDER BY started_at DESC LIMIT 1').get(task.id).output, /WORKER_RESULT_READY/);
  assert.ok(db.prepare('SELECT id FROM messages WHERE task_id=? AND recipient=?').get(task.id, 'Test Worker'));

  engine.startReview(task.id, reviewer.id);
  await waitForStatus('awaiting_approval');
  assert.match(db.prepare('SELECT output FROM runs WHERE task_id=? ORDER BY started_at DESC LIMIT 1').get(task.id).output, /REVIEW_AUDIT_READY/);
  const approval = db.prepare("SELECT * FROM approvals WHERE task_id=? AND kind='review' AND status='pending'").get(task.id);
  assert.ok(approval);
  await engine.decideApproval(approval.id, 'approve');

  assert.equal(db.prepare('SELECT status FROM tasks WHERE id=?').get(task.id).status, 'completed');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM runs WHERE task_id=? AND status='completed'").get(task.id).count, 3);
  assert.ok(db.prepare('SELECT worktree FROM tasks WHERE id=?').get(task.id).worktree);
  assert.throws(() => engine.addAgent({ name: 'Unsafe custom CLI', provider: 'custom', role: 'Worker', command: 'custom-agent' }), /人工接力模式/);
});

test('GitHub Issue and comment imports are idempotent and ignore Agent Hub echoes', async () => {
  const repo = path.join(tempRoot, 'github-fixture-repo');
  mkdirSync(repo, { recursive: true });
  await runCommand('git', ['init', '--initial-branch=main'], { cwd: repo });
  await runCommand('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: repo });
  await runCommand('git', ['config', 'user.email', 'agent-hub-test@example.invalid'], { cwd: repo });
  writeFileSync(path.join(repo, 'README.md'), '# GitHub fixture\n');
  await runCommand('git', ['add', 'README.md'], { cwd: repo });
  await runCommand('git', ['commit', '-m', 'fixture'], { cwd: repo });

  const githubProject = await engine.createProject({ name: 'GitHub Fixture', path: repo, github_repo: 'demo/fixture' });
  const binDir = path.join(tempRoot, 'fake-github-bin');
  mkdirSync(binDir, { recursive: true });
  const issues = JSON.stringify([{ number: 41, author:{login:'Demo'},title: 'Review imported work', body: 'Check this task.', url: 'https://github.com/demo/fixture/issues/41', updatedAt: '2026-12-13T00:00:00Z' }]);
  const comments = JSON.stringify({ comments: [
    { databaseId: 7001, author: { login: 'human' }, body: 'Please include a short audit note.', createdAt: '2026-12-13T00:01:00Z' },
    { databaseId: 7002, author: { login: 'agent-hub[bot]' }, body: 'Echoed comment <!-- agent-hub:task:approval -->', createdAt: '2026-12-13T00:02:00Z' },
  ] });
  if (process.platform === 'win32') {
    const q = (text) => text.replace(/%/g, '%%');
    writeFileSync(path.join(binDir, 'gh.cmd'), [
      '@echo off',
      'if "%1 %2"=="api user" (',
      '  echo demo',
      '  exit /b 0',
      ')',
      'if "%1 %2"=="issue list" (',
      `  echo ${q(issues)}`,
      '  exit /b 0',
      ')',
      'if "%1 %2 %3"=="issue view 41" (',
      `  echo ${q(comments)}`,
      '  exit /b 0',
      ')',
      'exit /b 7',
      '',
    ].join('\r\n'));
  } else {
    const file = path.join(binDir, 'gh');
    writeFileSync(file, `#!/bin/sh\nif [ "$1 $2" = "api user" ]; then echo demo; exit 0; fi\nif [ "$1 $2" = "issue list" ]; then printf '%s\\n' '${issues}'; exit 0; fi\nif [ "$1 $2 $3" = "issue view 41" ]; then printf '%s\\n' '${comments}'; exit 0; fi\nexit 7\n`);
    chmodSync(file, 0o755);
  }

  const oldPath = process.env.PATH;
  process.env.PATH = `${binDir}${path.delimiter}${oldPath || ''}`;
  try {
    const { syncProject } = await import('../server/github.mjs');
    const importOne = syncProject(githubProject.id);
    const importTwo = syncProject(githubProject.id);
    assert.equal(importOne, importTwo);
    const first = await importOne;
    const task = db.prepare("SELECT * FROM tasks WHERE project_id=? AND source='github' AND source_id='41'").get(githubProject.id);
    assert.equal(first.created, 1);
    assert.equal(first.commentsAdded, 1);
    assert.equal(task.status, 'draft');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages WHERE task_id=?').get(task.id).count, 1);
    const second = await syncProject(githubProject.id);
    assert.equal(second.created, 0);
    assert.equal(second.commentsAdded, 0);
    const publish = engine.requestGitHubComment(task.id);
    assert.equal(engine.requestGitHubComment(task.id).id, publish.id);
    engine.cancelTask(task.id);
    await assert.rejects(engine.decideApproval(publish.id, 'approve'), /已处理/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM tasks WHERE project_id=? AND source=? AND source_id=?').get(githubProject.id, 'github', '41').count, 1);
    const members=['Main Orchestrator','Worker','Reviewer'].map(role=>({agent_id:engine.addAgent({name:`Sync ${role}`,role,provider:'codex',command:'unused'}).id,role,permissions:role==='Worker'?['repo:write']:[]}));
    const team=engine.createTeam({name:'Sync team',orchestrator_agent_id:members[0].agent_id,members});
    for (const id of ['primary','secondary']) db.prepare(`INSERT INTO projects (id,name,path,github_repo,auto_sync,auto_dispatch,auto_pipeline,auto_delivery,team_id,created_at,updated_at)
      VALUES (?,?,?,'demo/fixture',1,1,1,?,?,?,?)`).run(id,id,id,Number(id==='primary'),team.id,'','');
    await Promise.all([syncProject('secondary'),syncProject('primary')]);
    const copies=db.prepare("SELECT project_id,status,stage FROM tasks WHERE project_id IN ('primary','secondary') ORDER BY project_id").all();
    assert.deepEqual(copies.map(t=>[t.status,t.stage]),[['queued','plan'],['draft','plan']]);
  } finally {
    process.env.PATH = oldPath;
  }
});
