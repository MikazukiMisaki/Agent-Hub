import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { db, dataDir, nowIso, recordEvent } from './db.mjs';
import { initializeEngine, createProject, updateProject, createTask, queueTask, pauseTask, resumeTask, cancelTask,
  reassignTask, handoffTask, startReview, addMessage, listTasks, getTask, listApprovals, decideApproval,
  requestGitHubComment, getOverview, addAgent, updateAgent, listTeams, createTeam, updateTeam, prepareTaskWorktree,
  connectDetectedAgents, removeAgent } from './engine.mjs';
import { runCommand, readBody, readJson, sendJson } from './util.mjs';
import { importWork, submitWork, taskBrief, taskPackage, undoImport } from './intake.mjs';
import { maxUpload } from './unzip.mjs';
import { githubStatus, syncProject, listPullRequests, createPullRequest } from './github.mjs';
import { gitStatus, gitAction, gitDiff } from './git.mjs';
import { adapterTimeoutMs, stopRun } from './adapters.mjs';
import { askHub, askSettings, saveAskSettings, stopQuestions } from './ask.mjs';
import { codexModels, codeBuddyModels } from './models.mjs';
import { githubDefaults, newGitHubProject } from './new-project.mjs';
import { setOwnerCheck } from './acceptance.mjs';
import { retryDelivery, finishAccepted, finishReport, reviseBlockedDelivery } from './delivery.mjs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(root, '../public');
const port = Number(process.env.AGENT_HUB_PORT || 4317);
const host = '127.0.0.1';
const clients = new Set();
const supportedProviders = ['antigravity', 'codex', 'opencode', 'claude', 'gemini', 'gemini-web', 'grok', 'cursor', 'qoder', 'zcode', 'workbuddy', 'custom'];
const freeModelLabels = [
  'DeepSeek V4.1 Flash Free', 'Hy4 Flash Free', 'MiMo-V2.6-Flash Free',
  'Nemotron 3.5 Lightning Free', 'Nemotron 3.5 Super VL Free',
];

function broadcast(event, payload = {}) {
  const line = `event: ${event}\ndata: ${JSON.stringify({ ...payload, at: nowIso() })}\n\n`;
  for (const client of clients) {
    try { client.write(line); } catch { clients.delete(client); }
  }
}

function publicPath(value) {
  const base = path.resolve(publicDir);
  const candidate = path.resolve(base, `.${value}`);
  return candidate === base || candidate.startsWith(`${base}${path.sep}`) ? candidate : null;
}

async function serveStatic(res, pathname) {
  const requested = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  const file = publicPath(requested);
  if (!file) return sendJson(res, 403, { error: 'Forbidden' });
  try {
    if (!(await stat(file)).isFile()) throw new Error('Not a file');
    const content = await readFile(file);
    const type = file.endsWith('.html') ? 'text/html; charset=utf-8'
      : file.endsWith('.css') ? 'text/css; charset=utf-8'
        : file.endsWith('.js') ? 'text/javascript; charset=utf-8'
          : file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.png') ? 'image/png' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

function localOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return ['127.0.0.1', 'localhost'].includes(parsed.hostname) && Number(parsed.port || 80) === port;
  } catch { return false; }
}

let healthCache = null;
let healthCacheUntil = 0;
let healthScanPromise = null;

async function where(name) {
  try { return (await runCommand('where.exe', [name], { timeout: 5000 })).stdout.split(/\r?\n/).filter(Boolean); }
  catch { return []; }
}

