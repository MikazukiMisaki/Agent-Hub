import { mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export const dataDir = process.env.AGENT_HUB_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), 'AgentHub', 'data');
mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(dataDir, 'agent-hub.sqlite'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    github_repo TEXT,
    base_ref TEXT NOT NULL DEFAULT 'main',
    auto_sync INTEGER NOT NULL DEFAULT 0,
    auto_dispatch INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    role TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    fallback_model TEXT NOT NULL DEFAULT '',
    command TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'cli',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    orchestrator_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    dispatcher_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS team_members (
    team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'Worker',
    permissions_json TEXT NOT NULL DEFAULT '["repo:read","repo:write"]',
    created_at TEXT NOT NULL,
    PRIMARY KEY(team_id,agent_id)
  );
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'queued',
    priority TEXT NOT NULL DEFAULT 'normal',
    source TEXT NOT NULL DEFAULT 'local',
    source_id TEXT NOT NULL DEFAULT '',
    source_updated_at TEXT,
    issue_number INTEGER,
    issue_url TEXT,
    agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    worktree TEXT,
    branch TEXT,
    progress INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 2,
    loop_key TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(project_id, source, source_id)
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    agent_name TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    pid INTEGER,
    exit_code INTEGER,
    output TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    usage_json TEXT NOT NULL DEFAULT '{}',
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    external_id TEXT UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tasks_status_updated ON tasks(status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_task ON messages(task_id, created_at);
`);

try { db.exec('ALTER TABLE tasks ADD COLUMN source_updated_at TEXT;'); } catch { /* already migrated */ }
try { db.exec("ALTER TABLE runs ADD COLUMN usage_json TEXT NOT NULL DEFAULT '{}';"); } catch { /* already migrated */ }
try { db.exec('ALTER TABLE projects ADD COLUMN team_id TEXT REFERENCES teams(id);'); } catch { /* already migrated */ }
for (const [table, column, definition] of [
  ['projects', 'auto_pipeline', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'auto_delivery', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'rework_limit', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'rework_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'stage', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'pr_url', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'base_sha', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'delivery_state', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'delivery_head', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'delivery_tree', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'delivery_error', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'delivery_attempts', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'retry_at', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'issue_closed', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'parallel', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'parent_id', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'wave', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'part_files', "TEXT NOT NULL DEFAULT '[]'"],
  ['tasks', 'needs_terminal', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'parts_head', "TEXT NOT NULL DEFAULT ''"],
  ['team_members', 'model_override', "TEXT NOT NULL DEFAULT ''"],
  ['agents', 'managed', 'INTEGER NOT NULL DEFAULT 0'],
  ['agents', 'intake', 'INTEGER NOT NULL DEFAULT 0'],
  ['projects', 'check_command', "TEXT NOT NULL DEFAULT ''"],
  ['projects', 'check_timeout', 'INTEGER NOT NULL DEFAULT 10'],
  ['tasks', 'check_pending', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'check_tree', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'intake_head', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'intake_undo', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'intake_report', "TEXT NOT NULL DEFAULT ''"],
  ['projects', 'auto_accept', 'INTEGER NOT NULL DEFAULT 0'],
  // A check that only the owner can do, such as one in the real client.
  ['tasks', 'owner_check', 'INTEGER NOT NULL DEFAULT 0'],
  ['tasks', 'owner_steps', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'owner_record', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'owner_check_from', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'stop_reason', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'commit_subject', "TEXT NOT NULL DEFAULT ''"],
  ['approvals', 'decided_by', "TEXT NOT NULL DEFAULT ''"],
  ['approvals', 'evidence', "TEXT NOT NULL DEFAULT ''"],
  ['approvals', 'reason', "TEXT NOT NULL DEFAULT ''"],
  ['approvals', 'tree', "TEXT NOT NULL DEFAULT ''"],
  ['approvals', 'note', "TEXT NOT NULL DEFAULT ''"],
]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((field) => field.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const runColumns = db.prepare('PRAGMA table_info(runs)').all();
if (!runColumns.some((column) => column.name === 'agent_name')) db.exec("ALTER TABLE runs ADD COLUMN agent_name TEXT NOT NULL DEFAULT '';");
if (!runColumns.some((column) => column.name === 'provider')) db.exec("ALTER TABLE runs ADD COLUMN provider TEXT NOT NULL DEFAULT '';");
const runAgentForeignKey = db.prepare('PRAGMA foreign_key_list(runs)').all().find((key) => key.table === 'agents' && key.from === 'agent_id');
const runAgentColumn = runColumns.find((column) => column.name === 'agent_id');
if (runAgentForeignKey?.on_delete !== 'SET NULL' || runAgentColumn?.notnull) {
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE;');
  try {
    db.exec(`CREATE TABLE runs_replacement (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
      agent_name TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      pid INTEGER,
      exit_code INTEGER,
      output TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      usage_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
    INSERT INTO runs_replacement (id,task_id,agent_id,agent_name,provider,status,pid,exit_code,output,model,usage_json,started_at,finished_at)
      SELECT r.id,r.task_id,r.agent_id,COALESCE(a.name,''),COALESCE(a.provider,''),r.status,r.pid,r.exit_code,r.output,r.model,r.usage_json,r.started_at,r.finished_at
      FROM runs r LEFT JOIN agents a ON a.id=r.agent_id;
    DROP TABLE runs;
    ALTER TABLE runs_replacement RENAME TO runs;
    COMMIT;`);
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys=ON;');
  }
}

if (!db.prepare('PRAGMA table_info(runs)').all().some((column) => column.name === 'stage')) {
  db.exec("ALTER TABLE runs ADD COLUMN stage TEXT NOT NULL DEFAULT ''");
}
for (const column of ['verdict', 'tree']) {
  if (!db.prepare('PRAGMA table_info(runs)').all().some((item) => item.name === column)) {
    db.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  }
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_task_started ON runs(task_id, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_events_task_created ON events(task_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_approvals_task_status ON approvals(task_id, status);
  CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id, wave);`);

// Older runs lacked a stage. Read the matching dispatch and handoff events without rewriting history.
const started = db.prepare(`SELECT type FROM events WHERE task_id=? AND actor=? AND created_at BETWEEN ? AND ?
  AND type IN ('review_started','run_started') ORDER BY created_at LIMIT 1`);
const incoming = db.prepare(`SELECT detail FROM events WHERE task_id=? AND type='handoff' AND created_at<=? ORDER BY created_at DESC LIMIT 1`);
const outgoing = db.prepare(`SELECT detail FROM events WHERE task_id=? AND actor=? AND type='handoff' AND created_at>=?
  AND julianday(created_at)-julianday(?) < 1.0/86400 ORDER BY created_at LIMIT 1`);

export function runStage(run) {
  if (run.stage || !run.finished_at) return run.stage || '';
  const { task_id, agent_name, started_at, finished_at } = run;
  const start = started.get(task_id, agent_name, started_at, finished_at);
  if (!start) return '';
  const before = incoming.get(task_id, started_at)?.detail;
  if (start.type === 'review_started') return before === `Handed off to ${agent_name} (qa).` ? 'qa' : 'review';
  if (before === `Handed off to ${agent_name} (implement).`) return 'implement';
  const after = outgoing.get(task_id, agent_name, finished_at, finished_at)?.detail;
  if (after?.endsWith(' (implement).')) return 'plan';
  return / \((qa|review)\)\.$/.test(after || '') ? 'implement' : '';
}

const timestamp = () => new Date().toISOString();
// Only original profiles can be updated by runtime discovery.
if (!db.prepare("SELECT 1 FROM app_settings WHERE key='managed_agents_v1'").get()) {
  db.exec(`UPDATE agents SET managed=1 WHERE rowid IN (SELECT min(rowid) FROM agents GROUP BY provider)
    AND name IN ('Antigravity · Orchestrator','Codex · Builder','OpenCode · Dispatcher','WorkBuddy · Assistant',
    'WorkBuddy · CodeBuddy Worker','Grok Build · Worker','Gemini CLI · Worker','Cursor Agent · Worker','Qoder IDE · Manual','ZCode IDE · Manual');
    INSERT INTO app_settings (key,value) VALUES ('managed_agents_v1','applied')`);
}
const hasAgents = db.prepare('SELECT COUNT(*) AS count FROM agents').get().count;
if (!hasAgents) {
  const addAgent = db.prepare(`INSERT INTO agents
    (id,name,provider,role,model,fallback_model,command,mode,enabled,created_at,updated_at,managed)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`);
  const now = timestamp();
  const defaults = [
    ['Antigravity · Orchestrator', 'antigravity', 'Main Orchestrator', 'gemini-4-neon-xhigh', '', 'agy', 'cli'],
    ['Codex · Builder', 'codex', 'Worker', '', '', 'codex', 'cli'],
    ['OpenCode · Dispatcher', 'opencode', 'Dispatcher', '', '', 'opencode', 'cli'],
    ['Claude Code · Reviewer', 'claude', 'Reviewer', '', '', 'claude', 'cli'],
    ['WorkBuddy · Assistant', 'workbuddy', 'Worker', '', '', 'codebuddy', 'manual'],
  ];
  for (const agent of defaults) addAgent.run(randomUUID(), ...agent, 1, now, now);
}

const teamCount = db.prepare('SELECT COUNT(*) AS count FROM teams').get().count;
if (!teamCount) {
  const now = timestamp();
  const id = randomUUID();
  const agents = db.prepare('SELECT * FROM agents ORDER BY created_at').all();
  const orchestrator = agents.find((agent) => agent.role === 'Main Orchestrator');
  const dispatcher = agents.find((agent) => agent.role === 'Dispatcher');
  db.prepare('INSERT INTO teams (id,name,description,orchestrator_agent_id,dispatcher_agent_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, 'Core Team', '本机默认协作团队；成员 Provider 与角色可独立调整。', orchestrator?.id || null, dispatcher?.id || null, now, now);
  const member = db.prepare('INSERT INTO team_members (team_id,agent_id,role,permissions_json,created_at) VALUES (?,?,?,?,?)');
  for (const agent of agents) {
    const permissions = ['repo:read', ...(agent.role === 'Reviewer' || agent.role === 'QA' ? [] : ['repo:write'])];
    member.run(id, agent.id, agent.role, JSON.stringify(permissions), now);
  }
}
const fallbackTeam = db.prepare('SELECT id FROM teams ORDER BY created_at LIMIT 1').get();
// Correct contradictory leadership labels saved by older editors.
db.exec(`UPDATE team_members AS m SET role=CASE
  WHEN m.agent_id=t.orchestrator_agent_id THEN 'Main Orchestrator'
  WHEN m.agent_id=t.dispatcher_agent_id THEN 'Dispatcher'
  WHEN m.role IN ('Main Orchestrator','Dispatcher') THEN 'Worker' ELSE m.role END
  FROM teams AS t WHERE t.id=m.team_id`);
if (fallbackTeam) db.prepare('UPDATE projects SET team_id=? WHERE team_id IS NULL').run(fallbackTeam.id);

if (!db.prepare("SELECT 1 FROM app_settings WHERE key='gemini_web_v1'").get()) {
  const id = randomUUID();
  const now = timestamp();
  if (!db.prepare("SELECT 1 FROM agents WHERE provider='gemini-web'").get()) {
    db.prepare(`INSERT INTO agents (id,name,provider,role,command,mode,created_at,updated_at)
      VALUES (?,'Gemini Web','gemini-web','Reviewer','','manual',?,?)`).run(id, now, now);
    db.prepare(`INSERT INTO team_members (team_id,agent_id,role,permissions_json,created_at)
      VALUES (?,?,'Reviewer','["repo:read"]',?)`).run(fallbackTeam.id, id, now);
  }
  db.prepare("INSERT INTO app_settings (key,value) VALUES ('gemini_web_v1','applied')").run();
}

if (!db.prepare("SELECT key FROM app_settings WHERE key='agent_defaults_v2'").get()) {
  db.prepare("UPDATE agents SET mode='manual' WHERE provider='antigravity'").run();
  db.prepare("UPDATE agents SET enabled=0 WHERE provider IN ('opencode','claude')").run();
  db.prepare("INSERT INTO app_settings (key,value) VALUES ('agent_defaults_v2','applied')").run();
}

if (!db.prepare("SELECT key FROM app_settings WHERE key='agent_cli_adapters_v1'").get()) {
  db.prepare("UPDATE agents SET mode='cli' WHERE provider='opencode' AND mode='manual' AND command='opencode'").run();
  db.prepare("INSERT INTO app_settings (key,value) VALUES ('agent_cli_adapters_v1','applied')").run();
}
if (!db.prepare("SELECT key FROM app_settings WHERE key='agent_cli_autodetect_v2'").get()) {
  const defaultOpenCode = db.prepare("SELECT id FROM agents WHERE provider='opencode' AND command='opencode' AND enabled=0 ORDER BY created_at LIMIT 1").get();
  if (defaultOpenCode) db.prepare("INSERT OR REPLACE INTO app_settings (key,value) VALUES ('agent_cli_autodetect_opencode',?)").run(defaultOpenCode.id);
  db.prepare("INSERT INTO app_settings (key,value) VALUES ('agent_cli_autodetect_v2','applied')").run();
}

export const newId = () => randomUUID();
export const nowIso = timestamp;
export const json = (value) => JSON.stringify(value);
export const parseJson = (value, fallback = null) => {
  try { return JSON.parse(value); } catch { return fallback; }
};

export function recordEvent(taskId, type, actor, detail) {
  db.prepare('INSERT INTO events (id,task_id,type,actor,detail,created_at) VALUES (?,?,?,?,?,?)')
    .run(newId(), taskId || null, type, actor, String(detail), nowIso());
}

export function publicTask(task) {
  if (!task) return null;
  const run = db.prepare('SELECT id,status,exit_code,output,model,started_at,finished_at FROM runs WHERE task_id=? ORDER BY started_at DESC LIMIT 1').get(task.id);
  return { ...task, latest_run: run || null };
}