async function scanSystem() {
  if (healthCache && Date.now() < healthCacheUntil) return healthCache;
  if (healthScanPromise) return healthScanPromise;
  healthScanPromise = (async () => {
    const names = ['codex', 'opencode', 'claude', 'agy', 'codebuddy', 'gemini', 'grok', 'gh', 'cursor', 'cursor-agent', 'agent'];
    const tools = {};
    await Promise.all(names.map(async (name) => {
      let locations = await where(name);
      if (!locations.length && name === 'agy') {
        const candidates = [
          path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
          path.join(process.env.USERPROFILE || '', '.gemini', 'bin', 'agy.exe'),
        ];
        const localBin = candidates.find((candidate) => existsSync(candidate));
        if (localBin) locations = [localBin];
        else {
          try {
            const resolved = await runCommand('agy', ['--version'], { timeout: 15_000, loadProfile: true });
            const command = await runCommand('powershell.exe', ['-NoLogo', '-NonInteractive', '-Command', "Get-Command agy -ErrorAction SilentlyContinue | Select-Object -First 1 CommandType,Source | ConvertTo-Json -Compress"], { timeout: 7000 });
            const metadata = JSON.parse(command.stdout || '{}');
            tools.agy = { available: Boolean(resolved.stdout || resolved.stderr), path: metadata.Source || 'agy', shell_profile: ['Function', 'Alias'].includes(metadata.CommandType) };
            tools.agy.version = (resolved.stdout || resolved.stderr).split(/\r?\n/)[0].slice(0, 100);
            return;
          } catch { /* no installed CLI is visible to this user's PowerShell profile */ }
        }
      }
      if (!locations.length && name === 'grok') {
        const bundled = path.join(process.env.USERPROFILE || '', '.grok', 'bin', 'grok.exe');
        if (existsSync(bundled)) locations = [bundled];
      }
      const location = locations.find((candidate) => /\.(?:exe|cmd|bat|ps1)$/i.test(candidate)) || locations[0] || '';
      tools[name] = { available: Boolean(location), path: location };
      if (location) {
        try {
          const result = await runCommand(location, ['--version'], { timeout: 15_000 });
          tools[name].version = (result.stdout || result.stderr).split(/\r?\n/)[0].slice(0, 100);
        } catch (error) {
          tools[name].version = '已安装';
          tools[name].version_error = (error.stderr || error.message || '').slice(0, 120);
          if (name === 'agy' && /not a valid application|not a valid Win32|specified executable/i.test(tools[name].version_error)) {
            tools[name].available = false;
            tools[name].version_error = '发现暂存文件，但它无法在此 Windows 环境启动。';
          }
        }
      }
    }));

    const ideLocations = await where('antigravity-ide');
    const cursorLocations = await where('cursor');
    tools.cursor.editor_path = cursorLocations.find((location) => location.toLowerCase().endsWith('.cmd')) || tools.cursor.path;
    const cursorCli = tools['cursor-agent'].available ? tools['cursor-agent'] : tools.agent;
    tools.cursor_cli = { ...cursorCli, command: tools['cursor-agent'].available ? 'cursor-agent' : 'agent' };
    const idePath = ideLocations.find((location) => location.toLowerCase().endsWith('.cmd')) || ideLocations[0]
      || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity IDE', '_', 'bin', 'antigravity-ide.cmd');
    const desktopCandidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe'),
      path.join(process.env.ProgramFiles || '', 'Antigravity IDE', 'Antigravity IDE.exe'),
    ];
    const desktopPath = desktopCandidates.find((candidate) => existsSync(candidate)) || '';
    const workbuddyData = path.join(process.env.USERPROFILE || '', '.workbuddy-ai');
    const ccSwitchData = path.join(process.env.APPDATA || '', 'com.ccswitch.desktop');
    tools.antigravity_desktop = { available: Boolean(desktopPath || ideLocations.length), path: desktopPath || idePath };
    tools.antigravity_ide = { available: existsSync(idePath) || ideLocations.length > 0, path: idePath };
    const zcodePath = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'ZCode', 'ZCode.exe');
    const qoderLauncher = path.join(process.env.LOCALAPPDATA || '', 'Qoder', 'Qoder Launcher', 'Qoder Launcher.exe');
    const qoderInstallIni = path.join(process.env.LOCALAPPDATA || '', 'Qoder', 'Qoder Launcher', 'install.ini');
    let qoderPath = qoderLauncher;
    try {
      const install = Object.fromEntries(readFileSync(qoderInstallIni, 'utf8').split(/\r?\n/).map((line) => line.match(/^([^=]+)=(.*)$/)).filter(Boolean).map(([, key, value]) => [key.trim(), value.trim()]));
      const executable = install.installDir && install.appExecutable ? path.join(install.installDir, install.appExecutable) : '';
      if (executable && existsSync(executable)) qoderPath = executable;
    } catch { /* Qoder launcher remains available as a fallback */ }
    const grokBotPath = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Grok Bot', 'Grok Bot.exe');
    tools.zcode_desktop = { available: existsSync(zcodePath), path: zcodePath };
    tools.qoder_desktop = { available: existsSync(qoderPath), path: qoderPath };
    tools.grok_bot = { available: existsSync(grokBotPath), path: grokBotPath };
    tools.workbuddy_desktop = { available: existsSync(workbuddyData), path: existsSync(workbuddyData) ? 'WorkBuddy 数据目录已发现' : '' };
    tools.cc_switch = { available: existsSync(ccSwitchData), path: existsSync(ccSwitchData) ? 'CC Switch 桌面配置目录已发现' : '', integration: '继续使用 CC Switch 管理 Provider；Agent Hub 不读取其凭据或修改设置。' };
    tools.copilot = { available: existsSync(path.join(process.env.LOCALAPPDATA || '', 'GitHub CLI', 'copilot', 'copilot.exe')), vscode_shim: Boolean((await where('copilot')).length), integration: '未发现独立 GitHub Copilot CLI；VS Code 的 copilot 命令只是编辑器入口。' };

    const statuses = await Promise.allSettled([
      tools.codex.available ? runCommand(tools.codex.path, ['login', 'status'], { timeout: 12_000 }) : Promise.reject(new Error('not installed')),
      tools.gemini.available ? runCommand(tools.gemini.path, ['--list-models'], { timeout: 25_000 }) : Promise.reject(new Error('not installed')),
      tools.claude.available ? runCommand(tools.claude.path, ['auth', 'status'], { timeout: 12_000 }) : Promise.reject(new Error('not installed')),
      tools.opencode.available ? runCommand(tools.opencode.path, ['models'], { timeout: 20_000 }) : Promise.reject(new Error('not installed')),
      tools.cursor_cli.available ? runCommand(tools.cursor_cli.path, ['status'], { timeout: 12_000 }) : Promise.reject(new Error('not installed')),
      tools.agy.available ? runCommand(tools.agy.path, ['models'], { timeout: 18_000, loadProfile: tools.agy.shell_profile }) : Promise.reject(new Error('not installed')),
      tools.codex.available ? codexModels(tools.codex.path) : [],
      tools.codebuddy.available ? runCommand(tools.codebuddy.path,['--help'],{timeout:12_000}) : null,
      tools.grok.available ? runCommand(tools.grok.path,['models'],{timeout:12_000}) : null,
    ]);

    const [codexAuth, geminiModels, claudeAuth, opencodeModels, cursorAuth, agyModels, codexCatalog, buddyHelp, grokCatalog] = statuses;
    tools.codex.models = codexCatalog.value || [];
    tools.codebuddy.models = codeBuddyModels(buddyHelp.value?.stdout || '');
    tools.grok.models = [...new Set((grokCatalog.value?.stdout || '').match(/\bgrok-[\w.-]+/g) || [])];
    if (agyModels.status === 'fulfilled') {
      tools.agy.models = agyModels.value.stdout.split(/\r?\n/).map(line => line.split(/\s+/)[0]).filter(id => /^(gemini|claude)-/.test(id));
    }
    tools.codex.authenticated = codexAuth.status === 'fulfilled' && /logged in/i.test(`${codexAuth.value.stdout} ${codexAuth.value.stderr}`);
    tools.codex.auth = !tools.codex.available ? '未安装' : tools.codex.authenticated ? 'CLI 已登录' : 'CLI 未登录';

    let geminiSettings = {};
    try { geminiSettings = JSON.parse(readFileSync(path.join(process.env.USERPROFILE || '', '.gemini', 'settings.json'), 'utf8')); }
    catch { /* Gemini can use environment configured auth instead of a settings file */ }
    const geminiAuthType = geminiSettings.security?.auth?.selectedType || '';
    const geminiOAuthCredentials = existsSync(path.join(process.env.USERPROFILE || '', '.gemini', 'oauth_creds.json'));
    const geminiAuthConfigured = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
      || process.env.GOOGLE_GENAI_USE_VERTEXAI || process.env.GOOGLE_GENAI_USE_GCA
      || geminiOAuthCredentials && geminiAuthType === 'oauth-personal'
      || geminiAuthType && !['oauth-personal', 'gemini-api-key', 'vertex-ai'].includes(geminiAuthType));
    if (geminiModels.status === 'fulfilled') {
      tools.gemini.models = geminiModels.value.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^gemini-/i.test(line)).slice(0, 40);
      tools.gemini.authenticated = geminiAuthConfigured;
      tools.gemini.auth = tools.gemini.authenticated ? `CLI 已登录 · ${tools.gemini.models.length} 个模型` : 'CLI 未登录';
      tools.gemini.model_status = tools.gemini.authenticated ? 'available' : 'unavailable';
    } else {
      tools.gemini.auth = !tools.gemini.available ? '未安装' : 'CLI 未登录';
      tools.gemini.model_status = 'unavailable';
    }

    tools.claude.authenticated = false;
    if (claudeAuth.status === 'fulfilled') {
      try { tools.claude.authenticated = JSON.parse(claudeAuth.value.stdout).loggedIn === true; } catch { /* unknown auth state */ }
    }
    tools.claude.auth = !tools.claude.available ? '未安装' : tools.claude.authenticated ? 'CLI 已登录' : 'CLI 未登录';

    tools.cursor_cli.authenticated = cursorAuth.status === 'fulfilled' && /signed in|authenticated|account:/i.test(`${cursorAuth.value.stdout} ${cursorAuth.value.stderr}`);
    tools.cursor_cli.auth = !tools.cursor_cli.available ? 'CLI 未安装' : tools.cursor_cli.authenticated ? 'CLI 已登录' : 'CLI 未登录';
    if (tools.cursor.available && !tools.cursor_cli.authenticated) tools.cursor_cli.integration = 'Cursor 桌面端可打开任务 Worktree；安装并登录 Cursor Agent CLI 后可自动派遣。';

    if (opencodeModels.status === 'fulfilled') {
      tools.opencode.models = opencodeModels.value.stdout.split(/\r?\n/).map(line => line.trim()).filter(line => /^[\w.-]+\//.test(line));
      tools.opencode.model_status = 'available';
    } else if (tools.opencode.available) {
      tools.opencode.model_status = 'database_error';
      const error = opencodeModels.reason;
      const raw = [...new Set([error.stderr, error.stdout, error.message])].filter(Boolean).join(' ');
      tools.opencode.model_error = raw.includes('Database is not empty and has no session table')
        ? 'OpenCode 本地数据库缺少 session 表。模型发现暂不可用。'
        : raw.replace(/<Objs[\s\S]*$/i, '').replace(/\u001b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim().slice(0, 180);
    }

    healthCache = tools;
    healthCacheUntil = Date.now() + 20_000;
    return tools;
  })();
  try { return await healthScanPromise; }
  finally { healthScanPromise = null; }
}

function projectsWithCounts() {
  return db.prepare(`SELECT p.*, COUNT(DISTINCT t.id) AS task_count,
    SUM(CASE WHEN t.status='running' THEN 1 ELSE 0 END) AS running_count,
    SUM(CASE WHEN t.status IN ('queued','draft','waiting_member') THEN 1 ELSE 0 END) AS pending_count,tm.name AS team_name
    FROM projects p LEFT JOIN tasks t ON t.project_id=p.id LEFT JOIN teams tm ON tm.id=p.team_id GROUP BY p.id ORDER BY p.updated_at DESC`).all();
}

function eventsList(limit = 100) {
  return db.prepare(`SELECT e.*,t.title AS task_title,p.name AS project_name
    FROM events e LEFT JOIN tasks t ON t.id=e.task_id LEFT JOIN projects p ON p.id=t.project_id
    ORDER BY e.created_at DESC LIMIT ?`).all(Math.min(200, Math.max(1, Number(limit) || 100)));
}

function usageSummary() {
  const runs = db.prepare("SELECT usage_json FROM runs WHERE started_at >= date('now','start of day')").all();
  const totals = { input_tokens: 0, output_tokens: 0, total_tokens: 0, runs: runs.length, reported_runs: 0 };
  for (const row of runs) {
    try {
      const value = JSON.parse(row.usage_json || '{}');
      const input = Number(value.input_tokens ?? value.inputTokens ?? 0);
      const output = Number(value.output_tokens ?? value.outputTokens ?? 0);
      const total = Number(value.total_tokens ?? value.totalTokens ?? input + output);
      if (input || output || total) totals.reported_runs += 1;
      totals.input_tokens += input;
      totals.output_tokens += output;
      totals.total_tokens += total;
    } catch { /* ignored */ }
  }
  return totals;
}

async function launchAntigravity(taskId) {
  const task = db.prepare('SELECT worktree FROM tasks WHERE id=?').get(taskId);
  const executable = (await scanSystem()).antigravity_ide.path;
  if (!task?.worktree) throw new Error('任务还没有 Worktree，请先派遣 Agent。');
  if (!existsSync(executable)) throw new Error('未找到 Antigravity IDE CLI。');
  const spec = Buffer.from(JSON.stringify({ executable, folder: task.worktree }), 'utf8').toString('base64');
  const script = `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${spec}'))|ConvertFrom-Json; Start-Process -FilePath $s.executable -ArgumentList @($s.folder)`;
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  recordEvent(taskId, 'manual_handoff', 'Human Owner', '已在 Antigravity IDE 打开任务 Worktree；请在 IDE 中继续执行。');
  broadcast('task.updated', { taskId });
  return { opened: true, worktree: task.worktree, mode: 'manual' };
}

async function launchCursor(taskId) {
  const task = db.prepare('SELECT worktree FROM tasks WHERE id=?').get(taskId);
  const editor = (await scanSystem()).cursor?.editor_path;
  if (!task?.worktree) throw new Error('任务还没有 Worktree，请先准备隔离工作区。');
  if (!editor || !existsSync(editor)) throw new Error('未找到 Cursor 命令行入口。');
  const spec = Buffer.from(JSON.stringify({ executable: editor, folder: task.worktree }), 'utf8').toString('base64');
  const script = `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${spec}'))|ConvertFrom-Json; Start-Process -FilePath $s.executable -ArgumentList @($s.folder)`;
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  recordEvent(taskId, 'manual_handoff', 'Human Owner', '已在 Cursor 打开隔离 Worktree；请在编辑器 Agent 面板中继续执行。');
  broadcast('task.updated', { taskId });
  return { opened: true, worktree: task.worktree, mode: 'manual' };
}

async function launchEditor(taskId, provider) {
  const task = db.prepare('SELECT worktree FROM tasks WHERE id=?').get(taskId);
  const tools = await scanSystem();
  const editor = provider === 'qoder' ? tools.qoder_desktop : provider === 'zcode' ? tools.zcode_desktop : null;
  if (!task?.worktree) throw new Error('任务还没有 Worktree，请先准备隔离工作区。');
  if (!editor?.available || !existsSync(editor.path)) throw new Error(`未找到 ${provider} 桌面端。`);
  const spec = Buffer.from(JSON.stringify({ executable: editor.path, folder: task.worktree }), 'utf8').toString('base64');
  const script = `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${spec}'))|ConvertFrom-Json; Start-Process -FilePath $s.executable -ArgumentList @($s.folder)`;
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  recordEvent(taskId, 'manual_handoff', 'Human Owner', `已在 ${provider} 打开隔离 Worktree；请在桌面端 Agent 面板继续执行。`);
  broadcast('task.updated', { taskId });
  return { opened: true, worktree: task.worktree, mode: 'manual' };
}

function openTaskFolder(taskId) {
  const task = db.prepare('SELECT worktree FROM tasks WHERE id=?').get(taskId);
  if (!task?.worktree) throw new Error('任务还没有 Worktree，请先准备隔离工作区。');
  if (process.platform !== 'win32') throw new Error('当前人工接力目录入口仅适用于 Windows。');
  const child = spawn('explorer.exe', [task.worktree], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  recordEvent(taskId, 'manual_handoff', 'Human Owner', '已在文件管理器中打开隔离 Worktree。');
  broadcast('task.updated', { taskId });
  return { opened: true, worktree: task.worktree, mode: 'manual' };
}

async function api(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;
  const segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  // Finished work arrives as a file, so read it before the JSON body.
  if (method === 'POST' && segments[1] === 'tasks' && segments[3] === 'import' && req.headers['content-type'] === 'application/zip') {
    return sendJson(res, 200, await importWork(segments[2], await readBody(req, maxUpload), broadcast));
  }
  const patch = segments[1] === 'tasks' && segments[3] === 'import';
  const body = ['POST', 'PATCH', 'PUT'].includes(method) ? await readJson(req, patch ? 10_000_000 : undefined) : {};

  if (method === 'GET' && pathname === '/api/health') {
    const tools = await scanSystem();
    return sendJson(res, 200, { ok: true, name: 'Agent Hub', version, node: process.version, dataDir, runTimeout: adapterTimeoutMs, tools, usage: usageSummary() });
  }
  if (method === 'GET' && pathname === '/api/overview') return sendJson(res, 200, { ...getOverview(), usage: usageSummary() });
  if (['tasks','projects'].includes(segments[1]) && segments[2] && segments[3] === 'git') {
    const [, scope, id, , action] = segments;
    if (method === 'GET' && !action) return sendJson(res, 200, await gitStatus(scope,id));
    if (method === 'GET' && action === 'diff') return sendJson(res, 200, await gitDiff(scope,id,url.searchParams.get('file'),url.searchParams.get('view')));
    if (method === 'POST') {
      try { return sendJson(res, 200, await gitAction(scope,id,action,body)); }
      finally { broadcast('activity.updated'); }
    }
  }
  if (method === 'GET' && pathname === '/api/projects') return sendJson(res, 200, projectsWithCounts());
  if (method === 'POST' && pathname === '/api/projects') return sendJson(res, 201, await createProject(body));
  if (segments[1] === 'projects' && segments[2]) {
    const id = segments[2];
    if (method === 'PATCH' && segments.length === 3) return sendJson(res, 200, updateProject(id, body));
    if (method === 'POST' && segments[3] === 'sync') return sendJson(res, 200, await syncProject(id, broadcast));
    if (method === 'GET' && segments[3] === 'pulls') return sendJson(res, 200, await listPullRequests(id));
  }

  if (method === 'GET' && pathname === '/api/teams') return sendJson(res, 200, listTeams());
  if (method === 'POST' && pathname === '/api/teams') return sendJson(res, 201, createTeam(body));
  if (segments[1] === 'teams' && segments[2] && method === 'PATCH') return sendJson(res, 200, updateTeam(segments[2], body));

  if (method === 'GET' && pathname === '/api/agents') {
    return sendJson(res, 200, db.prepare(`SELECT * FROM agents ORDER BY CASE role WHEN 'Main Orchestrator' THEN 0 WHEN 'Dispatcher' THEN 1 ELSE 2 END,created_at`).all());
  }
  if (method === 'POST' && pathname === '/api/agents') return sendJson(res, 201, addAgent(body));
  if (segments[1] === 'agents' && segments[2] && method === 'PATCH') return sendJson(res, 200, updateAgent(segments[2], body));
  if (segments[1] === 'agents' && segments[2] && method === 'DELETE') return sendJson(res, 200, removeAgent(segments[2]));
  if (method === 'GET' && pathname === '/api/providers') return sendJson(res, 200, { supported: supportedProviders, freeModelLabels, tools: await scanSystem() });

  if (method === 'GET' && pathname === '/api/tasks') return sendJson(res, 200, listTasks());
  if (method === 'POST' && pathname === '/api/tasks') return sendJson(res, 201, createTask(body));
    if (segments[1] === 'tasks' && segments[2]) {
    const id = segments[2];
    if (method === 'GET' && segments.length === 3) {
      const task = getTask(id);
      return task ? sendJson(res, 200, task) : sendJson(res, 404, { error: '找不到任务' });
    }
    if (method === 'GET' && segments[3] === 'brief') return sendJson(res, 200, { brief: taskBrief(id) });
    if (method === 'GET' && segments[3] === 'package') {
      const file = await taskPackage(id);
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': file.data.length, 'content-disposition': `attachment; filename="${file.name}"`, 'cache-control': 'no-store' });
      return res.end(file.data);
    }
    if (method === 'POST' && segments[3] === 'import') return sendJson(res, 200, await importWork(id, body.patch, broadcast));
    if (method === 'POST' && segments[3] === 'undo-import') return sendJson(res, 200, await undoImport(id, broadcast));
    if (method === 'POST' && segments[3] === 'submit') return sendJson(res, 200, await submitWork(id, body, broadcast));
    if (method === 'POST' && segments[3] === 'run') return sendJson(res, 202, queueTask(id, body.pipeline === true || body.parallel === true, body.parallel === true));
    if (method === 'POST' && segments[3] === 'pause') return sendJson(res, 200, pauseTask(id));
    if (method === 'POST' && segments[3] === 'resume') return sendJson(res, 202, resumeTask(id));
    if (method === 'POST' && segments[3] === 'cancel') return sendJson(res, 200, cancelTask(id));
    if (method === 'POST' && segments[3] === 'reassign') return sendJson(res, 200, reassignTask(id, body.agent_id));
    if (method === 'POST' && segments[3] === 'handoff') return sendJson(res, 200, handoffTask(id, body));
    if (method === 'POST' && segments[3] === 'review') return sendJson(res, 202, startReview(id, body.agent_id));
    if (method === 'POST' && segments[3] === 'owner-check') {
      setOwnerCheck(id, body);
      broadcast('task.updated', { taskId: id });
      return sendJson(res, 200, getTask(id));
    }
    if (method === 'POST' && segments[3] === 'messages') return sendJson(res, 201, addMessage(id, body));
    if (method === 'POST' && segments[3] === 'publish') return sendJson(res, 201, requestGitHubComment(id));
    if (method === 'POST' && ['retry-delivery','finish-delivery','revise-delivery','finish-report'].includes(segments[3])) {
      if (segments[3] === 'retry-delivery') retryDelivery(id);
      else if (segments[3] === 'finish-report') await finishReport(id);
      else if (segments[3] === 'revise-delivery') await reviseBlockedDelivery(id,body.note);
      else await finishAccepted(id);
      broadcast('task.updated',{taskId:id});
      return sendJson(res,202,getTask(id));
    }
    if (method === 'POST' && segments[3] === 'pull-request') {
      try { return sendJson(res, 201, await createPullRequest(id, body)); }
      finally { broadcast('task.updated',{ taskId:id }); }
    }
     if (method === 'POST' && segments[3] === 'open-antigravity') return sendJson(res, 200, await launchAntigravity(id));
     if (method === 'POST' && segments[3] === 'open-cursor') return sendJson(res, 200, await launchCursor(id));
     if (method === 'POST' && segments[3] === 'open-editor') return sendJson(res, 200, await launchEditor(id, body.provider));
    if (method === 'POST' && segments[3] === 'open-folder') return sendJson(res, 200, openTaskFolder(id));
    if (method === 'POST' && segments[3] === 'prepare') return sendJson(res, 200, await prepareTaskWorktree(id));
  }

  if (method === 'GET' && pathname === '/api/approvals') return sendJson(res, 200, listApprovals());
  if (segments[1] === 'approvals' && segments[2] && segments[3] === 'decision' && method === 'POST') {
    return sendJson(res, 200, await decideApproval(segments[2], body.decision, body.note || ''));
  }
  if (method === 'GET' && pathname === '/api/activity') return sendJson(res, 200, eventsList(url.searchParams.get('limit')));
  if (method === 'GET' && pathname === '/api/github/status') return sendJson(res, 200, await githubStatus());
  if (method === 'GET' && pathname === '/api/github/new-project') return sendJson(res, 200, await githubDefaults());
  if (method === 'POST' && pathname === '/api/github/new-project') return sendJson(res, 201, await newGitHubProject(body));
  if (method === 'GET' && pathname === '/api/ask/settings') return sendJson(res, 200, askSettings());
  if (method === 'PUT' && pathname === '/api/ask/settings') {
    const settings = saveAskSettings(body);
    broadcast('ask.updated', settings);
    return sendJson(res, 200, settings);
  }
  if (method === 'POST' && pathname === '/api/command') {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const result = await askHub(body, controller.signal);
    if (!res.destroyed) sendJson(res, 200, result);
    return;
  }
  if (method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`event: connected\ndata: ${JSON.stringify({ at: nowIso() })}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  return sendJson(res, 404, { error: 'API route not found' });
}

const server = createServer(async (req, res) => {
  try {
    if (!localOriginAllowed(req)) return sendJson(res, 403, { error: 'Requests must originate from Agent Hub on localhost.' });
    const url = new URL(req.url || '/', `http://${host}:${port}`);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (!['GET', 'HEAD'].includes(req.method || 'GET')) return sendJson(res, 405, { error: 'Method not allowed' });
    return await serveStatic(res, url.pathname);
  } catch (error) {
    const status = error.statusCode || (error.message?.includes('找不到') ? 404 : error.message?.includes('不允许') || error.message?.includes('循环') ? 409 : 400);
    if (!res.headersSent) sendJson(res, status, { error: error.message || 'Unexpected error' });
    else res.end();
  }
});

server.listen(port, host, () => {
  initializeEngine(broadcast);
  console.log(`Agent Hub is running at http://${host}:${port}`);
  console.log(`Persistent data: ${dataDir}`);
  void scanSystem().then((tools) => {
    const connected = connectDetectedAgents(tools);
    if (connected.length) console.log(`Connected ${connected.length} installed Agent CLI(s) to Core Team.`);
  }).catch((error) => console.error(`Agent discovery failed: ${error.message}`));
});

function shutdown() {
  stopQuestions();
  for (const task of db.prepare("SELECT id FROM tasks WHERE status='running'").all()) stopRun(task.id, 'Agent Hub 服务已退出');
  for (const client of clients) client.end();
  clients.clear();
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 4000).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
