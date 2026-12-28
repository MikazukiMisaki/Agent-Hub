import { openGit } from './git.js';
import { openGitHubProject } from './new-project.js';

const state = {
  page: 'overview',
  projects: [],
  teams: [],
  agents: [],
  tasks: [],
  approvals: [],
  activity: [],
  overview: null,
  health: null,
  github: null,
  pulls: [],
  projectId: localStorage.getItem('agent-hub-project') || '',
  filterProjectId: '',
  taskSearch: '',
  selectedTeamId: '',
  agentSearch: '',
  newTaskProjectId: '',
  modal: null,
  modalTaskId: null,
  ask: { settings: null, scope: null, open: false, turns: [], draft: '', controller: null },
  theme: localStorage.getItem('agent-hub-theme') || 'light',
  language: localStorage.getItem('agent-hub-language') || 'en',
  healthBusy: false,
  folds: {},
  ownerDraft: {},
};

let loadAllPromise = null;
let loadAllAgain = false;
let loadAllShouldRender = false;
let refreshTimer = null;

const nav = [
  { id: 'overview', label: '总览', icon: 'grid', group: '工作区' },
  { id: 'projects', label: '项目', icon: 'folder', group: '工作区' },
  { id: 'tasks', label: '任务流', icon: 'layers', group: '工作区' },
  { id: 'teams', label: 'Agent 团队', icon: 'users', group: '工作区' },
  { id: 'github', label: 'GitHub', icon: 'github', group: '集成' },
  { id: 'approvals', label: '人工审批', icon: 'check', group: '集成' },
  { id: 'activity', label: '运行记录', icon: 'activity', group: '系统' },
  { id: 'settings', label: '设置与模型', icon: 'settings', group: '系统' },
];

const roleCopy = {
  'Main Orchestrator': '负责高阶规划、拆解与最终验收',
  Dispatcher: '轻量分派、状态整理与消息路由',
  Worker: '执行科研、开发与具体交付',
  Developer: '负责代码实现与仓库修改',
  Reviewer: '独立审计变更并提出问题',
  QA: '运行验证、回归检查与缺陷复现',
};

const iconPaths = {
  panel: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9.5 4v16"/>',
  branch: '<circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><path d="M6 8v8M18 8c0 7-12 2-12 8"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/>',
  folder: '<path d="M3.5 6.5h6l2 2H20a1.5 1.5 0 0 1 1.5 1.5v7.7a1.8 1.8 0 0 1-1.8 1.8H4.3a1.8 1.8 0 0 1-1.8-1.8V8a1.5 1.5 0 0 1 1-1.5Z"/><path d="M2.8 10.2h18"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  users: '<path d="M16 20v-1.5a4.5 4.5 0 0 0-4.5-4.5h-4A4.5 4.5 0 0 0 3 18.5V20"/><circle cx="9.5" cy="7.5" r="4"/><path d="M17 11a4 4 0 0 0 0-7.8M21 20v-1.5a4.5 4.5 0 0 0-3.5-4.4"/>',
  github: '<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 6v-3.9a3.4 3.4 0 0 0-.9-2.6c3-.3 6.1-1.5 6.1-6.7A5.2 5.2 0 0 0 18.8 5a4.8 4.8 0 0 0-.1-3S17.5 1.7 15 3.3a13.2 13.2 0 0 0-7 0C5.5 1.7 4.3 2 4.3 2A4.8 4.8 0 0 0 4.2 5a5.2 5.2 0 0 0-1.4 3.7c0 5.2 3.1 6.4 6.1 6.7a3.4 3.4 0 0 0-.9 2.6V22"/>',
  check: '<path d="m5 12 4 4L19 6"/><circle cx="12" cy="12" r="9"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1a1.8 1.8 0 1 1-2.6 2.6l-.1-.1a1.8 1.8 0 0 0-3 .1 1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 0-3-.1l-.1.1a1.8 1.8 0 1 1-2.6-2.6l.1-.1a1.8 1.8 0 0 0-.1-3 1.8 1.8 0 1 1 0-3.6 1.8 1.8 0 0 0 .1-3l-.1-.1a1.8 1.8 0 1 1 2.6-2.6l.1.1a1.8 1.8 0 0 0 3-.1 1.8 1.8 0 1 1 3.6 0 1.8 1.8 0 0 0 3 .1l.1-.1a1.8 1.8 0 1 1 2.6 2.6l-.1.1a1.8 1.8 0 0 0 .1 3 1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 0-.1 3Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2m10-10h-2M4 12H2m17.1-7.1-1.4 1.4M6.3 17.7l-1.4 1.4m14.2 0-1.4-1.4M6.3 6.3 4.9 4.9"/>',
  moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.7 8.7 0 1 0 20.5 14.2Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.8 9a7 7 0 0 1 11.9-2L20 12M4 12l2.3 5a7 7 0 0 0 11.9-2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  spark: '<path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-2-5.8L4 11l6-2.2L12 3Z"/><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  play: '<path d="m8 5 11 7-11 7V5Z"/>',
  pause: '<path d="M8 5v14m8-14v14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  external: '<path d="M14 3h7v7m0-7-9 9"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>',
  message: '<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8A8.5 8.5 0 0 1 8.7 3.9a8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z"/>',
};

const englishText = {
  '自动返工次数': 'Automatic revisions', '关闭，等待手动派遣': 'Off · wait for manual dispatch', '最多 1 次': 'Up to 1 revision', '最多 2 次': 'Up to 2 revisions',
  '审核退回后，执行成员在同一工作区修改并重新送审。达到上限后等待你处理。': 'After a QA or review rejection, the worker revises the same worktree and resubmits. At the limit, the task waits for you.',
  '并行团队流程': 'Parallel team workflow', '运行并行团队流程': 'Run parallel workflow', '分工实施': 'Parallel build', '合并集成': 'Integrate',
  '主控拆分任务，多个成员同时开发，合并后再审核，最终由你验收。': 'The lead splits the task, workers build at the same time, and the merged result is reviewed before you accept it.',
  '团队流程': 'Team workflow', '规划': 'Plan', '实施': 'Build', '复核': 'Review', '自动检查': 'Check', '人工验收': 'Approval', '自动返工': 'Auto revisions',
  '保存草稿': 'Save draft', '执行团队流程': 'Start team workflow', '按团队流程执行文件变更，最终由你验收。': 'Run a file change through the team workflow, then review the delivery yourself.',
  '打开任务': 'Open task', '等待中': 'Waiting', '查看审批': 'Review decisions', '只读问答': 'Read-only answers', '快捷查询': 'Quick checks', '关闭问答': 'Close Ask',
  '问答模型': 'Ask model', '保存模型': 'Save model', '模型已保存': 'Model saved', '恢复默认': 'Use default', '仅本地查询': 'Local queries only',
  '自定义模型': 'Custom model', '模型 ID': 'Model ID', '免费默认模型': 'Free default', '本地快照': 'Local snapshot', '新对话': 'New chat',
  '提问范围': 'Ask scope', '停止回答': 'Stop answering', '正在回答…': 'Thinking…', '复制回答': 'Copy answer', '已复制': 'Copied', '重试': 'Retry',
  '输入问题，按 Enter 发送…': 'Ask a question, then press Enter…', '查询进度、负责人或审批…': 'Check progress, owners or approvals…',
  '模型未响应，已显示本地状态。': 'Model unavailable. Showing local status.', '模型请求超时，已显示本地状态。': 'Model timed out. Showing local status.', '模型额度受限，已显示本地状态。': 'Model limit reached. Showing local status.',
  '免费模型或自定义模型接收问题、近期对话和任务摘要。快捷查询仅在本机处理。': 'The selected model receives your question, recent conversation and task summaries. Quick checks stay local.',
  '选择已有模型或输入模型 ID。CodeBuddy 使用 codebuddy/模型名，OpenCode 使用 provider/model。': 'Pick a model or enter its ID. Use codebuddy/model for CodeBuddy or provider/model for OpenCode.',
  '仅影响问答，不更改团队模型。': 'Applies only to Ask. Team models are independent.', '在当前项目提问': 'Ask about this project', '查看任务流': 'Open task board', '查看团队': 'View team',
  '查看全部': 'View all', '需要处理': 'Needs attention', '工作区概况': 'Workspace overview', '切换项目': 'Switch project', '所有项目': 'All projects',
  '无待处理事项': 'All caught up', '有任务需要你处理': 'Tasks need your attention', '审批和退回的任务会显示在这里。': 'Approvals and requests for changes will appear here.',
  'Enter a model ID in provider/model format.': 'Enter a model ID in provider/model format.',
  '总览': 'Overview', '项目': 'Projects', '任务流': 'Task board', 'Agent 团队': 'Agent teams', 'GitHub': 'GitHub',
  '人工审批': 'Approvals', '运行记录': 'Activity', '设置与模型': 'Settings & models', '工作区': 'Workspace', '集成': 'Integrations', '系统': 'System',
  '连接一个项目': 'Connect a project', '本机工作区': 'Local workspace', '收起导航': 'Collapse navigation', '设置': 'Settings', '最终审批人': 'Final approver',
  'GitHub 已连接': 'GitHub connected', 'GitHub 未连接': 'GitHub not connected', '本地运行': 'Running locally', '切换主题': 'Toggle theme',
  '切换语言': 'Switch language', '已连接': 'Connected', '已完成': 'Completed', '已交付': 'Delivered', '待处理': 'To do', '待派遣': 'Queued',
  '已开启': 'On', '当前关闭': 'Off', '连接项目': 'Connect project', '等待 gh auth login': 'Waiting for gh auth login', '审批中心为空': 'No pending approvals',
  '问 Agent Hub': 'Ask Agent Hub', '本地状态查询 · 不启动后台 Agent': 'Local status queries · no background agent', '整体进度': 'Overall progress',
  '谁在工作': 'Who is working', '待我审批': 'My approvals', '问进度、排队任务或 GitHub 同步情况…': 'Ask about progress, queued tasks, or GitHub sync…',
  '127.0.0.1 · 数据留在本机': '127.0.0.1 · data stays local', '验收：': 'Acceptance: ', '审核：': 'Review: ', '提交验收': 'Submitted for acceptance',
  '工作结果已收集，等待 Reviewer 或 Human Owner 验收。': 'Results are ready; awaiting review by a Reviewer or the Human Owner.',
  'Agent 开始工作': 'Agent started working', '启动 ': 'Starting ', '适配器': 'adapter', 'CLI 默认模型': 'CLI default model',
  '状态更新': 'Status updated', '派遣给 ': 'Dispatched to ', '已检测到 ': 'Detected ', 'CLI，并启用官方自动运行适配器。': ' CLI; official automatic adapter enabled.',
  'Agent 协作总览': 'Agent workspace', '管理项目、Agent 运行与验收，把任务留在可追踪的协作链路里。': 'Manage projects, Agent runs, and reviews in one traceable workflow.',
  '连接项目': 'Connect project', '查看配置': 'View settings', '让 Agent 协作': 'Coordinate your Agents', '有序、透明、可控。': 'With clarity and control.',
  '从派发到交付，每一次运行都留有轨迹；每一个外部动作都由你决定。': 'Track every run from dispatch to delivery. You decide every external action.',
  '运行队列': 'Running tasks', '并行执行上限': 'Concurrency limit', '协作闭环': 'Delivery rate', '等待首个任务': 'Waiting for the first task',
  '创建首个协作任务': 'Create your first task', '任务总数': 'Total tasks', '已完成': 'Completed', 'Agent 运行中': 'Agents running',
  '个已启用': ' enabled', '等待人工审批': 'Awaiting approval', '需要 Human Owner 处理': 'Needs your review', '审批中心为空': 'No pending approvals',
  '今日 Token': "Today's tokens", '次运行提供用量': ' runs reported usage', '仅统计 CLI 报告的用量': 'Only CLI-reported usage is counted',
  '最近任务': 'Recent tasks', '全部任务': 'All tasks', '任务流已经准备好': 'Your task board is ready',
  '添加项目后，新建任务或从 GitHub Issue 同步工作。': 'Connect a project to create tasks or sync GitHub Issues.', '连接项目': 'Connect project',
  '协作成员': 'Team members', '管理团队': 'Manage team', '个角色 · Provider 可替换': ' roles · providers are replaceable',
  '待你决定': 'Needs your decision', '项': 'items', '審批中心清爽': 'Nothing to review', '审批中心清爽': 'Nothing to review',
  'Agent 完成工作后，结果会在这里等你验收。': 'Completed work will appear here for your review.', '最近动态': 'Recent activity',
  '查看记录': 'View activity', '运行记录已开启': 'Activity tracking is on', '派遣、交接与审批都会记入本地审计记录。': 'Dispatches, handoffs, and reviews are recorded locally.',
  '未指定': 'Unassigned', '负责高阶规划、拆解与最终验收': 'Plans work, breaks it down, and reviews delivery',
  '轻量分派、状态整理与消息路由': 'Routes tasks and summarizes status', '执行科研、开发与具体交付': 'Delivers research, code, and project work',
  '负责代码实现与仓库修改': 'Implements code and repository changes', '独立审计变更并提出问题': 'Reviews changes and reports issues independently',
  '运行验证、回归检查与缺陷复现': 'Runs checks, regression tests, and reproductions', '协作角色，可根据任务需要调整。': 'A collaboration role that can be tailored to the task.',
  '已停用': 'Disabled', '已接入': 'Connected', '人工接力': 'Manual handoff', '待配置': 'Needs setup', 'CLI 已接入': 'CLI connected',
  '登录 / CLI 检查': 'Check CLI sign-in', '未检测到 CLI': 'CLI not detected', '跟随客户端默认模型': 'Use the CLI default model', '模型': 'Model', '备用模型': 'Fallback model', '配置': 'Configure',
  '项目空间': 'Projects', '每个项目拥有独立仓库配置、GitHub 同步策略、Agent Team 和隔离执行目录。': 'Each project has its own repository, GitHub sync settings, Agent team, and isolated workspaces.',
  '尚未配置 GitHub 仓库': 'No GitHub repository configured', '个任务': ' tasks', '运行中': 'Running', '待处理': 'To do', '未绑定团队': 'No team assigned', '打开项目': 'Open project',
  '先连接一个本地 Git 仓库': 'Connect a local Git repository', 'Agent Hub 会为每个任务创建独立 Worktree，不会直接在你的主工作目录里修改。': 'Agent Hub creates a separate worktree for each task and leaves your main working directory untouched.',
  '确定性队列管理状态与进程；模型负责产出，Human Owner 保留最终决定权。': 'The queue manages task state and processes; you retain final approval.',
  '新建任务': 'New task', '搜索任务、项目或 Agent…': 'Search tasks, projects, or Agents…', '全部项目': 'All projects', '项任务': ' tasks',
  '正在执行': 'In progress', '待审核 / 审批': 'Review', '已交付': 'Done', '暂无任务': 'No tasks', 'LOCAL': 'LOCAL',
  '添加 Agent': 'Add Agent', '创建 Team': 'Create team', '尚未创建团队': 'No team created', '新建团队并选择成员、主控与 Dispatcher。': 'Create a team and choose its members, orchestrator, and dispatcher.',
  '编辑团队': 'Edit team', '负责规划、拆解与验收': 'Plans, breaks down, and reviews work', '分类、派遣与状态摘要': 'Classifies, dispatches, and summarizes status',
  '团队成员 ·': 'Team members ·', '仓库可写': 'Repository write access', '只读': 'Read only', '选择成员、主控与 Dispatcher': 'Choose members, an orchestrator, and a dispatcher',
  'GitHub 工作台': 'GitHub workspace', 'Issue 与评论进入本地任务流；发布评论和创建 PR 都要经过你的明确操作。': 'Issues and comments enter your local task board. You choose when to publish comments or create pull requests.',
  '还没有连接 GitHub 仓库': 'No GitHub repository connected', '由 GitHub CLI 使用本机现有登录状态；Agent Hub 不读取 GitHub Token。': 'Uses your existing GitHub CLI sign-in. Agent Hub never reads GitHub tokens.',
  '先连接一个本地 Git 项目，再填写 GitHub owner/repo。': 'Connect a local Git project and enter its GitHub owner/repository.', 'gh 已登录': 'gh signed in', '等待 gh auth login': 'Waiting for gh auth login',
  '仓库设置': 'Repository settings', '连接仓库': 'Connect repository', '开放 Issues': 'Open Issues', 'Issue 收件箱为空': 'No Issues in the inbox',
  '同步当前仓库的开放 Issue，任务会按仓库映射去重。': 'Sync open Issues. Tasks are deduplicated by repository and Issue number.', '项目连接后可以从这里导入开放 Issue。': 'Connect a project to import open Issues here.',
  'Pull Requests': 'Pull requests', 'PR 列表待载入': 'Pull requests not loaded', '刷新后查看已连接仓库中的 PR。': 'Refresh to view pull requests in the connected repository.',
  '自动同步': 'Automatic sync', '已开启 · 每 60 秒': 'On · every 60 seconds', '当前关闭': 'Off', 'GitHub API 由官方 gh CLI 提供；评论写回和 PR 发布保留人工审批。': 'GitHub uses the official gh CLI. Publishing comments and pull requests requires your approval.',
  '同步 Issues': 'Sync Issues', '人工审批中心': 'Approvals', '独立审计、任务验收和 GitHub 评论统一在这里决定。': 'Review agent audits, task delivery, and GitHub comments here.',
  '项待决定': ' pending', 'GITHUB PUBLISH': 'PUBLISH COMMENT', 'INDEPENDENT REVIEW': 'INDEPENDENT REVIEW', 'DELIVERY ACCEPTANCE': 'DELIVERY ACCEPTANCE',
  '打开 Issue': 'Open Issue', '要求修改': 'Request changes', '批准并发布': 'Approve and publish', '批准并完成': 'Approve and complete',
  '所有决定都已处理': 'All caught up', 'Agent 的交付结果会先进入这里，GitHub 写入也会先等你批准。': 'Agent deliveries and GitHub updates wait here for your approval.',
  'DECISION HISTORY': 'DECISION HISTORY', '最近处理': 'Recently reviewed', '已批准': 'Approved', '已取代': 'Superseded',
  '本地结构化审计日志记录派遣、消息、模型回退、审批及同步事件。': 'Local audit log of dispatches, messages, model fallbacks, reviews, and sync events.', '刷新': 'Refresh', '还没有运行事件': 'No activity yet',
  '任务与项目创建后，审计记录会出现在这里。': 'Audit entries appear here when tasks and projects are created.',
  '设置与模型': 'Settings & models', '复用本机官方登录。所有工作在 localhost 运行，Agent Hub 不读取 OAuth Token 或 Provider 密钥。': 'Uses your existing CLI sign-ins. Everything runs locally; Agent Hub does not read OAuth tokens or provider keys.',
  '检测中…': 'Scanning…', '重新检测 CLI': 'Rescan CLIs', '本机 Agent 接入': 'Local Agent integrations', '启动时检测 · CLI 版本与登录状态': 'Detected at startup · CLI versions and sign-in status',
  '轻量模型池': 'Lightweight model pool', '这些模型适合摘要、分类与派遣辅助。复杂规划和最终验收应分配给高能力 Agent。': 'These models suit summaries, classification, and dispatch. Assign complex planning and final review to a capable Agent.',
  'OpenCode 会列出兼容模型；CodeBuddy 使用其 CLI 默认模型。可选择 OpenCode 模型 ID、填写自定义模型，或留空使用 CLI 默认模型。失败时可设备用模型。': 'OpenCode model IDs are loaded from the CLI. CodeBuddy uses its CLI-configured model. Choose an OpenCode model, enter a custom ID, or leave the field blank to use the CLI default. Configure a fallback model if needed.',
  '失败时可设备用模型。': 'Fallback model when the primary model fails.', '配置 Dispatcher': 'Configure dispatcher', '连接器与权限': 'Integrations & permissions',
  '运行 gh auth login 后复用本机登录': 'Run gh auth login to use your existing sign-in', '已登录；首次启动时自动加入 Core Team。': 'Signed in; added to the Core Team at startup.',
  '未检测到可用登录；登录后重启服务自动接入。': 'No active sign-in found. Sign in and restart the service to connect.', '继续管理 Provider / MCP；Agent Hub 使用客户端当前 CLI 登录。': 'Manage providers and MCP in CC Switch; Agent Hub uses the active CLI sign-in.',
  '检测到 CodeBuddy Code CLI，可配置自动运行。': 'CodeBuddy Code CLI found and ready for automatic runs.', '桌面端可手动打开隔离 Worktree；官方 CodeBuddy CLI 未安装。': 'Open an isolated worktree in the desktop app; CodeBuddy CLI is not installed.',
  '已检测到 Copilot CLI。': 'Copilot CLI detected.', '当前只有 VS Code 编辑器入口，未安装独立 Copilot CLI。': 'Only the VS Code editor is available; the standalone Copilot CLI is not installed.',
  '可从任务详情直接在对应桌面端打开隔离 Worktree。': 'Open an isolated worktree in the corresponding desktop app from task details.',
  '任务写入独立 Worktree。GitHub 评论与 PR 发布由你触发；审批前不会写回远程仓库。': 'Tasks run in isolated worktrees. You control GitHub comments and pull requests; nothing is pushed before approval.',
  '运行边界': 'Runtime limits', '分钟': 'min', '循环交接上限 6 次': 'Maximum 6 handoffs', '仅绑定 127.0.0.1': 'Bound to 127.0.0.1 only',
  '连接本地项目': 'Connect local project', '项目设置': 'Project settings', '创建协作任务': 'Create task', 'Agent 配置': 'Agent settings', '创建 Agent Team': 'Create Agent team',
  '团队成员与权限': 'Team members & permissions', '添加 Agent 成员': 'Add an Agent', '关闭': 'Close', '项目名称': 'Project name', '本地 Git 仓库路径': 'Local Git repository path',
  '例如：Agent Hub': 'For example: Agent Hub', '需是已初始化 Git 的工作目录': 'Must be an initialized Git working directory', '所属 Agent Team': 'Agent team', 'GitHub 仓库': 'GitHub repository',
  '默认基线分支': 'Base branch', '每分钟自动同步 Issues': 'Sync Issues every minute', '新 Issue 自动排队': 'Queue new Issues automatically', '取消': 'Cancel', '保存设置': 'Save settings',
  '任务标题': 'Task title', '清楚地描述要交付什么': 'Describe what needs to be delivered', '任务说明': 'Task description', '补充背景、验收条件和相关文件…': 'Add context, acceptance criteria, and relevant files…',
  '首位执行 Agent': 'First Agent', '该团队还没有启用 CLI Agent': 'This team has no enabled CLI Agents', '普通': 'Normal', '高': 'High', '紧急': 'Urgent',
  '创建后立即放入持久化队列': 'Add to the persistent queue after creation', '开始执行会在项目中创建独立 Git Worktree。Agent 完成后，任务进入人工验收。': 'Starting a task creates an isolated Git worktree. Completed work waits for your review.',
  '创建并派遣': 'Create and dispatch', '还没有连接项目': 'No project connected', '先添加一个 Git 仓库，再创建任务。': 'Connect a Git repository before creating a task.', '显示名称': 'Display name',
  '人工接力：创建后手动打开隔离工作区': 'Manual handoff: open the isolated workspace after creation', '创建人工接力任务': 'Create manual handoff task',
  '例如：Codex · Builder': 'For example: Codex · Builder', '团队角色': 'Team role', '自定义 CLI': 'Custom CLI', 'CLI 命令或完整路径': 'CLI command or full path',
  '留空以跟随 CLI 默认模型': 'Leave blank to use the CLI default model', '可选；主模型失败时最多回退一次': 'Optional; used once if the primary model fails',
  '允许分配新任务': 'Allow new task assignments', '人工接力模式': 'Manual handoff mode', 'Antigravity、Codex、Gemini 与 Grok CLI 在独立 Worktree 自动运行；Qoder / ZCode 桌面端使用人工接力并可从任务详情直接打开。': 'Antigravity, Codex, Gemini, and Grok run in isolated worktrees. Open Qoder and ZCode worktrees manually from task details.',
  '保存 Agent': 'Save Agent', '添加到团队': 'Add to team', '团队名称': 'Team name', '例如：Research & Build': 'For example: Research & Build',
  '职责说明': 'Description', '这个团队负责哪些项目或工作流？': 'Which projects or workflows does this team handle?', '不单独指定': 'None', '选择团队成员': 'Select team members',
  '仓库权限': 'Repository access', '允许在项目 Worktree 中修改文件': 'Allow file changes in project worktrees', '读写': 'Read/write',
  '只读成员会以 CLI 的只读 / plan 模式启动。GitHub 评论与 PR 始终由 Human Owner 通过审批或按钮操作。': 'Read-only members use the CLI read-only or plan mode. GitHub comments and pull requests always require your action.',
  '保存团队设置': 'Save team settings', '创建团队': 'Create team', '尚无任务说明。': 'No task description.', '协作消息': 'Messages', '条': 'items',
  '任务消息会保存在本地，交接时自动进入 Agent 上下文。': 'Task messages are stored locally and included in Agent handoffs.', '给 Agent 留言或补充交接要求…': 'Message the Agent or add handoff instructions…',
  '发送': 'Send', '运行日志': 'Run log', '次运行': 'runs', '尚无 CLI 输出。启动任务后，stdout / stderr 会实时写入此处。': 'No CLI output yet. stdout and stderr will appear here once the task starts.',
  '任务审计': 'Task audit', '准备隔离 Worktree': 'Prepare isolated worktree', '在 Antigravity IDE 打开': 'Open in Antigravity IDE', '在 Cursor 打开': 'Open in Cursor',
  '在文件管理器打开': 'Open in File Explorer', '重试任务': 'Retry task', '派遣 Agent': 'Dispatch Agent', '暂停': 'Pause', '取消任务': 'Cancel task',
  '请求独立审计': 'Request independent review', '申请发布评论': 'Request comment publication', '推送并创建 PR': 'Push and create PR', '重新分配': 'Reassign',
  '选择下一位 Agent': 'Choose the next Agent', '保存分配': 'Save assignment', '重新分配任务': 'Reassign task', '待分配': 'Unassigned',
  '启动失败': 'Failed to start', '正在运行': 'Running', '排队中': 'Queued', '草稿': 'Draft', '已暂停': 'Paused', '待审计': 'Awaiting review', '待审批': 'Awaiting approval',
  '需修改': 'Changes requested', '失败': 'Failed', '已取消': 'Cancelled', '草稿': 'Draft', '排队中': 'Queued', '审批': 'Approval',
  '完成': 'Completed', '退出码': 'Exit code ', '已折叠 ': 'omitted ', '较早的 CLI 输出': 'earlier CLI output', '个字符': ' characters',
  'Antigravity 桌面端已就绪，尚未检测到官方 `agy` CLI；目前可将任务 Worktree 交给 IDE 人工执行。': 'Antigravity desktop is ready, but the official `agy` CLI was not found. You can open a task worktree in the IDE.',
  'OpenCode 模型列表读取失败：本机数据库缺少 session 表。Agent Hub 不会修改其数据库或凭据。': 'Could not read OpenCode models because its local database has no session table. Agent Hub will not change its database or credentials.',
  '任务已进入持久化队列': 'Task added to the persistent queue', '隔离 Worktree 已准备好': 'Isolated worktree is ready', '已发送暂停请求': 'Pause requested',
  '任务已取消': 'Task cancelled', '已请求 Reviewer 独立审计': 'Independent review requested', '发布请求已进入人工审批中心': 'Publication request sent for approval',
  '已在 Antigravity IDE 打开 Worktree': 'Opened worktree in Antigravity IDE', '已在 Cursor 打开隔离 Worktree': 'Opened isolated worktree in Cursor',
  '已在文件管理器中打开隔离 Worktree': 'Opened isolated worktree in File Explorer', '先连接 Git 项目': 'Connect a Git project first', '视图已刷新': 'View refreshed',
  'CLI 环境检测完成': 'CLI scan complete', '项目已连接': 'Project connected', '任务已创建并排入队列': 'Task created and queued', '任务已保存为草稿': 'Task saved as a draft',
  'Agent 配置已保存': 'Agent settings saved', 'Agent 已加入团队': 'Agent added to the team', '团队设置已保存': 'Team settings saved', 'Agent Team 已创建': 'Agent team created',
  '任务已重新分配': 'Task reassigned', '任务已创建并排入队列': 'Task created and queued', '立即开始': 'Start now', 'EN': 'EN', '切换语言': 'Switch language',
  '管理 Agent 成员与运行时': 'Manage agent membership and runtimes',
  '查看连接状态、模型与仓库权限。': 'Review connection status, models, and repository permissions.',
  'Agent roster': 'Agent roster', 'Runtime': 'Runtime', 'Team access': 'Team access',
  '个 Agent': ' agents', '当前团队': 'Current team', '当前无成员': 'No members yet',
  '查看模型': 'Browse models', '可运行': 'Ready to run', '需要配置': 'Setup required',
  '团队成员': 'Team member', '非团队成员': 'Not in this team', '尚未选择团队': 'No team selected',
  'OpenCode · Dispatcher': 'OpenCode · Dispatcher', 'WorkBuddy · CodeBuddy Worker': 'WorkBuddy · CodeBuddy Worker',
  'Remove agent': 'Remove agent', '移除 Agent': 'Remove agent',
  '移除 ': 'Remove ', ' 吗？已分配任务将取消分配，运行记录会保留。': '? Assigned tasks will be unassigned; run history will be kept.',
  'Agent 已移除': 'Agent removed', '已取消分配 ': 'Unassigned ', ' 个任务': ' tasks',
  '已移除 Agent，历史运行记录已保留。': 'Agent removed. Run history has been preserved.',
  'OpenCode CLI connected': 'OpenCode CLI connected', 'CodeBuddy CLI connected': 'CodeBuddy CLI connected',
  'CLI available': 'CLI available', 'CLI not detected': 'CLI not detected',
  'Route tasks and summarize status': 'Route tasks and summarize status',
  'CodeBuddy CLI · Worker': 'CodeBuddy CLI · Worker',
  'OpenCode models': 'OpenCode models', 'CodeBuddy models': 'CodeBuddy models',
  'Compatible models': 'Compatible models', 'Model ID': 'Model ID',
  'OpenCode lists its configured models at startup.': 'OpenCode lists its configured models at startup.',
  'The CodeBuddy CLI was detected and can run in isolated worktrees.': 'The CodeBuddy CLI was detected and can run in isolated worktrees.',
  'Select at least one Agent': 'Select at least one agent',
  'Pause or cancel this Agent’s running tasks before removing it.': 'Pause or cancel this Agent’s running tasks before removing it.',
  'Agent not found': 'Agent not found',
  'Agent settings': 'Agent settings', 'Configure': 'Configure', 'Model': 'Model', 'CLI command or full path': 'CLI command or full path',
  'Model discovery failed': 'Model discovery failed', 'OpenCode CLI installed · models available': 'OpenCode CLI installed · models available',
  'CodeBuddy CLI installed · ready': 'CodeBuddy CLI installed · ready',
  'WorkBuddy desktop': 'WorkBuddy desktop', 'CodeBuddy Code CLI': 'CodeBuddy Code CLI',
  'Use a compatible model ID or leave blank for the CLI default.': 'Use a compatible model ID or leave blank for the CLI default.',
  '每个项目可以绑定独立团队；为主控、Dispatcher 与执行成员分别选择 Provider、模型和仓库权限。': 'Bind a dedicated team to each project. Choose the provider, model, and repository access for each role.',
  'Agent 目录': 'Agent directory', '配置 CLI 连接、模型、角色与工作区权限。': 'Configure CLI connections, models, roles, and workspace access.',
  '编排与任务分派': 'Orchestration and dispatch', '团队成员': 'Team member', '可运行 Agent': 'Runnable agents',
  'CLI 状态、模型与仓库权限一览': 'CLI status, model, and repository access at a glance', '模型': 'Model',
  '备用模型': 'Fallback model', '配置 Agent': 'Configure agent', '尝试其他名称、Provider 或角色。': 'Try another name, provider, or role.',
  '已配置 Agent': 'Configured agents', '可运行 Agent': 'Runnable agents', '默认模型': 'Default model', 'SQLite 持久化': 'Persistent local storage', 'Issue 去重': 'Issue deduplication',
  '取消分配': 'Unassign', '创建 Worktree': 'Worktree created', '运行失败': 'Run failed', 'GitHub 同步': 'GitHub sync',
  '创建任务': 'Task created', '启动独立审计': 'Independent review started', '任务交接': 'Task handoff', 'GitHub 同步失败': 'GitHub sync failed',
  '发布评论': 'Comment published', '创建 Pull Request': 'Pull request created', '发送消息': 'Message sent', '派遣失败': 'Dispatch failed',
  '恢复中断任务': 'Interrupted run recovered', '停止运行': 'Run stopped',
  'Agent 开始工作': 'Agent started working', '已创建任务：': 'Created task: ', '重新分配给 ': 'Reassigned to ',
  '已连接项目 ': 'Connected project ', 'Gemini CLI 缺少非交互认证配置，暂停自动派遣；完成 CLI 登录后重启服务即可恢复。': 'Gemini CLI has no non-interactive sign-in configured. Automatic dispatch is paused; sign in to the CLI and restart Agent Hub to resume.',
  '已准备隔离 Worktree，等待人工 Agent 接手。': 'Prepared an isolated worktree; waiting for an agent to take over.',
  '已在文件管理器中打开隔离 Worktree。': 'Opened the isolated worktree in File Explorer.', '验收：': 'Acceptance: ', '进程': 'Process ',
  'GitHub CLI 已登录': 'GitHub CLI connected', '本机并行数': 'Local concurrency', '单次超时': 'Run timeout', '自动重试上限': 'Maximum retries',
  '创建隔离分支 ': 'Created isolated branch ', '同步完成：': 'Sync complete: ', '已同步完成：': 'Sync complete: ',
  '运行边界': 'Runtime limits', '本地 Agent 接入': 'Local agent integrations',
  '加入团队': 'Team', '请选择 Agent Team': 'Select a team',
  '搜索 Agent、Provider 或角色': 'Search agents, providers, or roles', '没有匹配的 Agent': 'No matching agents',
  '启动失败：': 'Failed to start: ', '人工暂停任务。': 'Task paused by the Human Owner.',
  '人工取消任务。Worktree 会保留以便检查。': 'Task cancelled by the Human Owner. The worktree is kept for inspection.',
  '所属项目': 'Project', '优先级': 'Priority', '未知': 'Unknown', '审核': 'Review', '更新于': 'Updated',
  '本机默认协作团队；成员 Provider 与角色可独立调整。': 'Default team for this computer. Each member can have a different provider and role.',
  '新建一个 Team，设置 Orchestrator 和成员，然后将项目连接到该团队。': 'Create a team, choose its orchestrator and members, then connect a project.',
  '官方 CLI 已接入': 'CLI connected', '桌面人工接力': 'Desktop handoff', '未检测到': 'Not detected', '未检测到 Cursor': 'Cursor not detected',
  'CLI 已装 · 模型发现异常': 'Model discovery failed', 'CLI 已检测': 'CLI detected', '可接入团队席位': 'Available for team assignments',
  '尚未配置 Agent': 'No agent configured', '未安装': 'Not installed', '已安装': 'Installed', 'CLI 未安装': 'CLI not installed',
  'CLI 已登录': 'Signed in', 'CLI 未登录': 'Signed out', '切换备用模型': 'Switched to fallback model', '未分配': 'Unassigned',
  'OpenCode 本地数据库缺少 session 表。模型发现暂不可用。': 'OpenCode model discovery is unavailable because the local session table is missing.',
  '取消任务并保留其 Worktree 供检查？': 'Cancel this task and keep its worktree for inspection?',
  '此操作会将当前任务分支推送到 GitHub 并创建 Pull Request。继续？': 'Push the task branch to GitHub and create a pull request?',
  '将评论发布到 GitHub？': 'Publish this comment to GitHub?', '批准此交付？': 'Approve this delivery?', '要求 Agent 修改？': 'Request changes from the agent?',
  '给 Agent 的修改意见（可留空）：': 'Feedback for the agent (optional)', '评论已发布到 GitHub': 'Comment posted to GitHub', '交付已批准': 'Delivery approved', '已要求修改': 'Changes requested',
  'Cancelled: Human Owner 已取消任务': 'Cancelled by the Human Owner', '已由 Human Owner 暂停': 'Paused by the Human Owner', '人工恢复任务。': 'Task resumed.',
  '人工确认后派遣。': 'Dispatched after confirmation.', '服务重启后恢复为待运行；原 Worktree 和日志已保留。': 'Requeued after a restart. The worktree and logs were preserved.',
  '达到自动重试次数上限，请检查日志后手动重新派遣。': 'Retry limit reached. Check the logs before dispatching again.',
  '任务正在运行，不能同时准备人工 Worktree。': 'Pause the task before preparing a manual worktree.', '请先创建一个 Agent Team': 'Create an agent team first.',
  '找不到任务': 'Task not found', '找不到项目': 'Project not found', '找不到指定 Agent Team': 'Team not found', '找不到 Agent Team': 'Team not found',
  '请先选择一个项目': 'Select a project first.', '找不到指定 Agent': 'Agent not found', '找不到 Agent': 'Agent not found', '请先选择一个 Agent': 'Choose an agent first.',
  '所选 Agent 不属于该项目绑定的团队。': 'The selected agent is not on this project’s team.', '只能恢复已暂停的任务': 'Only paused tasks can be resumed.',
  '找不到任务或 Agent': 'Task or agent not found', '找不到任务或目标 Agent': 'Task or target agent not found', '找不到任务或 Reviewer': 'Task or reviewer not found',
  '请先暂停正在运行的任务，再重新分配。': 'Pause the task before reassigning it.', '此 Agent 不属于项目团队。': 'This agent is not on the project team.',
  '先暂停当前运行，再请求协助。': 'Pause this run before requesting assistance.', '目标 Agent 不属于项目团队。': 'The target agent is not on the project team.',
  '此任务已达到 6 次交接上限，请 Human Owner 检查循环派单。': 'This task has reached six handoffs. Check for a routing loop.',
  '检测到 Agent 间循环交接，请由 Human Owner 重新指定成员。': 'Handoff loop detected. Assign a different team member.',
  '请接手并检查当前 Worktree 的进度。': 'Take over and check progress in the current worktree.', '请求协助': 'Request assistance',
  'Reviewer 当前未启用 CLI 运行模式。': 'Enable CLI mode for the reviewer.', 'Reviewer 不属于项目团队。': 'The reviewer is not on the project team.',
  '此任务尚未准备好进行审计': 'This task is not ready for review.', '任务 Worktree 不存在，无法启动 Reviewer。': 'Review requires an existing task worktree.',
  '消息不能为空': 'Enter a message.', '审批不存在或已处理': 'Approval not found or already processed.', '无效的审批决定': 'Invalid decision.',
  '任务没有关联 GitHub Issue': 'This task has no linked GitHub issue.', 'Agent Hub 已收集任务进度。': 'Agent Hub collected a progress update.',
  'GitHub 评论已提交人工审批。': 'GitHub comment submitted for approval.', '团队成员中包含未知 Agent': 'The team includes an unknown agent.',
  '团队名称为必填项': 'Enter a team name.', '团队至少需要一位 Agent 成员': 'Select at least one team member.', '团队成员不能重复': 'Each team member must be unique.',
  '主控 Agent 必须属于当前团队': 'Include the orchestrator in this team.', 'Dispatcher 必须属于当前团队': 'Include the dispatcher in this team.',
  '成员重复，或 Main Orchestrator 未包含在团队中': 'Check for duplicate members and include the orchestrator in this team.',
  '名稱、Provider 與 CLI 命令為必填項': 'Enter a name, provider and CLI command.', '不支持的 Provider': 'Unsupported provider',
  '自定义 Provider 尚未接入可验证的权限协议，请使用人工接力模式。': 'Custom providers require manual handoff.', '请先为任务指定 Agent': 'Assign an agent first.',
  '任务尚未初始化 Worktree': 'Task worktree has not been initialized.', '任务还没有 Worktree，请先派遣 Agent。': 'Dispatch the task first to create its worktree.',
  '任务还没有 Worktree，请先准备隔离工作区。': 'Prepare an isolated worktree first.', '未找到 Antigravity IDE CLI。': 'Antigravity IDE CLI not found.',
  '未找到 Cursor 命令行入口。': 'Cursor CLI not found.', '当前人工接力目录入口仅适用于 Windows。': 'Opening the worktree folder is available on Windows only.',
  '请先运行 gh auth login': 'Run gh auth login first.', '无法连接 GitHub CLI': 'Could not connect to GitHub CLI.', '项目尚未配置 GitHub 仓库': 'Configure a GitHub repository for this project first.',
  '任务尚未关联有效的 GitHub 仓库和 Worktree': 'The task needs a GitHub repository and a valid worktree.',
  'Worktree 仍有未提交的文件；请先由 Agent 提交代码，再创建 PR。': 'Commit the changes in the task worktree before creating a pull request.',
  '需要手动转发': 'Manual forwarding required', '在网页中选择': 'Choose on the website', '打开 Gemini Web': 'Open Gemini Web',
  '复制任务说明': 'Copy task brief', '已复制任务说明': 'Task brief copied', '请手动复制选中的说明。': 'Copy the selected brief manually.',
  '复制任务说明并粘贴到 Gemini Web，再将回复粘贴回这里。': 'Copy the brief into Gemini Web, then paste its reply here.',
  '粘贴 Gemini Web 的回复…': 'Paste the Gemini Web reply…', '保存回复': 'Save reply', '回复已保存': 'Reply saved',
  '仅支持手动转发。打开任务详情，复制说明到 Gemini Web，再粘贴回复。': 'Manual forwarding only. Copy the task brief from task details into Gemini Web and paste the reply back.',
  '手动转发：在任务详情中复制说明': 'Manual forwarding required. Copy the brief from task details.',
  '运行团队流程': 'Run team workflow', '未找到符合条件的成员': 'No eligible members', '团队人数': 'Team members',
  '已折叠较早的 CLI 输出': 'Earlier CLI output omitted', 'Agent 运行失败': 'Agent run failed', '人工验收：': 'Manual acceptance: ',
  '当前为手动转发模式': 'Manual forwarding only', '已停止': 'Stopped', '已中断': 'Interrupted',
  '自动规划、实施和审核': 'Plan, implement and review automatically', '团队模型': 'Team model', '沿用 Agent 设置': 'Use agent settings',
  '仅用于自动排队的新 GitHub Issue。需要主控、可写的执行成员和独立审核成员。': 'For new auto-queued GitHub issues. Requires an orchestrator, a worker with write access, and a separate reviewer.',
};

const englishFragments = Object.entries(englishText).filter(([source]) => source.length > 1 && /[\u3400-\u9fff]/.test(source)).sort(([a], [b]) => b.length - a.length);

// Messages that the server sends in English.
const chineseText = {
  'The ZIP needs a folder named repo with the changed files at their repository paths.': 'ZIP 里需要有 repo 文件夹，把改过的文件按仓库路径放在里面。',
  'No patch found. Paste the output of git diff.': '没有找到补丁内容，请粘贴 git diff 的输出。',
  'This is not a complete ZIP file.': '这不是完整的 ZIP 文件。',
  'This task is not waiting for a member.': '这个任务当前没有在等成员交稿。',
  'No files have changed yet. Import the finished work first.': '还没有文件变化，请先导入成果。',
  'Files changed after the import, so it cannot be undone safely.': '导入之后文件又有改动，撤销会丢掉这些改动，所以没有执行。',
  'The check command must be one line of at most 2,000 characters.': '检查命令必须是一行，最多 2000 个字符。',
  'A check that only the owner can do is still open.': '有一项只能由你来做的实机验收。',
  'No independent reviewer is available. Every reviewer in the team worked on this task, or is turned off.': '没有独立的审核人：团队里的审核人都参与过这个任务，或者已停用。',
  'The reviewers disagree about the same files.': '审核人对同一份成果的结论不一致。',
  'The review asked for changes and no automatic revision is left.': '审核要求修改，自动返工次数已经用完。',
  'The check failed and no automatic revision is left.': '自动检查没有通过，自动返工次数已经用完。',
  'This task is already accepted, so the owner check cannot change.': '这个任务已经验收，不能再改实机验收。',
  'Keep the steps under 2,000 characters and the notes to record under 1,000.': '步骤最多 2000 字，记录内容最多 1000 字。',
  'Automatic acceptance requires the team workflow.': '自动验收需要先开启自动规划、实施和审核。',
  'Files changed during the review. Run the review again.': '审核期间文件有改动，请重新审核。',
  'Task branch changed since acceptance.': '验收之后任务分支又有改动，请重新审核。',
  'Unexpected commits on the task branch. Check the branch history before delivery.': '任务分支上有来历不明的提交，请先查看分支历史。',
  'The PR branch, target or commit changed. A fresh review is required.': 'PR 的分支、目标或提交变了，需要重新审核。',
  'GitHub reports a merge conflict. Resolve it before merging.': 'GitHub 提示合并冲突，请先解决冲突。',
  'Unable to confirm merge on GitHub.': '没能在 GitHub 上确认合并，请稍后重试交付。',
  'GitHub did not confirm the merge. Retry delivery.': 'GitHub 没有确认合并，请重试交付。',
  'Origin does not match the project repository.': 'Origin 地址和项目填写的 GitHub 仓库不一致。',
};
const chinesePatterns = [
  [/^The folder (.+) no longer exists, so (.+) could not run\. Move the folder back to that place, then try again\.$/, '找不到文件夹 $1，$2 无法运行。请把文件夹移回原处再重试。'],
  [/^The (.+) command was not found\. Install it, or add it to PATH, then restart Agent Hub\.$/, '找不到 $1 命令。请安装它，或把它加入 PATH，然后重启 Agent Hub。'],
  [/^The system did not allow Agent Hub to start (.+)\. Check the file permissions and the antivirus history\.$/, '系统不允许启动 $1，请检查文件权限和杀毒软件的拦截记录。'],
  [/^(.+) returned more output than Agent Hub can read\.$/, '$1 的输出太多，Agent Hub 读不完。'],
  [/^(.+) timed out\. Refresh to verify the latest state\./, '$1 超时，请刷新后确认最新状态。'],
  [/^(gh.*) stopped with exit code (.+) and gave no reason\. Run "gh auth status" in a terminal to check the sign-in\.$/, '$1 退出码 $2，没有给出原因。请在终端运行 gh auth status 检查登录状态。'],
  [/^(.+) stopped with exit code (.+) and gave no reason\.$/, '$1 退出码 $2，没有给出原因。'],
  [/^These files changed after the review: (.+)\. Restore them, or send the task back for a new review\.$/, '审核之后这些文件又有改动：$1。请还原，或退回重新审核。'],
];

function translateText(value) {
  if (state.language !== 'en') {
    if (Object.hasOwn(chineseText, value)) return chineseText[value];
    const pattern = /^[\x20-\x7e]/.test(value) && chinesePatterns.find(([match]) => match.test(value));
    return pattern ? value.replace(...pattern) : value;
  }
  const trimmed = value.trim();
  const translated = Object.hasOwn(englishText, trimmed) && englishText[trimmed];
  if (translated) return value.replace(trimmed, () => translated);
  if (!/[\u3400-\u9fff]/.test(value)) return value;
  const patterns = [
    [/^1 条$/, '1 item'], [/^1 项任务$/, '1 task'], [/^1 次运行$/, '1 run'], [/^1 个团队成员$/, '1 team member'], [/^显示 1 个匹配结果$/, '1 match'],
    [/^已创建团队 (.+)，包含 (\d+) 个 Agent。$/, 'Created team $1 with $2 agents.'],
    [/^CLI 已登录 · (\d+) 个模型$/, 'Signed in · $1 models'], [/^已载入 (\d+) 个 Pull Request$/, 'Loaded $1 pull requests'],
    [/^同步完成 · 新增 (\d+) · 评论 (\d+)$/, 'Sync complete · $1 new issues · $2 comments'],
    [/^已将已登录的 (.+) CLI 接入默认团队。$/, 'Connected $1 CLI to the default team.'], [/^已将 (.+) CLI 加入默认团队。$/, 'Added $1 CLI to the default team.'],
    [/^已将 (.+) 桌面端加入默认团队，可直接打开任务 Worktree。$/, 'Added $1 to the default team for desktop handoffs.'],
    [/^已在 (.+?) 打开(?:隔离|任务) Worktree.*$/, 'Opened the worktree in $1.'], [/^在 (Qoder|ZCode) 打开$/, 'Open in $1'],
    [/^未找到 (.+) 桌面端。$/, '$1 desktop app not found.'], [/^Pull Request 已创建：(.+)$/, 'Pull request created at $1'],
    [/^已创建 Pull Request：(.+)$/, 'Created pull request $1'], [/^已向 (.+) 发布评论。$/, 'Published a comment on $1.'],
    [/^发布到 GitHub #(\d+)$/, 'Publish to GitHub #$1'], [/^GitHub 评论审批：已发布(.*)$/, 'GitHub comment published$1'], [/^GitHub 评论审批：已拒绝(.*)$/, 'GitHub comment rejected$1'],
    [/^消息发送给 (.+)$/, 'Message sent to $1'], [/^交接给 (.+?)：(.+)$/, 'Handed off to $1 · $2'], [/^请求失败 (\d+)$/, 'Request failed ($1)'],
    [/^不允许从 (.+) 切换到 (.+)$/, 'Cannot change status from $1 to $2.'], [/^(.+) 当前仅支持人工接力$/, '$1 requires manual handoff.'],
    [/^(.+) 目前需要人工接力$/, '$1 requires manual handoff.'], [/^(.+) 已停用，请先重新启用或改派给其他 Agent。$/, '$1 is disabled. Enable it or choose another agent.'],
    [/^(.+) 不属于项目绑定的 Agent Team$/, '$1 is not on the project team.'], [/^当前并行上限为 (\d+)，请等其他 Agent 空闲后再审计。$/, 'All $1 slots are in use. Retry when a slot is free.'],
    [/^运行超时（(\d+) 分钟）$/, 'Run timed out after $1 minutes.'], [/^(.+) 不可用，切换到备用模型 (.+)。$/, '$1 unavailable. Switched to $2.'],
    [/^Issue #(\d+) 评论拉取失败：(.+)$/, 'Could not fetch comments on issue #$1. $2'], [/^(.+) 已结束运行。$/, '$1 finished running.'],
    [/^(\d+)\s*项任务$/, '$1 tasks'], [/^(\d+)\s*项待决定$/, '$1 pending'], [/^(\d+)\s*项$/, '$1 items'],
    [/^(\d+)\s*次运行$/, '$1 runs'], [/^(\d+)\s*条$/, '$1 items'],
    [/^(\d+) 次$/, '$1 retries'],
    [/^(\d+) 个 Agent$/, '$1 agents'], [/^(\d+) 个团队成员$/, '$1 team members'],
    [/^显示 (\d+) 个匹配结果$/, '$1 matches'],
    [/^(\d+) 个角色 · Provider 可替换$/, '$1 roles · providers are replaceable'],
    [/^(\d+) 次运行提供用量$/, '$1 runs reported usage'], [/^(\d+) 分钟$/, '$1 min'],
    [/^OPENAI CODEX CLI$/i, 'OPENAI CODEX CLI'],
    [/^已更新团队 (.+)。$/, 'Updated team $1.'],
    [/^已检测到 (.+?) CLI，并启用官方自动运行适配器。$/, 'Detected $1 CLI; enabled the official automatic adapter.'],
    [/^已连接项目 (.+)$/, 'Connected project $1'],
    [/^已创建隔离分支 (.+)$/, 'Created isolated branch $1'],
    [/^创建隔离分支 (.+)$/, 'Created isolated branch $1'],
    [/^进程退出码 (\d+)(.*)$/, 'Process exit code $1$2'],
    [/^同步完成：(\d+) 个新 Issue、(\d+) 个更新、(\d+) 条新评论。$/, 'Sync complete: $1 new issues, $2 updated, $3 new comments.'],
    [/^(.+) 同步完成：(\d+) 个新 Issue、(\d+) 个更新、(\d+) 条新评论。$/, '$1 sync complete: $2 new issues, $3 updated, $4 new comments.'],
  ];
  const patternMatch = patterns.map(([pattern, replacement]) => [trimmed.match(pattern), replacement]).find(([match]) => match);
  const patternedTranslation = patternMatch?.[1].replace(/\$(\d+)/g, (_placeholder, index) => patternMatch[0][Number(index)] || '');
  if (patternedTranslation) return value.replace(trimmed, () => patternedTranslation);
  let output = value.replace(/：已批准/g, ' · Approved').replace(/：要求修改/g, ' · Changes requested');
  for (const [source, target] of englishFragments) {
    if (output.includes(source)) output = output.split(source).join(target);
  }
  return output;
}

function translateDom(root) {
  if (!root || state.language !== 'en') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement.closest('[translate="no"], .message-bubble p, .approval-body, .kanban-card p, .task-main strong, .kanban-card strong, textarea')) {
      walker.currentNode.nodeValue = translateText(walker.currentNode.nodeValue);
    }
  }
  for (const element of root.querySelectorAll('[placeholder], [title], [aria-label]')) {
    for (const attribute of ['placeholder', 'title', 'aria-label']) {
      if (element.hasAttribute(attribute)) element.setAttribute(attribute, translateText(element.getAttribute(attribute)));
    }
  }
}

const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name] || iconPaths.spark}</svg>`;
const esc = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const dayLabel = value => value && new Date(value).toDateString() !== new Date().toDateString() ? new Intl.DateTimeFormat(state.language, { month: 'short', day: 'numeric' }).format(new Date(value)) : dateLabel(value);
const dateLabel = (value) => value ? new Intl.DateTimeFormat(state.language, { hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '—';
const fullDate = (value) => value ? new Intl.DateTimeFormat(state.language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '—';
const numberLabel = (value) => new Intl.NumberFormat(state.language, { notation: value > 9999 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value || 0);
const selectedProject = () => state.projects.find((project) => project.id === state.projectId) || state.projects[0] || null;
const tr = (en, zh) => state.language === 'en' ? en : zh;
const manualLabel = agent => agent.intake && agent.provider !== 'gemini-web' ? tr('Hands in files', '收件口') : tr('Manual handoff', '人工接力');
const agentById = (id) => state.agents.find((agent) => agent.id === id);

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers }, body: options.body ? JSON.stringify(options.body) : undefined });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `请求失败 ${response.status}`);
  return body;
}

async function loadAll({ render = true } = {}) {
  if (loadAllPromise) {
    loadAllAgain = true;
    loadAllShouldRender ||= render;
    return loadAllPromise;
  }
  loadAllShouldRender = render;
  loadAllPromise = (async () => {
    do {
      loadAllAgain = false;
      const results = await Promise.allSettled([
        request('/api/overview'), request('/api/projects'), request('/api/agents'), request('/api/teams'), request('/api/tasks'),
        request('/api/approvals'), request('/api/activity?limit=80'), state.github || request('/api/github/status'),
      ]);
      const [overview, projects, agents, teams, tasks, approvals, activity, github] = results.map((result) => result.status === 'fulfilled' ? result.value : null);
      if (overview) state.overview = overview;
      if (projects) state.projects = projects;
      if (agents) state.agents = agents;
      if (teams) state.teams = teams;
      if (tasks) state.tasks = tasks;
      if (approvals) state.approvals = approvals;
      if (activity) state.activity = activity;
      if (github) state.github = github;
      if (!state.projects.some((project) => project.id === state.projectId)) state.projectId = state.projects[0]?.id || '';
      if (!state.teams.some((team) => team.id === state.selectedTeamId)) state.selectedTeamId = selectedProject()?.team_id || state.teams[0]?.id || '';
      if (state.projectId) localStorage.setItem('agent-hub-project', state.projectId);
    } while (loadAllAgain);
    if (loadAllShouldRender) renderApp();
  })();
  try { await loadAllPromise; }
  finally { loadAllPromise = null; loadAllAgain = false; loadAllShouldRender = false; }
}

function getStatus(status) {
  const labels = {
    draft: ['草稿', 'muted'], queued: ['排队中', 'blue'], running: ['运行中', 'green'], paused: ['已暂停', 'yellow'],
    awaiting_review: ['待审计', 'purple'], awaiting_approval: ['待审批', 'purple'], changes_requested: ['需修改', 'orange'],
    waiting_parts: [tr('Workers building','并行开发中'),'green'],
    waiting_member: [tr('Waiting for hand-in','等待交稿'),'yellow'],
    delivering: [tr('Delivering','交付中'),'blue'], delivery_failed:[tr('Delivery blocked','交付受阻'),'red'],
    failed: ['失败', 'red'], completed: ['已完成', 'green'], cancelled: ['已取消', 'muted'], stopped: ['已停止', 'muted'], interrupted: ['已中断', 'muted'],
  };
  return labels[status] || [status || '未知', 'muted'];
}

// failed_parts counts failed parts that no other worker will retry. Older servers do not send it.
const isBlocked = (task) => task.status === 'waiting_parts'
  && (task.failed_parts ?? state.tasks.find(item => item.id === task.id)?.failed_parts) > 0;
const taskStatus = (task) => isBlocked(task) ? [tr('Parts failed · needs you','有部分失败，等你处理'), 'red']
  : task.check_pending && ['queued','running'].includes(task.status) ? [task.status === 'running' ? tr('Checking','自动检查中') : tr('Check queued','等待自动检查'), 'blue'] : getStatus(task.status);

function providerClass(provider) { return `provider-${String(provider || 'custom').replace(/[^a-z0-9]+/gi, '-')}`; }

function runtimeForAgent(agent) {
  const tools = state.health?.tools || {};
  const key = {antigravity:'agy',workbuddy:'codebuddy',cursor:'cursor_cli'}[agent.provider] || agent.provider;
  return tools[key] || tools[agent.command] || Object.values(tools).find((tool) => tool.path && agent.command
    && tool.path.toLowerCase() === agent.command.toLowerCase()) || tools[agent.provider];
}

const brandFiles = {
  antigravity: 'antigravity-color.svg', claude: 'claude-color.svg', codex: 'codex-color.svg',
  opencode: 'opencode.svg', grok: 'grok.svg', cursor: 'cursor.svg', qoder: 'qoder-color.svg', zcode: 'zcode.png',
  gemini: 'gemini-color.svg', 'gemini-web': 'gemini-color.svg', workbuddy: 'workbuddy-color.svg',
  codebuddy: 'codebuddy-color.svg', github: 'github.svg', copilot: 'copilot.svg',
};

function brand(provider, value = '') {
  if (Object.hasOwn(brandFiles, provider)) return `<img class="brand-icon" src="/icons/${brandFiles[provider]}" alt="" />`;
  if (!value) return '–';
  if (/^\p{Script=Han}/u.test(value)) return esc([...value][0]);
  const letters = String(value).replace(/[·\s].*$/, '').split(/[\s-]+/).filter(Boolean);
  return esc((letters.length > 1 ? letters[0][0] + letters.at(-1)[0] : letters[0]?.slice(0, 2) || 'AH').toUpperCase());
}

function toast(message, type = 'info') {
  const root = document.querySelector('#toast-root');
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  const text = document.createElement('span');
  text.textContent = translateText(message);
  node.append(text);
  root.append(node);
  setTimeout(() => node.remove(), 3500);
}

function renderApp() {
  const editing = state.modal && document.querySelector('#modal-root :is(#team-form,#agent-form,#project-form,#task-form)');
  const search = document.activeElement?.matches('#task-search, #agent-search') ? document.activeElement : null;
  const savedForms = [...document.querySelectorAll('#modal-root form')].map((form) => ({
    id: form.getAttribute('id'),
    values: [...form.elements].map((field) => ({ name: field.name, id: field.id, value: field.value, checked: field.checked, selectedIndex: field.selectedIndex })),
  }));
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.lang = state.language;
  renderSidebar();
  renderTopbar();
  renderContent();
  renderCommandDock();
  if (editing) { refreshModelChoices(editing); translateDom(document.querySelector('#app')); return; }
  if (state.modalTaskId) renderTaskModal(state.modalTaskId);
  else if (state.modal?.type === 'reassign') openReassignModal(state.modal.id);
  else if (state.modal) renderModal(state.modal.type);
  else document.querySelector('#modal-root').innerHTML = '';
  for (const saved of savedForms) {
    const form = document.querySelector(`#${CSS.escape(saved.id)}`);
    if (!form) continue;
    for (const value of saved.values) {
      const field = value.name ? form.elements.namedItem(value.name) : document.getElementById(value.id);
      if (!field) continue;
      if (field instanceof RadioNodeList) {
        for (const item of field) item.checked = item.value === value.value;
      } else if (field.type === 'checkbox' || field.type === 'radio') field.checked = value.checked;
      else if (field.tagName === 'SELECT' && [...field.options].some(option => option.value === value.value)) field.value = value.value;
      else if (!field.readOnly) field.value = value.value;
    }
  }
  if (state.modal?.type === 'task') syncTaskDispatchMode();
  if (state.modal?.type === 'ask') syncAskModel();
  const workflowToggle = document.querySelector('#project-form [name=auto_pipeline]');
  if (workflowToggle) document.querySelector('#revision-limit').hidden = !workflowToggle.checked;
  if (document.querySelector('#agent-form')) syncAgentMode();
  translateDom(document.querySelector('#app'));
  if (search) {
    const next = document.getElementById(search.id);
    next?.focus({ preventScroll:true });
    next?.setSelectionRange(search.selectionStart, search.selectionEnd);
  }
}

function renderSidebar() {
  const groups = [...new Set(nav.map((item) => item.group))];
  const pending = (state.overview?.approvals || 0) + state.tasks.filter(t=>t.status==='delivery_failed').length;
  const compact = document.body.classList.contains('sidebar-compact');
  const collapseLabel = compact ? tr('Expand navigation','展开导航') : tr('Collapse navigation','收起导航');
  document.querySelector('#sidebar').innerHTML = `
    <div class="brand-lockup">
      <div class="brand-mark">AH<span></span></div>
      <div><strong>Agent Hub</strong></div>
      <button class="icon-button sidebar-collapse" data-action="toggle-sidebar" title="${collapseLabel}" aria-label="${collapseLabel}">${icon('panel')}</button>
    </div>
    ${groups.map((group) => `<div class="nav-group"><div class="nav-caption">${group}</div>${nav.filter((item) => item.group === group).map((item) => `
      <button class="nav-item ${state.page === item.id ? 'active' : ''}" data-action="page" data-page="${item.id}" title="${item.label}" aria-label="${item.label}" ${state.page === item.id ? 'aria-current="page"' : ''}>
        ${icon(item.icon)}<span>${item.label}</span>${item.id === 'approvals' && pending ? `<b class="nav-badge">${pending}</b>` : ''}
      </button>`).join('')}</div>`).join('')}
    <div class="sidebar-spacer"></div>
    <div class="local-status" title="127.0.0.1"><span class="status-light"></span><div><strong>本地运行</strong><small>${tr('Data stays on this computer','数据留在本机')}</small></div></div>`;
}

function renderTopbar() {
  const project = selectedProject();
  const crumb = nav.find((item) => item.id === state.page)?.label || '总览';
  const githubState = state.github?.connected ? 'GitHub 已连接' : 'GitHub 未连接';
  document.querySelector('#topbar').innerHTML = `
    <div class="breadcrumbs"><span>工作区</span><span class="crumb-sep">/</span><strong>${crumb}</strong></div>
    <div class="topbar-right">
      ${project ? `<label class="top-project" title="${esc(project.name)}"><span class="status-light"></span><select id="project-switch" aria-label="切换项目" translate="no">${state.projects.map(p => `<option value="${esc(p.id)}" ${p.id === project.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : `<span class="top-project is-muted">${esc(githubState)}</span>`}
      <span class="runtime-chip"><span class="status-light"></span>本地运行</span>
      <button class="icon-button theme-toggle" data-action="theme" title="切换主题">${icon(state.theme === 'dark' ? 'sun' : 'moon')}</button>
      <button class="button button-secondary button-small language-toggle" data-action="language" title="切换语言" aria-label="切换语言">${state.language === 'zh-CN' ? 'EN' : 'ZH'}</button>
      <button class="button button-secondary button-small new-repo-button" data-action="new-github-project" title="${tr('New GitHub project','新建 GitHub 项目')}" aria-label="${tr('New GitHub project','新建 GitHub 项目')}">${icon('github')}<span>${tr('New GitHub project','新建 GitHub 项目')}</span></button>
      <button class="button button-primary button-small" data-action="new-task" aria-label="新建任务">${icon('plus')}<span>新建任务</span></button>
    </div>`;
}

function pageHeading(title, subtitle, right = '') {
  return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-actions">${right}</div></div>`;
}

function renderContent() {
  const content = document.querySelector('#content');
  const pages = {
    overview: renderOverview,
    projects: renderProjects,
    tasks: renderTasks,
    teams: renderTeams,
    github: renderGitHub,
    approvals: renderApprovals,
    activity: renderActivity,
    settings: renderSettings,
  };
  content.innerHTML = (pages[state.page] || renderOverview)();
  if (state.page === 'tasks') filterTasks();
  if (state.page === 'teams') filterAgents(state.agentSearch);
}

function renderOverview() {
  const overview = state.overview || { counts: {}, maxParallel: 2, usage: {} };
  const counts = overview.counts || {};
  const project = selectedProject();
  const projectTasks = state.tasks.filter(task => task.project_id === project?.id && !task.parent_id);
  const completed = projectTasks.filter(task => task.status === 'completed').length;
  const team = state.teams.find(item => item.id === project?.team_id);
  const finished = finishedTasks();
  const drafts = projectTasks.filter(task => task.status === 'draft').length;
  const attention = attentionItems(project);
  const warnings = [
    state.health?.tools?.agy && !state.health.tools.agy.available && state.health.tools.antigravity_desktop?.available
      ? ['Antigravity 桌面端已就绪，尚未检测到官方 `agy` CLI；目前可将任务 Worktree 交给 IDE 人工执行。', 'notice'] : null,
    state.health?.tools?.opencode?.model_status === 'database_error'
      ? ['OpenCode 模型列表读取失败：本机数据库缺少 session 表。Agent Hub 不会修改其数据库或凭据。', 'warning'] : null,
  ].filter(Boolean);
  if (!project) return `<section class="panel empty-panel">${emptyState('folder', '先连接一个本地 Git 仓库', 'Agent Hub 会为每个任务创建独立 Worktree，不会直接在你的主工作目录里修改。', '连接项目', 'new-project')}</section>`;
  return `
    <section class="project-bar">
      <div class="project-bar-main"><h1 translate="no">${esc(project.name)}</h1>
        <div class="project-bar-meta"><button class="focus-team" data-action="project-team"><span>${(team?.members || []).slice(0,6).map(m => `<span class="focus-brand" title="${esc(teamDisplayName(m))}">${brand(m.provider,m.name)}</span>`).join('')}</span>${esc(team?.name || '未绑定团队')}</button>
          <span class="project-progress"><progress max="${projectTasks.length || 1}" value="${completed}" aria-label="${tr('Completed tasks','已完成任务')}"></progress>${completed} / ${projectTasks.length} ${tr('done','完成')}</span></div></div>
      <div class="project-bar-actions">
        ${project.github_repo ? `<button class="button button-quiet button-small" data-action="${project.auto_delivery?'edit-project':'enable-delivery'}" data-id="${esc(project.id)}">${icon('github')}${project.auto_delivery ? tr('Auto delivery on','已开启自动交付') : tr('Enable auto delivery','开启自动交付')}</button>`:''}
        ${project.auto_pipeline ? `<button class="button button-quiet button-small" data-action="edit-project" data-id="${esc(project.id)}">${icon('check')}${project.auto_accept ? tr('Auto acceptance on','已开启自动验收') : tr('Auto acceptance off','自动验收未开启')}</button>` : ''}
        <button class="button button-quiet button-small" data-action="project-git" data-id="${esc(project.id)}">${icon('branch')}${tr('Project Git','项目 Git')}</button>
        <button class="button button-quiet button-small" data-action="edit-project" data-id="${esc(project.id)}">${icon('settings')}项目设置</button></div>
    </section>
    ${warnings.length ? `<div class="notice-stack">${warnings.map(([text, kind]) => `<div class="inline-notice ${kind}"><span>${kind === 'warning' ? '!' : 'i'}</span><div>${esc(text)}</div><button class="icon-button" data-action="page" data-page="settings">查看配置${icon('arrow')}</button></div>`).join('')}</div>` : ''}
    ${workSection(project, team, overview)}
    ${attention.length ? `<section class="work-section"><div class="section-bar"><h2>${tr('Needs you','需要你处理')}<span class="count-pill">${attention.length}</span></h2>${counts.awaiting_approval ? `<button class="text-button" data-action="page" data-page="approvals">查看审批 ${icon('arrow')}</button>` : ''}</div>
      <div class="panel attention-list">${attention.slice(0, 6).map(attentionRow).join('')}${attention.length > 6 ? `<button class="attention-more" data-action="all-tasks">${tr(`${attention.length - 6} more on the task board`,`任务流中还有 ${attention.length - 6} 项`)}</button>` : ''}</div></section>` : ''}
    <div class="dashboard-grid">
      <section class="panel task-panel"><div class="panel-heading"><h3>${tr('Recently finished','最近完成')}</h3><button class="text-button" data-action="all-tasks">${drafts ? tr(`All tasks · ${drafts} drafts`,`全部任务 · ${drafts} 个草稿`) : '全部任务'} ${icon('arrow')}</button></div>
        ${finished.length ? `<div class="finished-list">${finished.slice(0, 5).map(finishedRow).join('')}</div>` : state.tasks.length ? `<div class="quiet-line">${tr('Nothing is finished yet.','还没有完成的任务。')}</div>` : emptyState('layers', '任务流已经准备好', '添加项目后，新建任务或从 GitHub Issue 同步工作。', '新建任务', 'new-task')}
      </section>
      <section class="panel activity-panel"><div class="panel-heading"><h3>最近动态</h3><button class="text-button" data-action="page" data-page="activity">查看记录 ${icon('arrow')}</button></div>
        ${state.activity.length ? `<div class="activity-lines">${state.activity.slice(0, 5).map(activityLine).join('')}</div>` : `<div class="quiet-line">派遣、交接与审批都会记入本地审计记录。</div>`}
      </section>
    </div>`;
}

const ACTIVE = ['running', 'delivering', 'waiting_member', 'waiting_parts', 'queued'];
const QUIET_MINUTES = 5;
const minutesSince = iso => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));

// A rough duration for things that wait. Running work shows an exact clock.
function duration(iso) {
  const minutes = minutesSince(iso);
  if (minutes < 60) return tr(`${minutes} min`,`${minutes} 分钟`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr(`${hours} h ${minutes % 60} min`,`${hours} 小时 ${minutes % 60} 分`);
  return tr(`${Math.floor(hours / 24)} d ${hours % 24} h`,`${Math.floor(hours / 24)} 天 ${hours % 24} 小时`);
}

const ago = iso => minutesSince(iso) < 1 ? tr('just now','刚刚') : tr(`${duration(iso)} ago`,`${duration(iso)}前`);
const finishedTasks = () => state.tasks.filter(task => !task.parent_id && task.status === 'completed');

// Who works on what, the current project first. Idle members and other projects fold away.
function workSection(project, team, overview) {
  const active = state.tasks.filter(task => ACTIVE.includes(task.status) && !isBlocked(task))
    .sort((a, b) => ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status) || Date.parse(a.run_started_at || a.waiting_since || a.updated_at) - Date.parse(b.run_started_at || b.waiting_since || b.updated_at));
  const here = active.filter(task => task.project_id === project.id);
  const elsewhere = active.filter(task => task.project_id !== project.id);
  const count = (list, status) => list.filter(task => task.status === status).length;
  const busy = new Set(active.filter(task => ['running', 'queued', 'waiting_member'].includes(task.status)).map(task => task.agent_id));
  const own = new Set((team?.members || []).map(member => member.agent_id || member.id));
  const idle = state.agents.filter(agent => agent.enabled && !busy.has(agent.id)).sort((a, b) => own.has(b.id) - own.has(a.id));
  const last = finishedTasks()[0];
  const open = (name, otherwise = false) => (state.folds[name] ?? otherwise) ? 'open' : '';
  const summary = [[count(elsewhere, 'running'), tr('working','在工作')], [count(elsewhere, 'waiting_member'), tr('waiting for a member','等成员交稿')], [count(elsewhere, 'queued'), tr('queued','排队')]]
    .filter(([number]) => number).map(([number, label]) => `${number} ${label}`).join(' · ') || tr(`${elsewhere.length} in progress`,`${elsewhere.length} 项进行中`);
  return `<section class="work-section"><div class="section-bar"><h2>${tr('Who is working','谁在工作')}${count(active, 'running') ? `<span class="count-pill working">${count(active, 'running')}</span>` : ''}</h2>
      <span class="section-facts"><span>${tr('Running','运行')} <b>${count(active, 'running')} / ${overview.maxParallel}</b></span><span>${tr('Queued','排队')} <b>${count(active, 'queued')}</b></span><button class="fact-link" data-action="page" data-page="activity">${tr('Tokens today','今日 Token')} <b>${numberLabel(overview.usage?.total_tokens || 0)}</b></button></span></div>
    <div class="panel work-panel">
      ${here.map(task => task.status === 'running' ? workerRow(task) : waitingRow(task)).join('')}
      ${here.length ? '' : `<div class="quiet-line">${active.length ? tr('Nobody is working on this project right now.','这个项目现在没有人在工作。') : tr('Nobody is working right now.','现在没有人在工作。')}${last ? `${tr(' Last finished: ','上次完成：')}<button class="text-button" data-action="task-detail" data-id="${esc(last.id)}" translate="no">${esc(last.title)}</button> <small>${ago(last.updated_at)}</small>` : ''}</div>`}
      ${elsewhere.length ? `<details class="fold" data-fold="elsewhere" ${open('elsewhere', count(elsewhere, 'running') > 0)}><summary><span>${tr('Other projects','其他项目')}</span><small>${summary}</small></summary>
        ${elsewhere.map(task => task.status === 'running' ? workerRow(task) : waitingRow(task)).join('')}</details>` : ''}
      ${idle.length ? `<details class="fold" data-fold="idle" ${open('idle')}><summary><span>${tr(`Idle · ${idle.length}`,`空闲 ${idle.length} 人`)}</span><span class="idle-brands" aria-hidden="true">${idle.slice(0, 8).map(agent => brand(agent.provider, agent.name)).join('')}</span></summary>
        <div class="idle-names">${idle.map(agent => `<button class="idle-chip ${own.has(agent.id) ? '' : 'outside'}" data-action="edit-agent" data-id="${esc(agent.id)}" title="${esc(own.has(agent.id) ? '' : tr('Not in the team of this project','不在这个项目的团队里'))}">${brand(agent.provider,agent.name)}<span translate="no">${esc(agent.name)}</span>${agent.mode === 'manual' ? `<small>${tr('Manual','手动')}</small>` : ''}</button>`).join('')}</div></details>` : ''}
    </div></section>`;
}

const roleOf = task => task.check_pending && task.status === 'running' ? { name: tr('Automatic check','自动检查'), detail: '' }
  : { name: teamDisplayName({ name: task.agent_name }) || tr('Unassigned','待分配'), detail: [task.agent_role, task.active_model || tr('CLI default','CLI 默认模型')].filter(Boolean).join(' · ') };

// "Step 2 of 4 · Build", the same path that the task page shows.
function stepLabel(task) {
  const project = state.projects.find(item => item.id === task.project_id);
  const path = workflowStages(task, state.teams.find(item => item.id === project?.team_id));
  const at = path ? path.stages.indexOf(path.current) : -1;
  return at < 0 ? '' : tr(`Step ${at + 1} of ${path.stages.length}`,`第 ${at + 1} 步，共 ${path.stages.length} 步`);
}

function whereLabel(task) {
  const parent = task.parent_id && state.tasks.find(item => item.id === task.parent_id);
  return [parent && `${tr('Part of','属于')} ${parent.title}`, task.project_name, task.issue_number && `#${task.issue_number}`].filter(Boolean).join(' · ');
}

const quietText = iso => iso && minutesSince(iso) >= QUIET_MINUTES ? tr(`No new output for ${minutesSince(iso)} min`,`已 ${minutesSince(iso)} 分钟没有新输出`) : '';

function workerRow(task) {
  const { name, detail } = roleOf(task);
  const quiet = task.last_output_at || task.run_started_at || '';
  const step = stepLabel(task);
  return `<button class="worker-row" data-action="task-detail" data-id="${esc(task.id)}">
    <span class="worker-who"><span class="avatar">${task.check_pending ? icon('check') : brand(task.agent_provider, task.agent_name)}</span><span><strong translate="no">${esc(name)}</strong><small translate="no">${esc(detail)}</small></span></span>
    <span class="worker-what"><strong translate="no">${esc(task.parent_id ? partTitle(task) : task.title)}</strong>
      <span class="worker-step">${step ? `<b>${step}</b>` : ''}<span data-run-label="${esc(task.run_id || '')}">${esc(workLabel(task))}</span><span translate="no">${esc(whereLabel(task))}</span></span>
      <span class="worker-line" translate="no" data-run-line="${esc(task.run_id || '')}">${esc(task.last_line || tr('No output yet','还没有输出'))}</span></span>
    <span class="worker-time">${task.run_started_at ? `<time data-start="${esc(task.run_started_at)}">${elapsed(task.run_started_at)}</time>` : ''}<small class="worker-quiet" data-quiet="${esc(quiet)}" data-run-quiet="${esc(task.run_id || '')}">${quietText(quiet)}</small></span></button>`;
}

function waitingReason(task) {
  if (task.status === 'waiting_member') return [tr('Waiting for the hand-in','等待交稿'), minutesSince(task.waiting_since || task.updated_at) && tr(`for ${duration(task.waiting_since || task.updated_at)}`,`已等 ${duration(task.waiting_since || task.updated_at)}`)].filter(Boolean).join(' · ');
  if (task.status === 'waiting_parts') {
    const parts = partsOf(task.id).filter(part => part.wave === task.wave);
    return tr(`Waiting for its parts · ${parts.filter(part => part.status === 'completed').length} of ${parts.length} done`,`等待分工完成 · ${parts.filter(part => part.status === 'completed').length} / ${parts.length}`);
  }
  if (task.status === 'delivering') return deliveryLabels()[task.delivery_state] || tr('Delivering','交付中');
  if (Date.parse(task.retry_at) > Date.now()) return tr(`Tries again at ${clock(task.retry_at)}`,`${clock(task.retry_at)} 自动重试`);
  const running = state.tasks.filter(item => item.status === 'running').length;
  return running >= (state.overview?.maxParallel || 1) ? tr('Queued · waiting for a free place','排队中 · 等待空位') : tr('Queued · starts next','排队中 · 即将开始');
}
const clock = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function waitingRow(task) {
  const hub = ['delivering', 'waiting_parts'].includes(task.status);
  const step = stepLabel(task);
  return `<div class="waiting-row ${task.status}"><button class="waiting-main" data-action="task-detail" data-id="${esc(task.id)}"><span class="avatar avatar-small">${hub ? icon(task.status === 'delivering' ? 'branch' : 'layers') : brand(task.agent_provider, task.agent_name)}</span>
    <span class="waiting-who" translate="no">${esc(hub ? 'Agent Hub' : roleOf(task).name)}</span><span class="waiting-title" translate="no">${esc(task.parent_id ? partTitle(task) : task.title)}</span>
    <span class="waiting-why">${step ? `${step} · ` : ''}${waitingReason(task)}</span></button>
    ${task.status === 'waiting_member' ? `<button class="button button-secondary button-small" data-action="task-detail" data-id="${esc(task.id)}">${tr('Hand in','交稿')}</button>` : ''}</div>`;
}

function finishedRow(task) {
  const approval = state.approvals.find(item => item.task_id === task.id && item.status === 'approved' && item.decided_by);
  return `<button class="finished-row" data-action="task-detail" data-id="${esc(task.id)}">${icon('check')}<span translate="no">${esc(task.title)}</span><small>${approval ? tr(`accepted by ${esc(decider(approval))}`,`${esc(decider(approval))} 验收`) : ''}</small><time>${dayLabel(task.updated_at)}</time></button>`;
}

// Events about a whole project start with its name, so translate what follows.
const eventDetail = event => (event.detail || '').replace(/^(.+?: )?([\s\S]*)$/, (_, name = '', text) => event.type === 'github_sync_failed' ? name + translateText(text) : name + text);

const activityLine = event => `<button class="activity-line" data-action="${event.task_id ? 'task-detail' : 'page'}" ${event.task_id ? `data-id="${esc(event.task_id)}"` : 'data-page="activity"'}><strong>${esc(eventLabel(event.type))}</strong><span translate="no">${esc(event.task_title || eventDetail(event))}</span><time>${dayLabel(event.created_at)}</time></button>`;

const partsOf = (id) => state.tasks.filter(task => task.parent_id === id)
  .sort((a,b) => a.wave - b.wave || Date.parse(a.created_at) - Date.parse(b.created_at));

// Parts are titled "parent · part". Drop the prefix wherever the parent is already shown.
function partTitle(task) {
  const prefix = `${state.tasks.find(item => item.id === task.parent_id)?.title} · `;
  return task.title.startsWith(prefix) ? task.title.slice(prefix.length) : task.title;
}

const canRetry = (task) => {
  const agent = agentById(task.agent_id);
  return ['failed','paused'].includes(task.status) && agent?.enabled && agent.mode === 'cli';
};

function attentionItems(project) {
  const order = ['awaiting_approval','failed','delivery_failed','changes_requested','awaiting_review'];
  const blocked = state.tasks.filter(isBlocked);
  const covered = new Set(blocked.map(task => task.id));
  const first = task => Number(task.project_id !== project?.id);
  return [...blocked, ...state.tasks.filter(task => order.includes(task.status) && !(task.status === 'failed' && covered.has(task.parent_id)))
    .sort((a,b) => order.indexOf(a.status) - order.indexOf(b.status))].sort((a, b) => first(a) - first(b));
}

const stopReasons = () => ({
  owner_check: tr('A check that only you can do is open.','有一项只能由你来做的实机验收。'),
  no_reviewer: tr('No independent reviewer is available, so the decision is yours.','没有未参与这项工作的审核人，需要你来决定。'),
  reviewers_disagree: tr('The reviewers disagree about the same files.','审核人对同一份成果的结论不一致。'),
  review_rejected: tr('The review asked for changes, and no automatic revision is left.','审核要求修改，自动返工次数已用完。'),
  check_failed: tr('The check still fails, and no automatic revision is left.','检查仍未通过，自动返工次数已用完。'),
});

// Why a task stands still, in one line.
function attentionReason(task) {
  if (isBlocked(task)) return tr(`${task.failed_parts} parts failed.`,`${task.failed_parts} 个分工任务失败。`);
  if (task.status === 'delivery_failed') return translateText(task.delivery_error);
  const reason = stopReasons()[task.stop_reason] || '';
  if (task.status === 'awaiting_approval' && task.owner_check && task.owner_steps) return `${tr('Do this: ','请你做：')}${task.owner_steps}`;
  if (reason) return reason;
  if (task.status === 'awaiting_approval') return tr('Reviewed. Waiting for your decision.','已审核，等你决定。');
  if (task.status === 'awaiting_review') return tr('Work is in. Choose who reviews it.','成果已交回，请选择审核人。');
  return translateText(task.problem || '') || tr('No reason was recorded. Open the task for its log.','没有记录原因，请打开任务查看日志。');
}

function attentionRow(task) {
  const [status, tone] = taskStatus(task);
  const action = isBlocked(task) ? ['task-detail', tr('Handle','去处理')] : task.status === 'awaiting_approval' ? ['page', task.owner_check ? tr('Record','去记录') : tr('Review','去验收')]
    : task.status === 'delivery_failed' ? ['retry-delivery', tr('Retry delivery','重试交付')]
      : canRetry(task) ? ['run-task', tr('Retry','重试')] : ['task-detail', tr('Open','查看')];
  const reason = attentionReason(task);
  return `<div class="attention-row"><button class="attention-main" data-action="task-detail" data-id="${esc(task.id)}"><span class="avatar avatar-small">${brand(task.agent_provider, task.agent_name)}</span>
      <span><strong translate="no">${esc(task.title)}</strong><span class="attention-why" title="${esc(reason)}" translate="no">${esc(reason)}</span><small translate="no">${esc(task.project_name)} · ${esc(teamDisplayName({name:task.agent_name}) || tr('Unassigned','待分配'))} · ${ago(task.updated_at)}</small></span><span class="status-badge ${tone}"><i></i>${status}</span></button>
    <button class="button button-secondary button-small" data-action="${action[0]}" ${action[0] === 'page' ? 'data-page="approvals"' : `data-id="${esc(task.id)}"`}>${action[1]}</button></div>`;
}

function emptyState(glyph, title, text, actionLabel = '', action = '') {
  return `<div class="empty-state"><div class="empty-icon">${icon(glyph)}</div><strong>${title}</strong><p>${text}</p>${actionLabel ? `<button class="button button-secondary button-small" data-action="${action}">${icon('plus')}${actionLabel}</button>` : ''}</div>`;
}

function taskRow(task) {
  const [status, tone] = taskStatus(task);
  return `<button class="task-row" data-action="task-detail" data-id="${esc(task.id)}"><span class="task-priority ${esc(task.priority || 'normal')}"></span><span class="task-main"><strong>${esc(task.title)}</strong><small>${esc(task.project_name)}${task.issue_number ? ` <b>·</b> #${task.issue_number}` : ''}</small></span><span class="task-owner"><span class="avatar avatar-small">${brand(task.agent_provider, task.agent_name)}</span><span>${esc(teamDisplayName({name:task.agent_name}) || '待分配')}</span></span><span class="status-badge ${tone}"><i></i>${status}</span><span class="row-time">${dateLabel(task.updated_at)}</span>${icon('arrow', 'row-chevron')}</button>`;
}

const workOrder = ['running','waiting_parts','queued','waiting_member','changes_requested','paused','failed','awaiting_approval','awaiting_review'];
function agentWork(agent) {
  return state.tasks.filter(task=>task.agent_id===agent.id && workOrder.includes(task.status))
    .sort((a,b)=>workOrder.indexOf(a.status)-workOrder.indexOf(b.status));
}
function elapsed(iso) {
  const seconds = Math.max(0,Math.floor((Date.now()-Date.parse(iso))/1000));
  const pad = value => String(value).padStart(2,'0');
  const hours = Math.floor(seconds/3600);
  return `${hours ? `${hours}:${pad(Math.floor(seconds/60)%60)}` : Math.floor(seconds/60)}:${pad(seconds%60)}`;
}
function workLabel(task) {
  const labels = { reading:tr('Reading files','读取文件'), editing:tr('Editing files','编辑文件'), command:tr('Running a command','执行命令'), responding:tr('Writing a reply','生成回复'), working:tr('Working','处理中') };
  const stage = stageNames[task.active_stage];
  return [stage && translateText(stage),labels[task.activity]].filter(Boolean).join(' · ') || labels.working;
}
function agentMini(agent, compact = false) {
  const assignments = agentWork(agent);
  const active = assignments.filter(t=>['running','queued'].includes(t.status));
  const waiting = assignments[0];
  const last = state.tasks.find(t=>t.agent_id===agent.id && t.status==='completed');
  const rows = active.length ? active : [waiting || null];
  return rows.map(task => {
    const run = task?.status==='running';
    const link = task || last;
    const status = task ? translateText(taskStatus(task)[0]) : !agent.enabled ? translateText('已停用') : agent.mode==='manual' ? tr('Manual','手动') : tr('Idle','空闲');
    const where = task ? `${task.project_name} · ${task.issue_number ? `#${task.issue_number} ` : ''}${task.title}`
      : last ? `${tr('Last completed','上次完成')} · ${last.title}` : tr('No active task','暂无执行中任务');
    return `<button class="agent-mini work-row ${run ? 'is-running' : ''}" data-action="${link?'task-detail':'edit-agent'}" data-id="${esc(link?.id || agent.id)}">
      ${compact ? '' : `<span class="avatar">${brand(agent.provider,agent.name)}</span>`}<span class="agent-mini-copy">
      <span class="work-title"><strong ${compact && run ? `data-run-label="${esc(task.run_id)}"` : ''}>${esc(compact ? (run ? workLabel(task) : tr('Activity','工作状态')) : teamDisplayName(agent))}</strong><span class="work-status ${task?.status || ''}"><i></i>${esc(status)}</span></span>
      <small title="${esc(where)}" translate="no">${esc(where)}</small>
      ${active.length ? `<span class="work-meta">${!compact ? `<span data-run-label="${esc(task.run_id || '')}">${esc(workLabel(task))}</span>` : ''}<span translate="no">${esc(task.active_model || 'CLI default')}</span>${run && task.run_started_at ? `<time data-start="${esc(task.run_started_at)}">${elapsed(task.run_started_at)}</time>`:''}</span>` : ''}</span></button>`;
  }).join('');
}

function readableRunLog(output = '') {
  if (!output) return '尚无 CLI 输出。启动任务后，stdout / stderr 会实时写入此处。';
  const entries = [];
  for (const line of output.split(/\r?\n/)) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'text' && event.part?.text?.trim()) entries.push(event.part.text.trim());
    if (event.type === 'result' && typeof event.result === 'string') entries.push(event.result);
    if (event.type === 'error') entries.push(event.error?.data?.message || event.message || 'CLI error');
    if (event.type !== 'item.completed') continue;
    const item = event.item || {};
    if (item.type === 'agent_message' && item.text) {
      entries.push(item.text.trim());
      continue;
    }
    if (item.type === 'command_execution') {
      const command = String(item.command || '').replace(/\s+/g, ' ').trim();
      const raw = String(item.aggregated_output || '').trim();
      const preview = raw.length > 1400 ? `${raw.slice(0, 650)}\n… 已折叠 ${numberLabel(raw.length - 1150)} 个字符 …\n${raw.slice(-500)}` : raw;
      entries.push(`[${item.exit_code === 0 ? '完成' : `退出码 ${item.exit_code ?? '—'}`}] ${command.slice(0, 240)}${preview ? `\n${preview}` : ''}`);
    }
  }
  if (!entries.length) return output.length > 16_000 ? `… 已折叠较早的 CLI 输出 …\n${output.slice(-16_000)}` : output;
  const text = entries.slice(-12).join('\n\n');
  return text.length > 16_000 ? `… 已折叠较早的 CLI 输出 …\n${text.slice(-16_000)}` : text;
}

function renderProjects() {
  const projects = state.projects;
  return `${pageHeading('项目空间', '每个项目拥有独立仓库配置、GitHub 同步策略、Agent Team 和隔离执行目录。', `<button class="button button-primary" data-action="new-project">${icon('plus')}连接项目</button>`)}
    ${projects.length ? `<section class="project-grid">${projects.map((project) => `<article class="project-card"><div class="project-card-top"><span class="project-symbol">${icon('folder')}</span><button class="icon-button" data-action="edit-project" data-id="${esc(project.id)}">${icon('dots')}</button></div><h3>${esc(project.name)}</h3><div class="project-path">${esc(project.path)}</div><div class="project-repo">${project.github_repo ? `${icon('github')}<span>${esc(project.github_repo)}</span>` : `<span class="text-muted">尚未配置 GitHub 仓库</span>`}</div><div class="project-stats"><span><b>${project.task_count || 0}</b> 个任务</span><span><b>${project.running_count || 0}</b> 运行中</span><span><b>${project.pending_count || 0}</b> 待处理</span></div><div class="project-card-footer"><span class="tiny-status">${icon('users')}${esc(project.team_name || '未绑定团队')} · ${esc(project.base_ref)}</span><button class="button button-quiet button-small" data-action="select-project" data-id="${esc(project.id)}">打开项目${icon('arrow')}</button></div></article>`).join('')}</section>` : `<section class="panel empty-panel">${emptyState('folder', '先连接一个本地 Git 仓库', 'Agent Hub 会为每个任务创建独立 Worktree，不会直接在你的主工作目录里修改。', '连接项目', 'new-project')}</section>`}`;
}

function renderTasks() {
  return `${pageHeading('任务流', tr('Search by issue number, title, project or agent.', '按 Issue 编号、标题、项目或成员搜索。'), '')}
    <div class="filter-strip"><label class="search-field">${icon('search')}<input type="search" id="task-search" value="${esc(state.taskSearch)}" placeholder="搜索任务、项目或 Agent…" /></label><select id="task-project-filter" class="select-control" aria-label="项目"><option value="">全部项目</option>${state.projects.map((project) => `<option value="${esc(project.id)}" ${state.filterProjectId === project.id ? 'selected' : ''}>${esc(project.name)}</option>`).join('')}</select><span class="filter-count"></span></div>
    <div class="kanban-board"></div>`;
}

function filterTasks() {
  const columns = [
    ['待处理', ['draft', 'queued', 'failed', 'paused','delivery_failed']],
    ['正在执行', ['running','waiting_parts','waiting_member','delivering']],
    ['待审核 / 审批', ['awaiting_review', 'awaiting_approval', 'changes_requested']],
    ['已交付', ['completed', 'cancelled']],
  ];
  const projectId = state.filterProjectId;
  const term = state.taskSearch.trim().toLowerCase();
  const tasks = state.tasks.filter(task => (!projectId || task.project_id === projectId) && (!term || (/^#\d+$/.test(term)
    ? term === `#${task.issue_number}`
    : `${task.title} ${task.description || ''} ${task.project_name} ${task.agent_name || ''} ${task.agent_provider || ''} ${translateText(taskStatus(task)[0])}`.toLowerCase().includes(term))));
  document.querySelector('.filter-count').textContent = translateText(`${tasks.filter(task => !tasks.some(item => item.id === task.parent_id)).length} 项任务`);
  const board = document.querySelector('.kanban-board');
  const shown = new Set(tasks.map(task => task.id));
  const cards = tasks.filter(task => !shown.has(task.parent_id));
  const rank = (task) => isBlocked(task) || ['failed','delivery_failed','changes_requested'].includes(task.status) ? 0 : 1;
  board.innerHTML = columns.map(([title, statuses]) => {
      const items = cards.filter((task) => statuses.includes(task.status)).sort((a,b) => rank(a) - rank(b));
      return `<section class="kanban-column"><div class="kanban-heading"><h3>${title}</h3><span>${items.length}</span><i class="column-dot dot-${title === '正在执行' ? 'green' : title.includes('审核') ? 'purple' : title === '已交付' ? 'blue' : 'gray'}"></i></div><div class="kanban-cards">${items.length ? items.map(taskCard).join('') : `<div class="column-empty">暂无任务</div>`}</div></section>`;
    }).join('');
  translateDom(board);
}

function taskCard(task) {
  const [label, tone] = taskStatus(task);
  const run = task.status === 'running';
  const parts = partsOf(task.id);
  const done = parts.filter(part => part.status === 'completed').length;
  return `<article class="kanban-card priority-${esc(task.priority || 'normal')} ${run ? 'is-running' : ''}"><button class="card-open" data-action="task-detail" data-id="${esc(task.id)}">
      <span class="task-card-tags"><span class="status-badge ${tone}"><i></i>${label}</span>${['high','urgent'].includes(task.priority) ? `<span class="priority-tag">${task.priority === 'urgent' ? '紧急' : tr('High','高优先级')}</span>` : ''}${run && task.run_started_at ? `<time data-start="${esc(task.run_started_at)}">${elapsed(task.run_started_at)}</time>` : ''}</span>
      <strong translate="no">${esc(task.title)}</strong>
      ${task.description && !parts.length ? `<span class="card-description" translate="no">${esc(task.description.slice(0, 135))}</span>` : ''}
      <span class="kanban-card-footer"><span class="avatar avatar-small">${brand(task.agent_provider, task.agent_name)}</span><span class="card-owner">${esc(teamDisplayName({name:task.agent_name}) || '待分配')}</span><span class="card-context" translate="no">${task.issue_number ? `#${task.issue_number}` : esc(task.project_name)}</span></span></button>
    ${parts.length ? `<div class="card-parts"><div class="card-parts-head"><span>${tr('Parts','子任务')}</span><span>${done} / ${parts.length}</span></div>${parts.map(part => {
      const [partLabel, partTone] = getStatus(part.status);
      return `<button class="card-part" data-action="task-detail" data-id="${esc(part.id)}" title="${esc(partTitle(part))}"><span class="part-brand">${brand(part.agent_provider, part.agent_name)}</span><span translate="no">${esc(partTitle(part))}</span><small class="part-status ${partTone}">${partLabel}</small></button>`;
    }).join('')}</div>` : ''}</article>`;
}

function partsSection(task) {
  const parts = partsOf(task.id);
  if (!parts.length) return '';
  const waves = [...new Set(parts.map(part => part.wave))];
  return `<div class="detail-section-title"><strong>${tr('Parts','子任务')}</strong><span>${parts.filter(part => part.status === 'completed').length} / ${parts.length} ${tr('done','完成')}</span></div>
    ${isBlocked(task) ? `<div class="delivery-note blocked">${icon('activity')}<span>${tr('Retry or cancel each failed part. The task waits until you do.','请重试或取消失败的子任务，主任务会一直等你处理。')}</span></div>` : ''}
    ${waves.map(wave => `${waves.length > 1 ? `<div class="wave-label">${tr(`Wave ${wave}`,`第 ${wave} 批`)}</div>` : ''}<div class="part-list">${parts.filter(part => part.wave === wave).map(part => {
      const [label, tone] = getStatus(part.status);
      let files = [];
      try { files = JSON.parse(part.part_files || '[]'); } catch { /* keep the row without paths */ }
      return `<div class="part-row"><button class="part-open" data-action="task-detail" data-id="${esc(part.id)}"><span class="avatar avatar-small">${brand(part.agent_provider, part.agent_name)}</span>
        <span><strong translate="no">${esc(partTitle(part))}</strong><small translate="no">${esc([teamDisplayName({name:part.agent_name || ''}), ...files].filter(Boolean).join(' · '))}</small></span><span class="status-badge ${tone}"><i></i>${label}</span></button>
        ${canRetry(part) ? `<button class="button button-secondary button-small" data-action="run-task" data-id="${esc(part.id)}">${tr('Retry','重试')}</button><button class="button button-quiet button-small danger-text" data-action="cancel-task" data-id="${esc(part.id)}">取消</button>` : ''}</div>`;
    }).join('')}</div>`).join('')}`;
}

function teamLead(id, dispatcher = false) {
  const agent = agentById(id);
  return `<div class="team-lead-person">
    <span class="role-capsule ${dispatcher ? 'dispatcher-capsule' : 'orchestrator-capsule'}">${dispatcher ? tr('Dispatcher','派遣') : tr('Lead','主控')}</span>
    <span class="avatar">${brand(agent?.provider, agent?.name)}</span>
    <span><strong title="${esc(agent?.name || '')}">${esc(agent ? teamDisplayName(agent) : '未指定')}</strong><small>${dispatcher ? '分类、派遣与状态摘要' : '负责规划、拆解与验收'}</small></span>
  </div>`;
}

function memberChip(member) {
  const write = JSON.parse(member.permissions_json || '[]').includes('repo:write');
  return `<span class="member-chip"><span class="avatar avatar-small">${brand(member.provider, member.name)}</span>
    <span><b title="${esc(member.name)}">${esc(teamDisplayName(member))}</b><small>${esc(member.role)}</small></span>
    <i class="permission-dot ${write ? 'write' : 'read'}" title="${write ? '仓库可写' : '只读'}"></i></span>`;
}

// Built-in names can include a default role that differs from this team's assignment.
function teamDisplayName(member) {
  const defaults = { 'Grok Build · Worker': 'Grok Build', 'Codex · Builder': 'Codex', 'OpenCode · Dispatcher': 'OpenCode',
    'WorkBuddy · CodeBuddy Worker': 'WorkBuddy / CodeBuddy', 'Antigravity · Orchestrator': 'Antigravity' };
  return Object.hasOwn(defaults, member.name) ? defaults[member.name] : member.name;
}

function workflowReady(team) {
  if (!team) return false;
  const agents=team.members.filter(m=>m.enabled && m.mode==='cli');
  return agents.some(m=>m.agent_id===team.orchestrator_agent_id) && team.members.some(m=>m.enabled && (m.mode==='cli' || m.intake) && m.agent_id!==team.orchestrator_agent_id && ['Worker','Developer'].includes(m.role) && JSON.parse(m.permissions_json).includes('repo:write')) && agents.some(m=>['Reviewer','QA'].includes(m.role));
}

function teamLabel(team) {
  const duplicates = state.teams.filter(t=>t.name===team.name);
  if (duplicates.length < 2) return team.name;
  const sameCount = duplicates.filter(t=>t.member_count===team.member_count).length > 1;
  return `${team.name} · ${team.member_count} ${tr('members','人')}${sameCount ? ` · ${team.id.slice(0,5)}` : ''}`;
}

function leadershipCount(count, leaderIds) {
  const leaders = new Set(leaderIds.filter(Boolean)).size;
  return tr(`${count} ${count===1?'member':'members'} total · includes ${leaders} ${leaders===1?'leader':'leaders'}`, `共 ${count} 名成员，含 ${leaders} 名负责人`);
}

function renderTeams() {
  const right = `<button class="button button-secondary button-small" data-action="new-agent">${icon('plus')}添加 Agent</button><button class="button button-primary button-small" data-action="new-team">${icon('plus')}创建 Team</button>`;
  const activeTeam = state.teams.find((team) => team.id === state.selectedTeamId) || state.teams[0];
  const activeMembers = new Map((activeTeam?.members || []).map((member) => [member.agent_id, member]));
  const agentTerm = state.agentSearch.trim().toLowerCase();
  const roster = state.agents.map(agent => ({ ...agent, ...activeMembers.get(agent.id) }))
    .sort((a, b) => Number(activeMembers.has(b.id)) - Number(activeMembers.has(a.id)));
  const readyAgents = (activeTeam?.members || []).filter((agent) => {
    const runtime = runtimeForAgent(agent);
    return runtime?.available && runtime.authenticated !== false && agent.enabled && agent.mode !== 'manual'
      && !(agent.provider === 'opencode' && runtime.model_status !== 'available');
  }).length;
  return `${pageHeading('Agent 团队', '每个项目可以绑定独立团队；为主控、Dispatcher 与执行成员分别选择 Provider、模型和仓库权限。', right)}
    <section class="team-selector-bar"><div><strong>${esc(activeTeam?.name || '尚未创建团队')}</strong><small>${esc(activeTeam?.description || '新建团队并选择成员、主控与 Dispatcher。')}</small></div><select id="team-selector" class="select-control" ${state.teams.length ? '' : 'disabled'}>${state.teams.map((team) => `<option value="${esc(team.id)}" ${team.id === state.selectedTeamId ? 'selected' : ''}>${esc(teamLabel(team))}</option>`).join('') || '<option value="">尚未选择团队</option>'}</select><button class="button button-secondary button-small" data-action="edit-team" data-id="${esc(activeTeam?.id || '')}" ${activeTeam ? '' : 'disabled'}>编辑团队</button></section>
    <section class="team-overview-strip"><div><span class="team-overview-icon tone-blue">${icon('users')}</span><span><small>团队人数</small><strong>${activeTeam?.members.length || 0}</strong></span></div><div><span class="team-overview-icon tone-green">${icon('activity')}</span><span><small>可运行 Agent</small><strong>${readyAgents}</strong></span></div><div><span class="team-overview-icon tone-purple">${icon('layers')}</span><span><small>已配置 Agent</small><strong>${state.agents.length}</strong></span></div></section>
    ${activeTeam ? `<section class="team-structure"><div class="team-structure-heading"><div><strong>编排与任务分派</strong></div><span class="member-strip-label">${leadershipCount(activeTeam.members.length,[activeTeam.orchestrator_agent_id,activeTeam.dispatcher_agent_id])}</span></div>
      <div class="team-lead">${teamLead(activeTeam.orchestrator_agent_id)}<span class="team-connector">↔</span>${teamLead(activeTeam.dispatcher_agent_id, true)}</div>
      <div class="team-members-strip"><span class="member-strip-label">${tr('Members','团队成员')} · ${activeTeam.members.length}</span>${activeTeam.members.map(memberChip).join('')}</div></section>` : `<section class="panel empty-panel">${emptyState('users', '尚未创建团队', '新建一个 Team，设置 Orchestrator 和成员，然后将项目连接到该团队。', '创建团队', 'new-team')}</section>`}
    <div class="agent-roster-heading"><div><h2>Agent 目录</h2><p>配置 CLI 连接、模型、角色与工作区权限。</p></div></div>
    <div class="agent-directory-controls"><label class="search-field">${icon('search')}<input id="agent-search" value="${esc(state.agentSearch)}" placeholder="搜索 Agent、Provider 或角色" /></label><span class="count-pill" id="agent-roster-count">${agentTerm ? `显示 ${roster.length} 个匹配结果` : `${state.agents.length} 个 Agent`}</span></div>
    <section class="team-grid">${roster.length ? roster.map((agent) => {
      const runtime = runtimeForAgent(agent);
      const ready = runtime?.available && runtime.authenticated !== false && agent.enabled && agent.mode !== 'manual' && !(agent.provider === 'opencode' && runtime.model_status === 'database_error');
      const status = !agent.enabled ? '已停用' : ready ? (runtime?.version || 'CLI 已接入') : agent.mode === 'manual' ? manualLabel(agent) : runtime?.version_error ? '登录 / CLI 检查' : '未检测到 CLI';
      const web = agent.provider === 'gemini-web';
      const model = web ? '在网页中选择' : agent.model || 'CLI 默认模型';
      return `<article class="agent-card"><div class="agent-card-head"><span class="avatar avatar-large">${brand(agent.provider, agent.name)}</span>
        <div class="agent-card-meta"><span class="provider-label ${providerClass(agent.provider)}">${esc(web ? 'Gemini Web' : agent.provider)}</span><strong title="${esc(agent.name)}">${esc(teamDisplayName(agent))}</strong><small>${esc(agent.role)}</small></div>
        <button class="icon-button" data-action="edit-agent" data-id="${esc(agent.id)}" aria-label="配置 ${esc(agent.name)}" title="配置 Agent">${icon('dots')}</button></div>
        ${web ? '<p class="agent-role-copy">仅支持手动转发。打开任务详情，复制说明到 Gemini Web，再粘贴回复。</p>' : ''}
        <div class="card-activity">${agentMini(agent,true)}</div>
        <div class="agent-config-line"><span>${icon('spark')}${agent.model_override ? '团队模型' : '模型'}</span><strong title="${esc(model)}">${esc(model)}</strong></div>
        ${agent.fallback_model && !agent.model_override ? `<div class="agent-config-line"><span>备用模型</span><strong title="${esc(agent.fallback_model)}">${esc(agent.fallback_model)}</strong></div>` : ''}
        <div class="agent-card-foot"><span class="agent-availability ${ready ? 'ready' : 'unavailable'}"><i></i>${web && agent.enabled ? '需要手动转发' : esc(status)}</span><span class="agent-team-badge ${activeMembers.has(agent.id) ? 'in-team' : ''}">${activeMembers.has(agent.id) ? '团队成员' : '非团队成员'}</span></div>
        <div class="card-config-actions"><button class="agent-config-button" data-action="edit-agent" data-id="${esc(agent.id)}">配置 Agent ${icon('arrow')}</button>${agent.mode==='cli' && activeTeam ? `<button class="text-button" data-action="duplicate-agent" data-id="${esc(agent.id)}">${icon('plus')}${tr('Duplicate','复制成员')}</button>`:''}</div></article>`;
    }).join('') : `<div class="panel empty-panel roster-empty">${emptyState('search', '没有匹配的 Agent', '尝试其他名称、Provider 或角色。')}</div>`}</section>`;
}

function filterAgents(term) {
  let visible = 0;
  for (const card of document.querySelectorAll('.agent-card')) {
    card.hidden = !card.querySelector('.agent-card-meta').textContent.toLowerCase().includes(term)
      && !card.querySelector('.agent-config-line').textContent.toLowerCase().includes(term);
    if (!card.hidden) visible++;
  }
  const count = document.querySelector('#agent-roster-count');
  if (count) count.textContent = translateText(term ? `显示 ${visible} 个匹配结果` : `${state.agents.length} 个 Agent`);
}

function renderGitHub() {
  const project = selectedProject();
  const issueTasks = state.tasks.filter((task) => task.source === 'github' && !task.issue_closed && (!project || task.project_id === project.id));
  const syncButton = `${project ? `<button class="button button-secondary button-small" data-action="project-git" data-id="${esc(project.id)}">${icon('branch')}${tr('Project Git','项目 Git')}</button>` : ''}<button class="button button-primary button-small" data-action="sync-github" ${project?.github_repo ? '' : 'disabled'}>${icon('refresh')}同步 Issues</button>`;
  return `${pageHeading('GitHub 工作台', project?.auto_delivery ? tr('Automatic delivery is on. Approve a reviewed PR here to merge and close its issue.', '已开启自动交付，验收通过后合并 PR 并关闭关联 Issue。') : tr('Sync issues and track pull requests. Enable automatic delivery in repository settings.', '同步 Issue 并跟踪 PR，可在仓库设置中开启自动交付。'), syncButton)}
    <div class="github-connect-card"><div class="github-badge">${icon('github')}</div><div class="github-connect-copy"><strong>${esc(project?.github_repo || '还没有连接 GitHub 仓库')}</strong><p>${project?.github_repo ? '由 GitHub CLI 使用本机现有登录状态；Agent Hub 不读取 GitHub Token。' : '先连接一个本地 Git 项目，再填写 GitHub owner/repo。'}</p></div><span class="connection-state ${state.github?.connected ? 'connected' : 'disconnected'}"><i class="status-light"></i>${state.github?.connected ? 'gh 已登录' : '等待 gh auth login'}</span><button class="button button-secondary button-small" data-action="${project ? 'edit-project' : 'new-project'}" ${project ? `data-id="${esc(project.id)}"` : ''}>${project ? '仓库设置' : '连接仓库'}</button></div>
    <div class="github-grid"><section class="panel"><div class="panel-heading"><div><h3>开放 Issues</h3></div><span class="count-pill">${issueTasks.length}</span></div>${issueTasks.length ? `<div class="task-list">${issueTasks.map(taskRow).join('')}</div>` : emptyState('github', 'Issue 收件箱为空', project?.github_repo ? '同步当前仓库的开放 Issue，任务会按仓库映射去重。' : '项目连接后可以从这里导入开放 Issue。')}</section>
      <section class="panel"><div class="panel-heading"><div><h3>Pull Requests</h3></div><button class="icon-button" data-action="load-pulls" ${project?.github_repo ? '' : 'disabled'}>${icon('refresh')}</button></div>${state.pulls.length ? `<div class="pull-list">${state.pulls.map((pull) => `<a class="pull-row" href="${esc(pull.url)}" target="_blank" rel="noreferrer"><span class="pull-state ${String(pull.state).toLowerCase()}">${esc(pull.state)}</span><span><strong>#${pull.number} ${esc(pull.title)}</strong><small>${esc(pull.headRefName)} · 更新于 ${fullDate(pull.updatedAt)}</small></span>${icon('external')}</a>`).join('')}</div>` : emptyState('layers', 'PR 列表待载入', '刷新后查看已连接仓库中的 PR。')}</section></div>
    <div class="sync-footnote"><span class="tiny-status"><span class="status-light"></span>自动同步 ${project?.auto_sync ? '已开启 · 每 60 秒' : '当前关闭'}</span><span>${tr('Connected through GitHub CLI','通过 GitHub CLI 连接')}</span></div>`;
}

const evidenceOf = approval => { try { return JSON.parse(approval?.evidence || '{}'); } catch { return {}; } };
const decider = approval => approval.decided_by === 'Human Owner' ? tr('you','你') : teamDisplayName({ name: approval.decided_by });

// Who wrote the work, who checked it and what the decision rests on.
function evidenceText(approval) {
  const { authors = [], reviews = [], check, files } = evidenceOf(approval);
  const names = list => [...new Set(list)].map(name => teamDisplayName({ name })).join(tr(', ','、'));
  const verdict = review => `${teamDisplayName(review)} ${review.verdict === 'PASS' ? tr('passed it','通过') : tr('asked for changes','要求修改')}`;
  return [authors.length && `${tr('Written by','执行：')}${tr(' ','')}${names(authors)}`, reviews.length && `${tr('Reviewed: ','审核：')}${reviews.map(verdict).join(tr(', ','、'))}`,
    check && (check.passed ? tr('Check passed','自动检查通过') : tr('Check failed','自动检查未通过')), files && tr(`${files} files changed`,`改动 ${files} 个文件`)].filter(Boolean).join(' · ');
}

// The page already shows these lines on their own, so leave them out of the report.
const reportText = approval => evidenceOf(approval).reviews ? (approval.body || '').split('\n').filter(line => !/^[\s*_`]*(OWNER CHECK|COMMIT|VERDICT) ?[:：]/i.test(line)).join('\n').trim() : approval.body || '';

function ownerSteps(item) {
  if (!item.owner_check) return '';
  const lines = text => esc(text).replace(/\n/g, '<br>');
  return `<div class="owner-steps"><strong>${tr('Only you can check this','这一步只能由你来做')}</strong>
    <p><b>${tr('What to do','做什么')}</b><span translate="no">${item.owner_steps ? lines(item.owner_steps) : tr('Check the result in the real client.','在实机上确认成果。')}</span></p>
    <p><b>${tr('What to record','记录什么')}</b><span translate="no">${item.owner_record ? lines(item.owner_record) : tr('The version you used, and what you saw.','使用的版本，以及看到的结果。')}</span></p></div>`;
}

function decisionButtons(approval) {
  const comment=approval.kind==='github_comment';
  const merge=!comment && approval.delivery_state==='ready';
  const files=evidenceOf(approval).files;
  const approve=comment ? '批准并发布' : merge ? tr('Accept & merge','验收并合并') : files ? tr('Accept & commit','验收并提交') : '批准并完成';
  const reject=comment ? tr('Decline','拒绝') : approval.stage==='review' ? tr('Send back to worker','退回返工') : '要求修改';
  const report=!comment && !approval.stage && !approval.pr_url && approval.issue_number && !approval.issue_closed;
  return `<button class="button button-secondary" data-action="decision" data-decision="reject" data-id="${esc(approval.id)}">${reject}</button>
    ${report?`<button class="button button-secondary" data-action="decision" data-decision="accept-report" data-id="${esc(approval.id)}">${tr(`Accept report & close #${approval.issue_number}`,`验收报告并关闭 #${approval.issue_number}`)}</button>`:''}
    <button class="button button-primary" data-action="decision" data-decision="approve" data-id="${esc(approval.id)}">${approve}</button>`;
}

const deliveryLabels = () => ({commit:tr('Accepted · committing on the task branch','已验收 · 正在任务分支上提交'),publish:tr('Committing, pushing and opening the PR','正在提交、推送并创建 PR'),checks:tr('Waiting for GitHub checks','等待 GitHub 检查'),ready:tr('Review passed · ready for acceptance','审核通过 · 等待验收'),merge:tr('Accepted · checking and merging','已验收 · 正在检查并合并'),close:tr('Merged · closing issue','已合并 · 正在关闭 Issue'),done:tr('Merged','已合并')});

function deliveryInfo(task) {
  const labels=deliveryLabels();
  if (!task.delivery_state) return '';
  if (['report','reported'].includes(task.delivery_state)) {
    const closed=task.issue_closed;
    return `<div class="delivery-note ${task.delivery_error?'blocked':''}">${icon('github')}<span>${closed?tr('Report accepted · issue closed','报告已验收 · Issue 已关闭'):tr('Report accepted · closing issue','报告已验收 · 正在关闭 Issue')} #${task.issue_number}${task.delivery_error?`<br>${esc(translateText(task.delivery_error))}`:''}</span></div>`;
  }
  const issue = !task.issue_number ? '' : task.issue_closed ? tr(` · Issue #${task.issue_number} closed`,` · 已关闭 Issue #${task.issue_number}`) : tr(` · Closes #${task.issue_number} after merge`,` · 合并后关闭 #${task.issue_number}`);
  return `<div class="delivery-note ${task.delivery_error?'blocked':''}">${icon('github')}<span>${labels[task.delivery_state]}${issue}${task.delivery_head && task.delivery_state!=='publish'?` · <code>${esc(task.delivery_head.slice(0,8))}</code>`:''}${task.delivery_error?`<br>${esc(translateText(task.delivery_error))} ${task.retry_at?tr('Retry scheduled','将自动重试'):''}`:''}</span></div>`;
}

function renderApprovals() {
  const pending = state.approvals.filter((approval) => approval.status === 'pending');
  const history = state.approvals.filter((approval) => approval.status !== 'pending').slice(0, 12);
  const blocked = state.tasks.filter(t=>t.status==='delivery_failed');
  return `${pageHeading('人工审批中心', tr('Decisions that need you, and who accepted everything else.','只有需要你决定的事停在这里，下面能看到其余成果由谁验收、依据是什么。'), `<span class="count-pill count-pill-large">${pending.length} 项待决定</span>`)}
    ${blocked.length ? `<section class="panel"><div class="panel-heading"><h3>${tr('Delivery needs attention','交付需要处理')}</h3></div>${blocked.map(taskRow).join('')}</section>`:''}
    ${pending.length ? `<div class="approval-grid">${pending.map((approval) => `<article class="approval-card"><div class="approval-card-top"><span class="approval-type">${approval.kind === 'github_comment' ? tr('GitHub comment','GitHub 评论') : approval.kind === 'review' ? tr('Independent review','独立审核') : tr('Delivery','交付验收')}</span><time>${fullDate(approval.created_at)}</time></div><h3 translate="no">${esc(approval.stop_reason || approval.reason ? approval.task_title : approval.title)}</h3>
      <div class="approval-context"><span>${esc(approval.project_name)}</span><button class="text-button" data-action="task-detail" data-id="${esc(approval.task_id)}">打开任务 ${icon('arrow')}</button>${approval.issue_url ? `<a href="${esc(approval.issue_url)}" target="_blank" rel="noreferrer">打开 Issue ${icon('external')}</a>` : ''}
      ${approval.pr_url ? `<button class="text-button" data-action="task-git" data-id="${esc(approval.task_id)}">${tr('View diff','查看差异')}</button><a href="${esc(approval.pr_url)}" target="_blank" rel="noreferrer">PR #${esc(approval.pr_url.split('/').at(-1))}</a>`:''}</div>
      ${stopReasons()[approval.reason] ? `<div class="stop-reason">${stopReasons()[approval.reason]}</div>` : ''}${ownerSteps(approval)}${evidenceText(approval) ? `<div class="approval-evidence" translate="no">${esc(evidenceText(approval))}</div>` : ''}${approval.kind==='review'?deliveryInfo(approval):''}<div class="approval-body" translate="no">${esc(reportText(approval))}</div><div class="approval-card-actions">${decisionButtons(approval)}</div></article>`).join('')}</div>` : blocked.length ? '' : `<section class="panel empty-panel">${emptyState('check', '所有决定都已处理', tr('Reviewed work will appear here for acceptance.','审核通过后在这里验收。'))}</section>`}
    ${history.length ? `<section class="panel approval-history"><div class="panel-heading"><div><h3>最近处理</h3></div></div><div class="history-list">${history.map((approval) => `<div class="history-row"><span class="history-dot ${approval.status}"></span><strong translate="no">${esc(approval.task_title || approval.title)}</strong><span translate="no">${esc(approval.project_name)}</span><span class="history-state">${approval.status === 'approved' ? approval.decided_by ? tr(`Accepted by ${esc(decider(approval))}`,`${esc(decider(approval))} 验收`) : '已批准' : approval.status === 'rejected' ? '要求修改' : '已取代'}</span><time>${fullDate(approval.decided_at)}</time>${approval.status !== 'superseded' && evidenceText(approval) || approval.note ? `<small class="history-evidence" translate="no">${esc([evidenceText(approval), approval.note && `${tr('Record: ','记录：')}${approval.note}`].filter(Boolean).join(' · '))}</small>` : ''}</div>`).join('')}</div></section>` : ''}`;
}

function eventLabel(type) {
  const labels = {
    auto_accepted: tr('Accepted by a reviewer','审核人验收通过'), auto_accept_changed: tr('Automatic acceptance changed','修改自动验收'), owner_stop: tr('Waiting for you','停下等你决定'),
    owner_check_set: tr('Owner check added','标记实机验收'), owner_check_cleared: tr('Owner check removed','取消实机验收'), changes_requested: tr('Changes requested','要求修改'),
    task_created: '创建任务', project_created: '连接项目', run_started: 'Agent 开始工作', review_started: '启动独立审计', auto_rework: '自动返工',
    handoff_ready: '提交验收', task_reassigned: '重新分配', handoff: '任务交接', github_sync: 'GitHub 同步',
    github_sync_failed: 'GitHub 同步失败', github_comment_published: '发布评论', github_publish_requested: '申请发布评论',
    github_pr_created: '创建 Pull Request', status_changed: '状态更新', message_sent: '发送消息', worktree_created: '创建 Worktree',
    github_pr_updated: tr('PR updated','PR 已更新'), git_commit: tr('Git commit','Git 提交'), git_push: tr('Git push','Git 推送'),
    review_passed:tr('Review passed','审核通过'), delivery_ready:tr('Ready for acceptance','等待验收'), delivery_accepted:tr('Accepted for merge','已验收，待合并'),
    delivery_failed:tr('Delivery blocked','交付受阻'), delivery_retry:tr('Retry delivery','重试交付'), rework_queued:tr('Revision queued','已退回返工'),
    github_merged:tr('PR merged','PR 已合并'), github_issue_closed:tr('Issue closed','Issue 已关闭'), dispatch_skipped:tr('Duplicate skipped','跳过重复派遣'),
    git_stage: tr('Staged files','暂存文件'), git_unstage: tr('Unstaged files','取消暂存'), git_fetch: tr('Fetched from origin','获取远端更新'),
    git_pull: tr('Pulled changes','拉取更新'), git_branch: tr('Created branch','创建分支'), git_switch: tr('Switched branch','切换分支'),
    run_failed: '运行失败', dispatch_failed: '派遣失败', run_recovered: '恢复中断任务', run_stopped: '停止运行',
    model_fallback: '切换备用模型', manual_handoff: '人工接力', review_changes_requested: tr('Changes requested','要求修改'), run_retry: tr('Trying again','自动重试'), parts_created: tr('Split into parts','拆分子任务'), part_finished: tr('Part finished','子任务完成'), parts_merged: tr('Parts merged','合并子任务'), parts_failed: tr('Merging parts failed','合并子任务失败'),
    check_queued: tr('Check queued','等待自动检查'), check_started: tr('Check started','开始自动检查'), check_passed: tr('Check passed','自动检查通过'),
    check_failed: tr('Check failed','自动检查未通过'), check_stopped: tr('Check stopped','自动检查已停止'), check_command_changed: tr('Check command changed','修改检查命令'),
    member_waiting: tr('Waiting for a member','等待成员交稿'), work_imported: tr('Files imported','导入成果'), import_undone: tr('Import undone','撤销导入'),
    work_submitted: tr('Work handed in','成员交稿'), commits_folded: tr('Commits folded','合并成员提交'),
    parts_blocked: tr('Parts failed','子任务失败，等待处理'),
    agent_removed: tr('Agent removed','移除成员'), manual_workspace_prepared: tr('Manual worktree ready','工作目录已备好'), review_failed: tr('Review failed','审核失败'),
    github_comment_decision: tr('Comment decision','评论审批'), github_comment_sync_failed: tr('Comment sync failed','评论同步失败'),
    agent_connected: tr('Agent connected','添加成员'), agent_auth_required: tr('Agent sign-in required','成员需要登录'), team_updated: tr('Team updated','修改团队'), team_created: tr('Team created','创建团队'),
  };
  return labels[type] || type;
}

function activityRow(event) {
  return `<div class="activity-row"><span class="activity-marker">${icon(event.type?.includes('github') ? 'github' : event.type?.includes('run') ? 'activity' : 'spark')}</span><span class="activity-copy"><strong>${esc(eventLabel(event.type))}</strong><span>${esc(event.actor)} ${event.task_title ? `· ${esc(event.task_title)}` : ''}</span><small>${esc(eventDetail(event))}</small></span><time>${dateLabel(event.created_at)}</time></div>`;
}

function renderActivity() {
  return `${pageHeading('运行记录', '本地结构化审计日志记录派遣、消息、模型回退、审批及同步事件。', `<button class="button button-secondary button-small" data-action="refresh">${icon('refresh')}刷新</button>`)}
    <section class="panel activity-page"><div class="activity-list">${state.activity.length ? state.activity.map(activityRow).join('') : emptyState('activity', '还没有运行事件', '任务与项目创建后，审计记录会出现在这里。')}</div></section>`;
}

function toolCard(name, label, role, provider) {
  if (provider === 'gemini-web') return `<article class="provider-card">
    <div class="provider-card-head"><span class="provider-brand">${brand(provider)}</span><span class="connection-state notice">需要手动转发</span></div>
    <strong>Gemini Web</strong><p>复制任务说明并粘贴到 Gemini Web，再将回复粘贴回这里。</p>
    <a class="text-button" href="https://gemini.google.com/app" target="_blank" rel="noreferrer">打开 Gemini Web ${icon('external')}</a></article>`;
  const allTools = state.health?.tools || {};
  const tool = provider === 'antigravity' ? { ...allTools[name], ...allTools.antigravity_desktop, cli: allTools[name] }
    : provider === 'cursor' ? { ...allTools.cursor_cli, available: allTools.cursor_cli?.available || allTools.cursor?.available, editor: allTools.cursor }
      : allTools[name] || { available: false };
  const agent = state.agents.find((item) => item.provider === provider);
  const status = provider === 'antigravity'
    ? tool.cli?.available ? '官方 CLI 已接入' : tool.available ? '桌面人工接力' : '未检测到'
    : provider === 'cursor' ? tool.authenticated ? 'Agent CLI 已接入' : tool.editor?.available ? '桌面人工接力' : '未检测到 Cursor'
      : ['qoder', 'zcode'].includes(provider) ? tool.available ? '桌面人工接力' : '未检测到'
      : provider === 'opencode' && tool.model_status === 'database_error' ? 'CLI 已装 · 模型发现异常'
        : tool.available ? tool.auth || tool.version || 'CLI 已检测' : '未检测到 CLI';
  const tone = provider === 'cursor' ? tool.authenticated ? 'good' : tool.editor?.available ? 'notice' : 'quiet'
    : ['qoder', 'zcode'].includes(provider) ? tool.available ? 'notice' : 'quiet'
    : (provider === 'antigravity' ? tool.cli?.available : tool.available) && tool.model_status !== 'database_error' && tool.authenticated !== false ? 'good' : tool.available || tool.model_status === 'database_error' ? 'notice' : 'quiet';
  return `<article class="provider-card"><div class="provider-card-head"><span class="provider-brand">${brand(name === 'codebuddy' ? name : provider, label)}</span><span class="connection-state ${tone}"><i class="status-light"></i>${esc(status)}</span></div><strong>${label}</strong><p>${esc(roleCopy[role] || '可接入团队席位')}</p><div class="provider-card-meta"><span>${esc(role)}</span><span>·</span><span>${agent ? `${esc(agent.model || '默认模型')}` : '尚未配置 Agent'}</span></div>${tool.model_error ? `<div class="provider-warning">${esc(tool.model_error)}</div>` : ''}</article>`;
}

function renderSettings() {
  const tools = state.health?.tools || {};
  const modelNames = (tools.opencode?.models || []).filter(name => /^opencode\/.+-free$/.test(name)).map(name => name.slice(9));
  return `${pageHeading('设置与模型', '复用本机官方登录。所有工作在 localhost 运行，Agent Hub 不读取 OAuth Token 或 Provider 密钥。', `<button class="button button-secondary button-small" data-action="scan-health" ${state.healthBusy ? 'disabled' : ''}>${icon('refresh')}${state.healthBusy ? '检测中…' : '重新检测 CLI'}</button>`)}
    <section class="panel ask-settings"><span class="command-mark">${icon('spark')}</span><div><strong>问 Agent Hub</strong><p translate="no">${esc(askModelName())}</p><small>仅影响问答，不更改团队模型。</small></div><button class="button button-secondary" data-action="ask-settings">${icon('settings')}问答模型</button></section>
    <section class="settings-section"><div class="section-title"><div><h3>本机 Agent 接入</h3></div><span class="section-caption">启动时检测 · CLI 版本与登录状态</span></div><div class="provider-grid">
      ${toolCard('agy', 'Antigravity', 'Main Orchestrator', 'antigravity')}${toolCard('codex', 'Codex CLI', 'Worker', 'codex')}${toolCard('gemini', 'Gemini CLI', 'Worker', 'gemini')}${toolCard('grok', 'Grok Build CLI', 'Worker', 'grok')}${toolCard('opencode', 'OpenCode', 'Dispatcher', 'opencode')}${toolCard('claude', 'Claude Code', 'Reviewer', 'claude')}${toolCard('cursor', 'Cursor Agent CLI', 'Worker', 'cursor')}${toolCard('qoder_desktop', 'Qoder IDE', 'Worker', 'qoder')}${toolCard('zcode_desktop', 'ZCode IDE', 'Worker', 'zcode')}${toolCard('codebuddy', 'CodeBuddy CLI', 'Worker', 'workbuddy')}
      ${toolCard('gemini-web', 'Gemini Web', 'Reviewer', 'gemini-web')}
    </div></section>
     <div class="settings-grid"><section class="panel settings-panel"><div class="panel-heading"><div><h3>轻量模型池</h3></div><span class="model-pool-badge">${tr('Dispatch · summary','派遣 · 摘要')}</span></div><p class="settings-copy">这些模型适合摘要、分类与派遣辅助。复杂规划和最终验收应分配给高能力 Agent。</p><div class="model-chip-list">${modelNames.map((name) => `<span class="model-chip">${icon('spark')}${name}</span>`).join('')}</div><div class="inline-notice warning model-hint"><span>!</span><div>OpenCode 会列出兼容模型；CodeBuddy 使用其 CLI 默认模型。可选择 OpenCode 模型 ID、填写自定义模型，或留空使用 CLI 默认模型。失败时可设备用模型。</div></div><button class="button button-secondary button-small" data-action="edit-agent" data-id="${esc(state.agents.find((agent) => agent.provider === 'opencode')?.id || '')}">配置 Dispatcher ${icon('arrow')}</button></section>
      <section class="panel settings-panel"><div class="panel-heading"><div><h3>连接器与权限</h3></div></div><div class="integration-list">${[
        ['github', 'GitHub CLI', state.github?.connected, state.github?.connected ? state.github.message : '运行 gh auth login 后复用本机登录'],
        ['gemini', 'Gemini CLI', tools.gemini?.authenticated, tools.gemini?.authenticated ? '已登录；首次启动时自动加入 Core Team。' : '未检测到可用登录；登录后重启服务自动接入。'],
        ['cc', 'CC Switch', tools.cc_switch?.available, '继续管理 Provider / MCP；Agent Hub 使用客户端当前 CLI 登录。'],
        ['workbuddy', 'WorkBuddy', tools.codebuddy?.available, tools.codebuddy?.available ? '检测到 CodeBuddy Code CLI，可配置自动运行。' : '桌面端可手动打开隔离 Worktree；官方 CodeBuddy CLI 未安装。'],
        ['copilot', 'GitHub Copilot', tools.copilot?.available, tools.copilot?.available ? '已检测到 Copilot CLI。' : '当前只有 VS Code 编辑器入口，未安装独立 Copilot CLI。'],
        ['qoder', 'Qoder · ZCode', tools.qoder_desktop?.available || tools.zcode_desktop?.available, '可从任务详情直接在对应桌面端打开隔离 Worktree。'],
      ].map(([provider, name, available, note]) => `<div><span class="integration-icon">${brand(provider, name)}</span><span><strong>${name}</strong><small>${esc(note)}</small></span><span class="integration-indicator ${available ? 'on' : ''}"></span></div>`).join('')}</div><div class="permission-note"><span>${icon('check')}</span><p>${tr('Each task has its own worktree. Automatic delivery opens a PR after review and merges it after your acceptance.', '每个任务使用独立工作区。自动交付在审核后创建 PR，在你验收后合并。')}</p></div></section></div>
    <section class="panel limits-panel"><div><h3>运行边界</h3><p>本机并行数 <strong>${state.overview?.maxParallel || 2}</strong> · 单次超时 <strong>${numberLabel((state.health?.runTimeout || 1800000) / 60000)} 分钟</strong> · 自动重试上限 <strong>2 次</strong></p></div><div class="limit-tags"><span>SQLite 持久化</span><span>Issue 去重</span><span>循环交接上限 6 次</span><span>仅绑定 127.0.0.1</span></div></section>`;
}

function askModelName() {
  const model = state.ask.settings?.model;
  if (!model) return '…';
  if (model === 'local') return translateText('仅本地查询');
  return model === state.ask.settings.defaultModel ? `DeepSeek V4.1 Flash · ${tr('Free', '免费')}` : model;
}

function askForm() {
  const { model, defaultModel } = state.ask.settings;
  const choices = [[defaultModel, `CodeBuddy · DeepSeek V4.1 Flash (${translateText('免费默认模型')})`],
    ...[...new Set(['opencode/deepseek-v4.1-flash-free', ...(state.health?.tools?.opencode?.models || []).filter(id => id.endsWith('-free'))])].map(id => [id, id]),
    ['local', '仅本地查询'], ['custom', '自定义模型']];
  const custom = !choices.some(([id]) => id === model);
  return `<form class="modal-form" id="ask-form"><label>问答模型<select name="preset">${choices.map(([id, name]) => `<option value="${esc(id)}" ${(custom ? id === 'custom' : id === model) ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>
    <label id="ask-custom">模型 ID<input name="model" list="ask-models" value="${custom ? esc(model) : ''}" placeholder="provider/model" autocomplete="off" maxlength="160" required /><datalist id="ask-models">${[defaultModel,...(state.health?.tools?.opencode?.models || [])].map(id => `<option value="${esc(id)}"></option>`).join('')}</datalist></label>
    <p class="modal-summary">选择已有模型或输入模型 ID。CodeBuddy 使用 codebuddy/模型名，OpenCode 使用 provider/model。</p>
    <div class="modal-footnote">免费模型或自定义模型接收问题、近期对话和任务摘要。快捷查询仅在本机处理。</div>
    <div class="modal-actions"><button type="button" class="button button-quiet" data-action="ask-reset">恢复默认</button><button class="button button-primary">保存模型</button></div></form>`;
}

function syncAskModel() {
  const form = document.querySelector('#ask-form');
  if (!form) return;
  form.querySelector('#ask-custom').hidden = form.elements.model.disabled = form.elements.preset.value !== 'custom';
}

function askScope() { return state.ask.scope ?? selectedProject()?.id ?? ''; }

function resetAsk(scope) {
  const ask = state.ask;
  ask.controller?.abort();
  ask.controller = null;
  ask.scope = scope;
  ask.turns = [];
  ask.draft = '';
}

function askTurn(turn, index) {
  const notes = { timeout: '模型请求超时，已显示本地状态。', limit: '模型额度受限，已显示本地状态。', unavailable: '模型未响应，已显示本地状态。' };
  const source = turn.model ? esc(turn.model) : '本地快照';
  return `<article class="ask-turn"><div class="ask-question" translate="no">${esc(turn.question)}</div>
    ${turn.pending ? `<div class="ask-pending" role="status">${icon('spark')}正在回答…</div>` : `
      <div class="ask-source">${icon('spark')}<b>${turn.error ? 'Agent Hub' : source}</b>${turn.credits != null ? `<span>${esc(turn.credits)} credits</span>` : ''}
        ${turn.answer ? `<button class="text-button" data-action="ask-copy" data-id="${index}">复制回答</button>` : ''}</div>
      ${turn.fallback ? `<div class="ask-warning">${esc(turn.attemptedModel)} · ${notes[turn.fallback]}</div>` : ''}
      <p translate="no">${esc(turn.error || turn.answer)}</p>
      ${turn.fallback || turn.error ? `<button class="text-button" data-action="ask-retry" data-id="${index}" ${state.ask.controller ? 'disabled' : ''}>${icon('refresh')}重试</button>` : ''}`}
    </article>`;
}

function renderCommandDock({ focus = false, latest = false } = {}) {
  const dock = document.querySelector('#command-dock');
  const ask = state.ask;
  const prev = dock.querySelector('textarea');
  const selection = prev && document.activeElement === prev ? [prev.selectionStart,prev.selectionEnd] : null;
  const scroll = dock.querySelector('.ask-thread')?.scrollTop || 0;
  const busy = !!ask.controller;
  const quick = [['progress','整体进度'],['working','谁在工作'],['approvals','待我审批']].map(([key,label]) => `<button data-action="quick-query" data-query="${key}" ${busy ? 'disabled' : ''}>${label}</button>`).join('');
  const scope = askScope();
  dock.innerHTML = `<button class="ask-toggle" data-action="ask-toggle" aria-expanded="${ask.open}" aria-label="问 Agent Hub"><span class="command-mark">${icon('spark')}</span><span class="command-label"><strong>问 Agent Hub</strong><small translate="no">${esc(askModelName())}</small></span></button>
    <button class="icon-button" data-action="ask-settings" title="问答模型" aria-label="问答模型" ${ask.settings ? '' : 'disabled'}>${icon('settings')}</button>
    ${ask.open ? '' : `<div class="command-suggestions">${quick}</div>`}
    <form id="command-form" class="command-form"><textarea name="text" rows="1" maxlength="2000" aria-label="问 Agent Hub" placeholder="${ask.settings?.model === 'local' ? '查询进度、负责人或审批…' : '输入问题，按 Enter 发送…'}">${esc(ask.draft)}</textarea>
      ${busy ? `<button type="button" data-action="ask-stop" aria-label="停止回答" title="停止回答">${icon('pause')}</button>` : `<kbd>Ctrl K</kbd><button type="submit" aria-label="发送" ${ask.settings ? '' : 'disabled'}>${icon('arrow')}</button>`}</form>
    ${ask.open ? `<section class="ask-panel" aria-label="问 Agent Hub"><div class="ask-header"><strong>问 Agent Hub</strong>
      <select class="select-control" id="ask-scope" aria-label="提问范围"><option value="">所有项目</option>${state.projects.map(p => `<option translate="no" value="${esc(p.id)}" ${p.id === scope ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <button class="text-button" data-action="ask-clear">${icon('plus')}新对话</button><button class="icon-button" data-action="clear-answer" aria-label="关闭问答">${icon('close')}</button></div>
      <div class="ask-thread" aria-live="polite">${ask.turns.length ? ask.turns.map(askTurn).join('') : `<div class="ask-intro"><strong translate="no">${esc(ask.settings?.model || '…')}</strong><p>免费模型或自定义模型接收问题、近期对话和任务摘要。快捷查询仅在本机处理。</p></div>`}</div>
      <div class="command-suggestions"><small>快捷查询</small>${quick}</div></section>` : ''}`;
  translateDom(dock);
  const thread = dock.querySelector('.ask-thread');
  if (thread) thread.scrollTop = latest ? thread.scrollHeight : scroll;
  const input = dock.querySelector('textarea');
  if (focus || selection) input.focus({ preventScroll: true });
  if (selection && !focus) input.setSelectionRange(...selection);
}

function renderModal(type) {
  const root = document.querySelector('#modal-root');
  const project = selectedProject();
  const team = state.teams.find((item) => item.id === state.modal?.id);
  if (type === 'ask') {
    root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><div><h2 id="modal-title">问答模型</h2></div><button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close')}</button></div>${askForm()}</section></div>`;
    syncAskModel();
    translateDom(root);
    root.querySelector('select').focus();
    return;
  }
  const form = type === 'project' ? projectForm() : type === 'task' ? taskForm() : type === 'agent' ? agentForm() : type === 'team' ? teamForm() : type === 'edit-team' ? teamForm(team) : type === 'edit-project' ? projectForm(state.projects.find((item) => item.id === state.modal.id) || project) : type === 'edit-agent' ? agentForm(agentById(state.modal.id)) : '';
  const title = type === 'project' ? '连接本地项目' : type === 'edit-project' ? '项目设置' : type === 'task' ? '创建协作任务' : type === 'edit-agent' ? 'Agent 配置' : type === 'team' ? '创建 Agent Team' : type === 'edit-team' ? '团队成员与权限' : '添加 Agent 成员';
   root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><section class="modal-card team-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><div><h2 id="modal-title">${title}</h2></div><button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close')}</button></div>${form}</section></div>`;
    if (['project', 'edit-project'].includes(type)) {
     const current = state.projects.find(item => item.id === state.modal.id);
     root.querySelector('.modal-actions').insertAdjacentHTML('beforebegin', `
       <div class="delivery-option"><label class="toggle-line"><input type="checkbox" name="auto_delivery" ${current?.auto_delivery?'checked':''}><span class="toggle-ui"></span><strong>${tr('Automatic delivery','自动交付')}</strong></label>
       <small>${tr('After review, commit, push and open a PR. Accept to merge and close the linked issue. Send back to revise the same PR.', '审核通过后自动提交、推送并创建 PR。验收通过即合并并关闭关联 Issue，退回则在原 PR 返工。')}</small></div>
       <label class="toggle-line"><input type="checkbox" name="auto_pipeline" ${current?.auto_pipeline ? 'checked' : ''} /><span class="toggle-ui"></span><span>自动规划、实施和审核</span></label>
       <label id="revision-limit" ${current?.auto_pipeline ? '' : 'hidden'}>自动返工次数<select name="rework_limit">${['关闭，等待手动派遣','最多 1 次','最多 2 次'].map((name,i) => `<option value="${i}" ${current?.rework_limit === i ? 'selected' : ''}>${name}</option>`).join('')}</select><span class="modal-footnote">审核退回后，执行成员在同一工作区修改并重新送审。达到上限后等待你处理。</span></label>
       <div class="delivery-option" id="auto-accept" ${current?.auto_pipeline ? '' : 'hidden'}><label class="toggle-line"><input type="checkbox" name="auto_accept" ${current?.auto_accept?'checked':''}><span class="toggle-ui"></span><strong>${tr('Automatic acceptance','自动验收')}</strong></label>
       <small>${tr('A reviewer who did not write the work accepts it, and Agent Hub writes the commit. It still stops for you when a real-client check is marked or mentioned, when the check keeps failing, when reviewers disagree, and when no independent reviewer is available. Without automatic delivery the commit stays on the task branch.', '由没有参与编写的审核人验收，提交由 Agent Hub 完成。以下情况仍会停下等你：标注或提到需要实机验收、检查多次未通过、审核人意见不一致、没有独立的审核人。未开启自动交付时，提交只留在任务分支上。')}</small></div>
       <div class="delivery-option"><label>${tr('Check command before review','审核前的检查命令')}<input name="check_command" value="${esc(current?.check_command || '')}" maxlength="2000" spellcheck="false" autocomplete="off" placeholder="npm ci && npm test"></label>
       <label>${tr('Time limit in minutes','时间上限（分钟）')}<input type="number" name="check_timeout" min="1" max="120" value="${current?.check_timeout || 10}"></label>
       <small>${tr('Runs in the task worktree when the work is finished. Exit code 0 goes on to review, anything else goes back to the worker with the output. It runs code written by the members with your own user rights. Leave empty to switch it off.', '工作完成后在任务工作区里运行。退出码为 0 才进入审核，否则带着输出退回执行成员。它会以你的用户权限运行成员写的代码。留空即关闭。')}</small></div>`);
     labelDispatch(root.querySelector('#project-form'));
   }
   if (['agent','edit-agent'].includes(type)) syncAgentMode();
   if (['team','edit-team'].includes(type)) setupTeamEditor();
   for (const option of root.querySelectorAll('select[name=team_id] option')) {
     const item = state.teams.find(t=>t.id===option.value);
     if (item) option.textContent = teamLabel(item);
   }
   translateDom(root);
}

function labelDispatch(form) {
  const f=form.elements;
  f.auto_dispatch.parentElement.lastElementChild.textContent=f.auto_delivery.checked?tr('Run my new issues','自动处理我新建的 Issue'):tr('Run all new issues','自动处理全部新 Issue');
}

function projectForm(project = null) {
  const teamId = project?.team_id || state.selectedTeamId || state.teams[0]?.id || '';
  return `<form id="project-form" class="modal-form"><label>项目名称<input name="name" value="${esc(project?.name || '')}" placeholder="例如：Agent Hub" required /></label><label>本地 Git 仓库路径<div class="input-with-helper"><input name="path" value="${esc(project?.path || '')}" placeholder="D:\\Repositories\\my-project" ${project ? 'readonly' : ''} required /><small>需是已初始化 Git 的工作目录</small></div></label><div class="form-grid"><label>所属 Agent Team<select name="team_id" required>${state.teams.map((team) => `<option value="${esc(team.id)}" ${team.id === teamId ? 'selected' : ''}>${esc(team.name)}</option>`).join('')}</select></label><label>GitHub 仓库<input name="github_repo" value="${esc(project?.github_repo || '')}" placeholder="owner/repository" /></label></div><label>默认基线分支<input name="base_ref" value="${esc(project?.base_ref || 'main')}" placeholder="main" /></label><div class="form-check-row"><label class="toggle-line"><input type="checkbox" name="auto_sync" ${project?.auto_sync ? 'checked' : ''} /><span class="toggle-ui"></span><span>每分钟自动同步 Issues</span></label><label class="toggle-line"><input type="checkbox" name="auto_dispatch" ${project?.auto_dispatch ? 'checked' : ''} /><span class="toggle-ui"></span><span>新 Issue 自动排队</span></label></div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">取消</button><button type="submit" class="button button-primary">${project ? '保存设置' : '连接项目'}${icon('arrow')}</button></div></form>`;
}

const ownerInputs = (item = {}) => `<label>${tr('What to do','做什么')}<textarea name="owner_steps" rows="2" maxlength="2000" placeholder="${tr('Which client, which screen, which action','用哪个客户端，打开哪个界面，做哪些操作')}">${esc(item.owner_steps || '')}</textarea></label>
  <label>${tr('What to record','记录什么')}<textarea name="owner_record" rows="2" maxlength="1000" placeholder="${tr('Client version, result, screenshot','客户端版本、结果、截图')}">${esc(item.owner_record || '')}</textarea></label>`;

// Without automatic acceptance every task waits for the owner anyway.
const ownerFields = project => `<div class="delivery-option" id="owner-check" ${project?.auto_accept ? '' : 'hidden'}><label class="toggle-line"><input type="checkbox" name="owner_check"><span class="toggle-ui"></span><strong>${tr('I check this in the real client','需要我做实机验收')}</strong></label>
  <small>${tr('The task stops before it is accepted and shows you these notes.','审核通过后会停下，把下面的内容列给你。')}</small><div class="owner-inputs" hidden>${ownerInputs()}</div></div>`;

function ownerCheckPanel(task, project) {
  if (task.parent_id || !project?.auto_accept && !task.owner_check) return '';
  const closed = ['completed','cancelled'].includes(task.status) || ['merge','close','commit'].includes(task.delivery_state);
  const from = { task: tr('found in the task text','任务说明里提到'), reviewer: tr('asked for by the reviewer','审核人提出'), owner: tr('set by you','你设置的') }[task.owner_check_from];
  const draft = state.ownerDraft[task.id] || task;
  if (closed) return ownerSteps(task);
  return `${task.status === 'awaiting_approval' ? ownerSteps(task) : ''}<details class="owner-check" data-fold="owner-${esc(task.id)}" ${state.folds[`owner-${task.id}`] ? 'open' : ''}><summary><strong>${tr('Real-client check','实机验收')}</strong><span>${task.owner_check ? `${tr('Stops for you','会停下等你')}${from ? ` · ${from}` : ''}` : tr('Not needed','不需要')}</span></summary>
    <form id="owner-check-form" class="modal-form"><input type="hidden" name="task_id" value="${esc(task.id)}"><label class="toggle-line"><input type="checkbox" name="owner_check" ${draft.owner_check ? 'checked' : ''}><span class="toggle-ui"></span><span>${tr('I check this in the real client','需要我做实机验收')}</span></label>
    <div class="owner-inputs" ${draft.owner_check ? '' : 'hidden'}>${ownerInputs(draft)}</div><button class="button button-secondary button-small">${tr('Save','保存')}</button></form></details>`;
}

function taskForm() {
  const projectId = state.newTaskProjectId || state.projectId || state.projects[0]?.id || '';
  const projectOptions = state.projects.map((project) => `<option value="${esc(project.id)}" ${project.id === projectId ? 'selected' : ''}>${esc(project.name)}</option>`).join('');
  const project = state.projects.find((item) => item.id === projectId);
  const team = state.teams.find((item) => item.id === project?.team_id);
  const members = team?.members || state.agents.map((agent) => ({ ...agent, agent_id: agent.id, role: agent.role }));
  const agentOptions = taskAgentOptions(project, members);
  return `<form id="task-form" class="modal-form">${state.projects.length ? `<label>所属项目<select id="task-project-select" name="project_id" required>${projectOptions}</select></label><label>任务标题<input name="title" placeholder="清楚地描述要交付什么" required maxlength="180" /></label><label>任务说明<textarea name="description" rows="5" placeholder="补充背景、验收条件和相关文件…"></textarea></label><div class="form-grid"><label>首位执行 Agent<select id="task-agent-select" name="agent_id" required ${agentOptions ? '' : 'disabled'}>${agentOptions || '<option value="">该团队还没有启用 CLI Agent</option>'}</select></label><label>优先级<select name="priority"><option value="normal">普通</option><option value="high">高</option><option value="urgent">紧急</option></select></label></div>${ownerFields(project)}<label class="toggle-line dispatch-toggle"><input type="checkbox" name="start_now" checked /><span class="toggle-ui"></span><span>创建后立即放入持久化队列</span></label><div class="modal-footnote">开始执行会在项目中创建独立 Git Worktree。Agent 完成后，任务进入人工验收。</div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">取消</button><button type="submit" class="button button-primary" ${agentOptions ? '' : 'disabled'}>创建并派遣${icon('arrow')}</button></div>` : `${emptyState('folder', '还没有连接项目', '先添加一个 Git 仓库，再创建任务。', '连接项目', 'new-project')}<div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">关闭</button></div>`}</form>`;
}

// An older server ignores the parallel flag and would run the single-worker flow, so offer it only when the server reports support.
const parallelReady = () => Boolean(state.overview?.parallel) || state.tasks.some(task => 'parallel' in task);

function taskAgentOptions(project, members) {
  const enabled = members.filter(member => member.enabled);
  const first = enabled.find(member => member.role === 'Worker' && member.mode === 'cli');
  return (project?.auto_pipeline ? '<option value="pipeline">团队流程</option>' + (parallelReady() ? '<option value="parallel">并行团队流程</option>' : '') : '') + enabled.map(member =>
    `<option value="${esc(member.agent_id)}" ${!project?.auto_pipeline && member === first ? 'selected' : ''}>${esc(teamDisplayName(member))} · ${esc(member.role)}${member.mode === 'manual' ? ` · ${manualLabel(member)}` : ''}</option>`).join('');
}

function modelOptions(provider, selected, placeholder) {
  const models = [...new Set([...(runtimeForAgent({ provider })?.models || []),
    ...state.agents.filter(a=>a.provider===provider).flatMap(a=>[a.model,a.fallback_model]),
    ...state.teams.flatMap(t=>t.members.filter(m=>m.provider===provider).map(m=>m.model_override)),
    ...(provider === 'workbuddy' ? ['deepseek-v4.1-flash'] : []), selected].filter(Boolean))];
  return `<option value="">${esc(placeholder)}</option>${models.map(id=>`<option value="${esc(id)}" ${id===selected?'selected':''}>${esc(id)}</option>`).join('')}<option value="__custom__">${tr('Custom model…','自定义模型…')}</option>`;
}

function modelPicker(name,provider,value='',placeholder='') {
  const label = name==='model' ? tr('Model ID','模型 ID') : name==='fallback_model' ? tr('Fallback model','备用模型') : tr('Team model','团队模型');
  return `<span class="model-picker" data-provider="${esc(provider)}" data-default="${esc(placeholder)}"><select aria-label="${label}" name="${esc(name)}">${modelOptions(provider,value,placeholder)}</select>
    <input name="custom:${esc(name)}" placeholder="${label}" aria-label="${tr('Custom model','自定义模型')}" maxlength="180" hidden disabled /></span>`;
}

function refreshModelChoices(root) {
  for (const picker of root.querySelectorAll('.model-picker')) {
    const select = picker.querySelector('select');
    const value = select.value;
    select.innerHTML = modelOptions(picker.dataset.provider,value==='__custom__'?'':value,picker.dataset.default);
    select.value = value;
  }
}

function pickedModel(data,key) {
  return (data.get(key)==='__custom__' ? data.get(`custom:${key}`) : data.get(key))?.trim() || '';
}

function agentForm(agent = null) {
  const providers = [['antigravity', 'Antigravity'], ['codex', 'Codex CLI'], ['gemini', 'Gemini CLI'], ['gemini-web', 'Gemini Web · 需要手动转发'], ['grok', 'Grok Build CLI'], ['opencode', 'OpenCode'], ['claude', 'Claude Code'], ['cursor', 'Cursor Agent CLI'], ['qoder', 'Qoder IDE'], ['zcode', 'ZCode IDE'], ['workbuddy', 'CodeBuddy CLI'], ['custom', '自定义 CLI']];
  const roles = ['Main Orchestrator', 'Dispatcher', 'Worker', 'Developer', 'Reviewer', 'QA'];
  const provider = agent?.provider || 'codex';
  const role = agent?.role || 'Worker';
  const manualOnly = ['custom', 'qoder', 'zcode'].includes(provider) || provider === 'cursor' && !state.health?.tools?.cursor_cli?.authenticated;
  const teamId = state.selectedTeamId || state.teams[0]?.id || '';
  const teamField = !agent && state.teams.length ? `<label>加入团队<select name="team_id" required>${state.teams.map((team) => `<option value="${esc(team.id)}" ${team.id === teamId ? 'selected' : ''}>${esc(team.name)}</option>`).join('')}</select></label>` : '';
  return `<form id="agent-form" class="modal-form"><input type="hidden" name="id" value="${esc(agent?.id || '')}" /><label>显示名称<input name="name" value="${esc(agent?.name || '')}" placeholder="例如：Codex · Builder" required /></label>${teamField}
    <div class="form-grid"><label>Provider<select name="provider" ${agent ? 'disabled' : ''}>${providers.map(([value, label]) => `<option value="${value}" ${value === provider ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label>${tr('Default role','默认角色')}<select name="role">${roles.map((value) => `<option value="${value}" ${value === role ? 'selected' : ''}>${value}</option>`).join('')}</select></label></div>
    <label>CLI 命令或完整路径<input name="command" value="${esc(agent?.command || runtimeForAgent({provider})?.path || provider)}" placeholder="codex / gemini / grok / opencode / agy" required /></label>
    <label>模型 ID${modelPicker('model',provider,agent?.model,tr('CLI default','CLI 默认模型'))}</label>
    <label>备用模型${modelPicker('fallback_model',provider,agent?.fallback_model,tr('None','无'))}</label>
    <div class="form-check-row"><label class="toggle-line"><input type="checkbox" name="enabled" ${agent?.enabled === 0 ? '' : 'checked'} /><span class="toggle-ui"></span><span>允许分配新任务</span></label><label class="toggle-line"><input type="checkbox" name="manual" ${agent?.mode === 'manual' || manualOnly ? 'checked' : ''} ${manualOnly ? 'disabled' : ''} /><span class="toggle-ui"></span><span>人工接力模式</span></label></div>
    <label class="toggle-line" id="intake-option"><input type="checkbox" name="intake" ${agent ? agent.intake ? 'checked' : '' : 'checked'} /><span class="toggle-ui"></span><span>${tr('Takes work by hand: brief out, finished files back into check and review','收件口：领取工作包，交回的成果进入检查和审核')}</span></label>
    <div class="modal-footnote">${tr('Edit team to override a role or model for one team. Duplicate an agent to use the same CLI in several roles.', '在团队设置中可单独指定角色和模型。复制成员可让同一 CLI 担任多个角色。')}</div>
    <div class="modal-actions">${agent ? `<button type="button" class="button button-quiet danger-text agent-remove-action" data-action="remove-agent" data-id="${esc(agent.id)}">${icon('close')}${tr('Remove agent','移除成员')}</button>` : ''}<button type="button" class="button button-quiet" data-action="close-modal">取消</button><button type="submit" class="button button-primary">${agent ? '保存 Agent' : '添加到团队'}${icon('arrow')}</button></div></form>`;
}

function teamForm(team = null) {
  const roles = ['Main Orchestrator', 'Dispatcher', 'Worker', 'Developer', 'Reviewer', 'QA'];
  const members = new Map((team?.members || []).map((member) => [member.agent_id, member]));
  const defaultOrchestrator = team?.orchestrator_agent_id || state.agents.find((agent) => agent.role === 'Main Orchestrator')?.id || state.agents[0]?.id || '';
  const defaultDispatcher = team ? team.dispatcher_agent_id || '' : state.agents.find((agent) => agent.role === 'Dispatcher')?.id || '';
  return `<form id="team-form" class="modal-form"><input type="hidden" name="id" value="${esc(team?.id || '')}" /><label>团队名称<input name="name" value="${esc(team?.name || '')}" placeholder="例如：Research & Build" required /></label><label>职责说明<input name="description" value="${esc(team?.description || '')}" placeholder="这个团队负责哪些项目或工作流？" /></label><div class="form-grid"><label>Main Orchestrator<select name="orchestrator_agent_id">${state.agents.map((agent) => `<option value="${esc(agent.id)}" ${agent.id === defaultOrchestrator ? 'selected' : ''}>${esc(agent.name)}</option>`).join('')}</select></label><label>Dispatcher<select name="dispatcher_agent_id"><option value="">不单独指定</option>${state.agents.map((agent) => `<option value="${esc(agent.id)}" ${agent.id === defaultDispatcher ? 'selected' : ''}>${esc(agent.name)}</option>`).join('')}</select></label></div><div class="member-editor-head"><span>选择团队成员</span><span>仓库权限</span></div><div class="member-editor-list">${state.agents.map((agent) => {
    const member = members.get(agent.id);
    const selectedRole = member?.role || agent.role;
    const selectedPermissions = member ? JSON.parse(member.permissions_json || '[]') : ['repo:read', ...(selectedRole === 'Reviewer' || selectedRole === 'QA' ? [] : ['repo:write'])];
    const web = agent.provider === 'gemini-web';
    return `<div class="member-editor-row"><label class="member-check"><input type="checkbox" name="member:${esc(agent.id)}" ${member || !team && agent.mode !== 'manual' ? 'checked' : ''} /><span class="check-ui">${icon('check')}</span><span class="avatar avatar-small">${brand(agent.provider, agent.name)}</span>
      <span class="member-editor-name"><b>${esc(agent.name)}</b><small>${web ? '需要手动转发' : agent.mode === 'manual' ? manualLabel(agent) : esc(agent.provider)}</small></span></label>
      <select name="role:${esc(agent.id)}" class="member-role-select">${roles.map((role) => `<option value="${role}" ${role === selectedRole ? 'selected' : ''}>${role}</option>`).join('')}</select>
      <label class="permission-check" title="${web ? '只读' : '允许在项目 Worktree 中修改文件'}"><input type="checkbox" name="write:${esc(agent.id)}" ${web ? 'disabled' : selectedPermissions.includes('repo:write') ? 'checked' : ''} /><span>读写</span></label>
       ${agent.mode !== 'manual' ? `<button type="button" class="text-button" data-action="copy-member" data-id="${esc(agent.id)}">${icon('plus')}${tr('Duplicate','复制成员')}</button>
         <label class="team-model">团队模型${modelPicker(`model:${agent.id}`,agent.provider,member?.model_override,agent.model || translateText('沿用 Agent 设置'))}</label>` : ''}</div>`;
  }).join('')}</div><div class="modal-footnote">${tr('Team workflows need a CLI lead, a worker with write access and a separate reviewer or QA. Manual members with work intake can be workers and get tasks first.', '团队流程需要 CLI 主控、可写的执行成员和独立的审核或 QA 成员。开启收件口的人工成员可以担任执行成员，并优先领取任务。')}</div><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">取消</button><button type="submit" class="button button-primary">${team ? '保存团队设置' : '创建团队'}${icon('arrow')}</button></div></form>`;
}

function setupTeamEditor() {
  const form = document.querySelector('#team-form');
  for (const row of form.querySelectorAll('.member-editor-row')) {
    const id = row.querySelector('.member-check input').name.slice(7);
    row.dataset.member = id;
    row.querySelector('.member-editor-name b').textContent = teamDisplayName(agentById(id));
  }
  form.querySelector('.member-editor-head').innerHTML = `<span>${tr('Members & repository access','成员及仓库权限')}</span><span id="member-count"></span>`;
  form.querySelector('.member-editor-head').insertAdjacentHTML('beforebegin',`<div class="team-leaders">${tr('Leadership is included in the count. One agent can hold both positions. Duplicate a CLI to assign a separate role and model.', '人数包含负责人，同一成员兼任两职只计一次。复制 CLI 成员即可分配独立角色和模型。')}</div>`);
  for (const select of form.querySelectorAll('.form-grid select')) {
    for (const opt of select.options) if (opt.value) opt.textContent=teamDisplayName(agentById(opt.value));
  }
  syncTeamEditor(form);
}

function syncTeamEditor(form) {
  const lead = form.elements.orchestrator_agent_id.value;
  const dispatcher = form.elements.dispatcher_agent_id.value;
  let count = 0;
  for (const row of form.querySelectorAll('[data-member]')) {
    const id = row.dataset.member;
    const check = row.querySelector('.member-check input[type=checkbox]');
    const role = row.querySelector('.member-role-select');
    const leadership = id===lead ? 'Main Orchestrator' : id===dispatcher ? 'Dispatcher' : '';
    if (leadership) { check.checked=true; role.value=leadership; }
    else if (['Main Orchestrator','Dispatcher'].includes(role.value)) role.value='Worker';
    check.disabled = Boolean(leadership || row.dataset.copyOf);
    role.disabled = Boolean(leadership || !check.checked);
    for (const option of role.options) option.disabled = ['Main Orchestrator','Dispatcher'].includes(option.value) && !leadership;
    const custom = row.querySelector('.model-picker input');
    if (custom) custom.required = !custom.disabled && check.checked;
    if (check.checked) count++;
  }
  form.querySelector('#member-count').textContent = leadershipCount(count,[lead,dispatcher]);
}

function copyMember(id) {
  const form = document.querySelector('#team-form');
  const source = form.querySelector(`[data-member="${CSS.escape(id)}"]`);
  const agent = agentById(id);
  const copy = `copy:${crypto.randomUUID()}`;
  const nameBase = teamDisplayName(agent);
  const names = new Set([...state.agents.map(a=>a.name),...[...form.querySelectorAll('.copy-name')].map(e=>e.value)]);
  let n=2;
  while (names.has(`${nameBase} ${n}`)) n++;
  const name = `${nameBase} ${n}`;
  const model = pickedModel(new FormData(form),`model:${id}`) || agent.model;
  const row = source.cloneNode(true);
  row.dataset.member=copy; row.dataset.copyOf=id; row.classList.add('is-copy');
  const member = row.querySelector('.member-check');
  const wrapper = document.createElement('div'); wrapper.className='member-check';
  wrapper.innerHTML=`<input type="checkbox" name="member:${copy}" checked disabled /><span class="check-ui">${icon('check')}</span><span class="avatar avatar-small">${brand(agent.provider,agent.name)}</span><input aria-label="${tr('Copy name','成员副本名称')}" class="copy-name" value="${esc(name)}" required maxlength="100" />`;
  member.replaceWith(wrapper);
  const role = row.querySelector('.member-role-select');
  role.name=`role:${copy}`; role.value='Worker';
  const access=row.querySelector('.permission-check input'); access.name=`write:${copy}`; access.checked=true;
  const remove=row.querySelector('[data-action=copy-member]');
  remove.dataset.action='remove-copy'; remove.dataset.id=copy; remove.textContent=tr('Remove','移除');
  row.querySelector('.team-model').innerHTML=`${translateText('团队模型')}${modelPicker(`model:${copy}`,agent.provider,model,tr('Use agent settings','沿用 Agent 设置'))}`;
  source.after(row);
  for (const select of form.querySelectorAll('.form-grid select')) select.add(new Option(name,copy));
  syncTeamEditor(form);
  row.scrollIntoView({block:'nearest'}); row.querySelector('.copy-name').select();
}

// Unsent text survives the refreshes that arrive while the dialog is open.
const intakeDraft = id => state.intake?.id === id ? state.intake : (state.intake = { id, report: null, patch: '' });

function intakePanel(task, agent) {
  if (task.status !== 'waiting_member') return '';
  const draft = intakeDraft(task.id);
  const report = draft.report ?? task.intake_report ?? '';
  return `<section class="web-handoff intake">
    <h3>${brand(agent?.provider, task.agent_name)} ${tr('Work outside the Hub','Hub 外成员交稿')}</h3>
    <p>${tr('1. Give the member the package. It holds BRIEF.md and the current files.','1. 把工作包交给成员，里面有任务说明 BRIEF.md 和当前文件。')}</p>
    <div><a class="button button-secondary" href="/api/tasks/${encodeURIComponent(task.id)}/package" download>${icon('folder')}${tr('Download package','下载工作包')}</a>
      <button type="button" class="button button-secondary" data-action="copy-task-brief" data-id="${esc(task.id)}">${tr('Copy brief only','只复制任务说明')}</button></div>
    <p>${tr('2. Bring the result back as a ZIP or a patch. Editing the worktree directly also works.','2. 把成果带回来，ZIP 或补丁都可以，也可以直接改工作区里的文件。')}</p>
    <div><label class="button button-secondary">${icon('plus')}${tr('Import ZIP','导入 ZIP')}<input type="file" accept=".zip,application/zip" data-intake-zip="${esc(task.id)}" hidden></label>
      ${task.intake_undo ? `<button type="button" class="button button-quiet" data-action="undo-import" data-id="${esc(task.id)}">${tr('Undo last import','撤销上次导入')}</button>` : ''}</div>
    <details ${draft.patch ? 'open' : ''}><summary>${tr('Paste a patch','粘贴补丁')}</summary><form id="intake-patch-form"><textarea name="patch" data-intake-draft="patch" rows="5" spellcheck="false" placeholder="diff --git …" required>${esc(draft.patch)}</textarea>
      <button class="button button-secondary">${tr('Apply patch','应用补丁')}</button></form></details>
    ${draft.notice ? `<p class="intake-notice" translate="no">${esc(draft.notice)}</p>` : ''}
    <p>${tr('3. Check the files under Git changes, then hand in with the member’s report.','3. 在「Git 变更」里看一眼文件，再附上成员的报告交稿。')}</p>
    <form id="intake-submit-form"><textarea name="report" data-intake-draft="report" rows="5" placeholder="${tr('What changed, which checks ran, what is left open','改了什么、跑过哪些检查、还剩什么')}" required>${esc(report)}</textarea>
      <button class="button button-primary">${task.stage === 'part' ? tr('Hand in this part','提交这一部分') : tr('Hand in for check and review','提交检查和审核')}</button></form></section>`;
}

function geminiHandoff(task, detail) {
  const context = (detail?.messages || []).map(m => `${m.sender}: ${m.body}`).join('\n\n');
  const brief = [`Project: ${task.project_name}`, `Task: ${task.title}`, task.description, context].filter(Boolean).join('\n\n');
  return `<section class="web-handoff">
    <h3>${brand('gemini-web')} Gemini Web · 需要手动转发</h3>
    <p>复制任务说明并粘贴到 Gemini Web，再将回复粘贴回这里。</p>
    <textarea id="gemini-brief" aria-label="任务说明" rows="4" readonly>${esc(brief)}</textarea>
    <div><button type="button" class="button button-secondary" data-action="copy-brief">复制任务说明</button>
    <a class="button button-secondary" href="https://gemini.google.com/app" target="_blank" rel="noreferrer">打开 Gemini Web ${icon('external')}</a></div>
    <form id="gemini-reply-form"><textarea name="reply" rows="3" placeholder="粘贴 Gemini Web 的回复…" required></textarea>
    <button class="button button-primary">保存回复</button></form></section>`;
}

const stageNames = { check: '自动检查', plan: '规划', part: '分工实施', implement: '实施', integrate: '合并集成', qa: 'QA', review: '复核', approval: '人工验收' };
function workflowStages(task, team) {
  if (!task.stage || task.parent_id) return null;
  const approved = task.status === 'completed';
  const current = approved || task.status === 'awaiting_approval' || ['merge','close','commit'].includes(task.delivery_state) ? 'approval' : task.status === 'waiting_parts' ? 'part' : task.stage;
  const hasQA = task.stage === 'qa' || task.runs?.some(r => r.stage === 'qa') || (!approved && ['plan','part','implement','integrate'].includes(current)
    && ['QA','Reviewer'].every(role => team?.members.some(m => m.enabled && m.mode === 'cli' && m.role === role)));
  const split = task.wave > 0;
  const stages = Object.keys(stageNames).filter(stage => stage === 'check' ? false : stage === 'qa' ? hasQA : ['part','integrate'].includes(stage) ? split
    : stage !== 'implement' || !split || current === 'implement');
  return { stages, current, approved };
}
function workflowPath(task, team) {
  const path = workflowStages(task, team);
  if (!path) return '';
  const { stages, current, approved } = path;
  return `<div class="workflow-path">${stages.map((stage,i) => {
    const done = approved || i < stages.indexOf(current);
    return `<span class="${done ? 'done' : stage === current ? 'current' : ''}">${done ? icon('check') : `<b>${i+1}</b>`}${stageNames[stage]}</span>`;
  }).join('')}${task.rework_limit || task.rework_count ? `<small>自动返工 ${task.rework_count}/${task.rework_limit}</small>` : ''}
  </div>`;
}

function runHistory(runs = []) {
  return runs.map((run, index) => `<details class="run-details" data-run="${esc(run.id)}" ${index === 0 ? 'open' : ''}>
    <summary><span class="avatar avatar-small">${brand(run.provider, run.agent_name)}</span>
      <strong>${esc(teamDisplayName({name:run.agent_name}))}${stageNames[run.stage] ? ` · ${stageNames[run.stage]}` : ''}</strong><span>${esc(run.model)}</span><span>${esc(getStatus(run.status)[0])}</span></summary>
    <pre class="run-log">${esc(readableRunLog(run.output))}</pre></details>`).join('');
}

function renderTaskModal(taskId) {
  const task = state.taskDetail?.id === taskId ? state.taskDetail : state.tasks.find((item) => item.id === taskId);
  const root = document.querySelector('#modal-root');
  if (!task) { root.innerHTML = ''; state.modalTaskId = null; return; }
  const [status, tone] = taskStatus(task);
  const detail = state.taskDetail?.id === taskId ? state.taskDetail : null;
  const selectedAgent = agentById(task.agent_id);
  const web = selectedAgent?.provider === 'gemini-web';
  const manualAgent = !web && selectedAgent?.mode === 'manual';
  const intake = manualAgent && !!selectedAgent.intake;
  const canRun = (task.check_pending || selectedAgent?.enabled && (selectedAgent.mode === 'cli' || intake)) && ['draft', 'paused', 'failed', 'changes_requested', 'awaiting_review'].includes(task.status);
  const taskProject = state.projects.find((project) => project.id === task.project_id);
  const approval = state.approvals.find(a=>a.status==='pending' && a.task_id===taskId && a.kind!=='github_comment');
  const taskTeam = state.teams.find((team) => team.id === taskProject?.team_id);
  const reviewers = (taskTeam?.members || state.agents).filter((agent) => ['Reviewer', 'QA'].includes(agent.role) && agent.mode !== 'manual' && agent.enabled);
  const scrollTop = root.querySelector('.detail-scroll')?.scrollTop || 0;
  const expanded = new Map([...root.querySelectorAll('.run-details')].map(node => [node.dataset.run, node.open]));
  const active = root.contains(document.activeElement) && document.activeElement.matches('input, textarea')
    ? { form: document.activeElement.form?.id, name: document.activeElement.name, value: document.activeElement.value,
      start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd }
    : null;
  root.classList.toggle('is-refresh', !!root.querySelector('.task-detail-modal'));
  root.innerHTML = `<div class="modal-backdrop" data-action="close-modal"><section class="modal-card task-detail-modal" role="dialog" aria-modal="true" aria-labelledby="task-title"><div class="modal-header"><div>${task.parent_id ? `<button class="text-button parent-link" data-action="task-detail" data-id="${esc(task.parent_id)}">${tr('Back to parent task','返回主任务')}</button>` : ''}<div class="eyebrow">${task.source === 'github' ? `Issue #${task.issue_number}` : tr('Task','任务')} · ${esc(task.project_name)}</div><h2 id="task-title" translate="no">${esc(task.title)}</h2><div class="detail-meta"><span class="status-badge ${tone}"><i></i>${status}</span><span>${esc(teamDisplayName({name:task.agent_name}) || '待分配')}</span><span>${fullDate(task.updated_at)}</span></div></div><button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close')}</button></div>
       <div class="detail-scroll">${workflowPath(task, taskTeam)}${deliveryInfo(task)}${stopReasons()[task.stop_reason] ? `<div class="stop-reason">${stopReasons()[task.stop_reason]}</div>` : ''}${ownerCheckPanel(task, taskProject)}<div class="detail-description" ${task.description ? 'translate="no"' : ''}>${esc(task.description || '尚无任务说明。')}</div>${partsSection(task)}${task.branch ? `<div class="branch-strip"><span>${icon('layers')}${esc(task.branch)}</span><span>${esc(task.worktree)}</span></div>` : ''}
       ${web ? geminiHandoff(task, detail) : ''}${intakePanel(task, selectedAgent)}
      <div class="detail-section-title"><strong>协作消息</strong><span>${detail?.messages?.length ?? '—'} 条</span></div><div class="detail-messages">${(detail?.messages || []).map((message) => `<div class="message-bubble ${message.sender === 'Human Owner' ? 'human' : ''}"><span><b>${esc(message.sender)}</b><small>${dateLabel(message.created_at)}</small></span><p>${esc(message.body)}</p></div>`).join('') || '<div class="empty-inline">任务消息会保存在本地，交接时自动进入 Agent 上下文。</div>'}</div>
      <form id="message-form" class="message-form"><input name="body" placeholder="给 Agent 留言或补充交接要求…" /><button class="button button-secondary button-small">发送</button></form>
       ${web && !detail?.runs?.length ? '' : `<div class="detail-section-title"><strong>运行日志</strong><span>${detail?.runs?.length || 0} 次运行</span></div>${runHistory(detail?.runs) || `<pre class="run-log">${esc(readableRunLog())}</pre>`}`}
      ${detail?.events?.length ? `<div class="detail-section-title"><strong>任务审计</strong><span>${detail.events.length} 条</span></div><div class="detail-event-list">${detail.events.slice(0, 8).map((event) => `<div><i></i><span><b>${esc(event.actor)}</b> ${esc(eventDetail(event))}</span><time>${dateLabel(event.created_at)}</time></div>`).join('')}</div>` : ''}</div>
      <div class="detail-actions">${manualAgent && !intake && !task.worktree ? `<button class="button button-primary" data-action="prepare-task" data-id="${esc(task.id)}">${icon('layers')}准备隔离 Worktree</button>` : ''}${manualAgent && task.worktree && selectedAgent?.provider === 'antigravity' ? `<button class="button button-primary" data-action="open-antigravity" data-id="${esc(task.id)}">${icon('external')}在 Antigravity IDE 打开</button>` : ''}${manualAgent && task.worktree && selectedAgent?.provider === 'cursor' ? `<button class="button button-primary" data-action="open-cursor" data-id="${esc(task.id)}">${icon('external')}在 Cursor 打开</button>` : ''}${manualAgent && task.worktree && ['qoder', 'zcode'].includes(selectedAgent?.provider) ? `<button class="button button-primary" data-action="open-editor" data-provider="${esc(selectedAgent.provider)}" data-id="${esc(task.id)}">${icon('external')}在 ${selectedAgent.provider === 'qoder' ? 'Qoder' : 'ZCode'} 打开</button>` : ''}${manualAgent && task.worktree && !['antigravity', 'cursor', 'qoder', 'zcode'].includes(selectedAgent?.provider) ? `<button class="button button-primary" data-action="open-folder" data-id="${esc(task.id)}">${icon('folder')}在文件管理器打开</button>` : ''}${canRun ? `<button class="button button-primary" data-action="run-task" data-id="${esc(task.id)}">${icon('play')}${task.check_pending ? tr('Run the check','运行自动检查') : task.status === 'failed' ? '重试任务' : '派遣 Agent'}</button>` : ''}${task.status === 'running' ? `<button class="button button-secondary" data-action="pause-task" data-id="${esc(task.id)}">${icon('pause')}暂停</button><button class="button button-quiet danger-text" data-action="cancel-task" data-id="${esc(task.id)}">取消任务</button>` : ''}${['queued', 'failed', 'paused', 'draft', 'waiting_parts', 'waiting_member'].includes(task.status) ? `<button class="button button-quiet danger-text" data-action="cancel-task" data-id="${esc(task.id)}">取消</button>` : ''}
      ${taskProject?.auto_pipeline && canRun && !task.parent_id && ['draft','failed','changes_requested'].includes(task.status) ? `<button class="button button-secondary" data-action="run-pipeline" data-id="${esc(task.id)}">运行团队流程</button>${parallelReady() ? `<button class="button button-secondary" data-action="run-parallel" data-id="${esc(task.id)}">运行并行团队流程</button>` : ''}` : ''}
      ${task.status === 'awaiting_review' && reviewers.length ? `<select class="select-control reviewer-select" id="review-agent-${esc(task.id)}">${reviewers.map((agent) => `<option value="${esc(agent.agent_id || agent.id)}">${esc(agent.name)}</option>`).join('')}</select><button class="button button-secondary" data-action="review-task" data-id="${esc(task.id)}">请求独立审计</button>` : ''}
      ${!task.delivery_state && ['awaiting_review','awaiting_approval','completed'].includes(task.status) && task.source === 'github' ? `<button class="button button-secondary" data-action="publish-task" data-id="${esc(task.id)}">申请发布评论</button>` : ''}
      ${task.branch && selectedAgent?.provider === 'antigravity' && !manualAgent ? `<button class="button button-quiet" data-action="open-antigravity" data-id="${esc(task.id)}">在 Antigravity IDE 打开</button>` : ''}
      ${task.branch ? `<button class="button button-secondary" data-action="task-git" data-id="${esc(task.id)}">${icon('branch')}${tr('Git changes','Git 变更')}</button>` : ''}
      ${task.pr_url ? `<a class="button button-secondary" href="${esc(task.pr_url)}" target="_blank" rel="noreferrer">${tr('Open PR','查看 PR')}${icon('external')}</a>` : ''}
      ${!task.parent_id && !task.delivery_state && task.branch && task.github_repo && ['awaiting_review','awaiting_approval','completed'].includes(task.status) ? `<button class="button button-secondary" data-action="create-pr" data-id="${esc(task.id)}">${icon('github')}${task.pr_url ? tr('Update PR','更新 PR') : tr('Commit, push & create PR','提交、推送并创建 PR')}</button>` : ''}
      ${!task.delivery_state && !['completed','cancelled','running','waiting_parts'].includes(task.status) ? `<button class="button button-quiet" data-action="reassign-task" data-id="${esc(task.id)}">重新分配</button>` : ''}
      ${task.status==='delivery_failed'?`<button class="button button-primary" data-action="retry-delivery" data-id="${esc(task.id)}">${tr('Retry delivery','重试交付')}</button>`:''}
      ${task.status==='delivery_failed' && task.delivery_state!=='close' && task.delivery_tree?`<button class="button button-secondary" data-action="revise-delivery" data-id="${esc(task.id)}">${tr('Send back to worker','退回返工')}</button>`:''}
      ${task.status==='completed' && !task.delivery_state && task.pr_url?`<button class="button button-primary" data-action="finish-delivery" data-id="${esc(task.id)}">${task.issue_number?tr(`Merge & close #${task.issue_number}`,`合并并关闭 #${task.issue_number}`):tr('Merge PR','合并 PR')}</button>`:''}
      ${task.status==='completed' && task.issue_number && !task.issue_closed && !task.delivery_state && !task.stage && !task.pr_url?`<button class="button button-secondary" data-action="finish-report" data-id="${esc(task.id)}">${tr(`Report only · close #${task.issue_number}`,`仅报告 · 关闭 #${task.issue_number}`)}</button>`:''}
      ${approval ? decisionButtons(approval) : ''}</div></section></div>`;
  for (const node of root.querySelectorAll('.run-details')) if (expanded.has(node.dataset.run)) node.open = expanded.get(node.dataset.run);
  const detailScroll = root.querySelector('.detail-scroll');
  if (detailScroll) detailScroll.scrollTop = scrollTop;
  if (active) {
    const next = root.querySelector(`#${CSS.escape(active.form)} [name="${CSS.escape(active.name)}"]`);
    if (next) {
      next.value = active.value;
      next.focus({ preventScroll: true });
      if (active.start !== null && active.end !== null) next.setSelectionRange(active.start, active.end);
    }
  }
  translateDom(root);
}

async function loadTaskDetail(taskId, render = true) {
  try {
    const detail = await request(`/api/tasks/${encodeURIComponent(taskId)}`);
    if (state.modalTaskId !== taskId) return;
    state.taskDetail = detail;
    if (render && state.modalTaskId === taskId) renderTaskModal(taskId);
  } catch (error) { toast(error.message, 'error'); }
}

function setPage(page) {
  state.page = page;
  state.ask.open = false;
  window.scrollTo(0,0);
  state.modal = null;
  state.modalTaskId = null;
  renderApp();
  if (page === 'github' && state.projectId) void loadPulls(false);
}

async function loadPulls(withToast = true) {
  const project = selectedProject();
  if (!project?.github_repo) return;
  try {
    const pulls = await request(`/api/projects/${encodeURIComponent(project.id)}/pulls`);
    if (project.id !== selectedProject()?.id) return;
    state.pulls = pulls;
    renderApp();
    if (withToast) toast(`已载入 ${state.pulls.length} 个 Pull Request`, 'success');
  } catch (error) { toast(error.message, 'error'); }
}

function openModal(type, id = '') {
  state.modalTaskId = null;
  if (type === 'task') state.newTaskProjectId = state.projectId || state.projects[0]?.id || '';
  state.modal = { type, id };
  renderModal(type);
  if (type === 'task') syncTaskDispatchMode();
}

// A refresh redraws the open task, so keep what is typed but not saved.
function keepOwnerDraft({ elements }) {
  state.ownerDraft[elements.task_id.value] = { owner_check: elements.owner_check.checked, owner_steps: elements.owner_steps.value, owner_record: elements.owner_record.value };
}

function syncTaskDispatchMode() {
  const agentId = document.querySelector('#task-agent-select')?.value;
  const selected = agentById(agentId);
  const start = document.querySelector('#task-form [name="start_now"]');
  const startLabel = start?.parentElement?.querySelector('span:last-child');
  const submitButton = document.querySelector('#task-form button[type="submit"]');
  if (!start || !startLabel || !submitButton) return;
  const web = selected?.provider === 'gemini-web';
  document.querySelector('#task-form .modal-footnote').textContent = translateText(agentId === 'pipeline' ? '按团队流程执行文件变更，最终由你验收。' : agentId === 'parallel' ? '主控拆分任务，多个成员同时开发，合并后再审核，最终由你验收。' : web ? '仅支持手动转发。打开任务详情，复制说明到 Gemini Web，再粘贴回复。' : '开始执行会在项目中创建独立 Git Worktree。Agent 完成后，任务进入人工验收。');
  if (['pipeline','parallel'].includes(agentId) && state.projects.find(p=>p.id===state.newTaskProjectId)?.auto_delivery) {
    document.querySelector('#task-form .modal-footnote').textContent=tr('Your team will review the changes and open a PR automatically. Accept to merge, or send it back for revision.', '团队将自动审核变更、提交并创建 PR。你只需要验收合并，或退回返工。');
  }
  if (state.projects.find(p => p.id === document.querySelector('#task-project-select').value)?.auto_accept) {
    document.querySelector('#task-form .modal-footnote').textContent = tr('A reviewer who did not write the work accepts it and Agent Hub commits it. The task only stops for you when a decision is yours.', '由没有参与编写的审核人验收，提交由 Agent Hub 完成。只有必须由你决定时才会停下。');
  }
  if (selected?.mode === 'manual' && !selected.intake) {
    start.checked = false;
    start.disabled = true;
    startLabel.textContent = translateText(web ? '手动转发：在任务详情中复制说明' : '人工接力：创建后手动打开隔离工作区');
    submitButton.innerHTML = `${translateText('创建人工接力任务')}${icon('arrow')}`;
  } else {
    const wasDisabled = start.disabled;
    start.disabled = false;
    if (wasDisabled) start.checked = true;
    startLabel.textContent = translateText('创建后立即放入持久化队列');
    submitButton.innerHTML = `${translateText(!start.checked ? '保存草稿' : ['pipeline','parallel'].includes(agentId) ? '执行团队流程' : '创建并派遣')}${icon('arrow')}`;
  }
}

function syncAgentMode(changed = false) {
  const form = document.querySelector('#agent-form');
  const provider = form?.elements.namedItem('provider');
  const manual = form?.elements.namedItem('manual');
  if (!provider || !manual) return;
  const web = provider.value === 'gemini-web';
  const manualOnly = web || ['custom', 'qoder', 'zcode'].includes(provider.value) || provider.value === 'cursor' && !state.health?.tools?.cursor_cli?.authenticated;
  if (manualOnly || changed) manual.checked = manualOnly;
  manual.disabled = manualOnly;
  form.querySelector('#intake-option').hidden = web || !manual.checked;
  form.elements.command.required = !manual.checked;
  for (const name of ['command', 'model', 'fallback_model']) {
    const field = form.elements.namedItem(name);
    field.disabled = web;
    field.closest('label').hidden = web;
  }
  const note = form.querySelector('.modal-footnote');
  note.dataset.defaultText ||= note.textContent;
  note.textContent = web ? translateText('仅支持手动转发。打开任务详情，复制说明到 Gemini Web，再粘贴回复。') : note.dataset.defaultText;
  if (changed) {
    const defaults = { antigravity: 'agy', workbuddy: 'codebuddy', cursor: 'cursor-agent', 'gemini-web': '', custom: '' };
    form.elements.command.value = (runtimeForAgent({provider:provider.value})?.path || defaults[provider.value]) ?? provider.value;
    for (const picker of form.querySelectorAll('.model-picker')) {
      picker.dataset.provider = provider.value;
      picker.querySelector('select').value = '';
      const input=picker.querySelector('input'); input.value=''; input.required=false; input.hidden=input.disabled=true;
    }
    if (web && !form.elements.name.value) form.elements.name.value = 'Gemini Web';
    if (!web && form.elements.name.value === 'Gemini Web') form.elements.name.value = '';
  }
  refreshModelChoices(form);
}

async function act(action, id = '', element = null) {
  try {
    if (action === 'page') return setPage(element.dataset.page);
    if (action === 'all-tasks') { state.taskSearch = ''; state.filterProjectId = ''; return setPage('tasks'); }
    if (action === 'project-team') { state.selectedTeamId = selectedProject()?.team_id; return setPage('teams'); }
    if (action === 'ask-project') {
      if (askScope() !== state.projectId) resetAsk(null);
      return act('ask-open');
    }
    if (action === 'theme') {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem('agent-hub-theme', state.theme);
      return renderApp();
    }
    if (action === 'language') {
      state.language = state.language === 'zh-CN' ? 'en' : 'zh-CN';
      localStorage.setItem('agent-hub-language', state.language);
      return renderApp();
    }
    if (action === 'new-project') return openModal('project');
    if (action === 'new-github-project') {
      const teams = state.teams.map(t=>({...t,label:teamLabel(t),ready:workflowReady(t)}));
      const preferred = teams.find(t=>t.id===state.selectedTeamId && t.ready) || teams.find(t=>t.ready);
      return await openGitHubProject({request,teams,teamId:preferred?.id || state.selectedTeamId,esc,tr,icon,
        connected:async project=>{
          await loadAll({render:false});
          await act('select-project',project.id);
          toast(tr('GitHub project connected','GitHub 项目已连接'),'success');
          openModal('task');
        }});
    }
    if (action === 'duplicate-agent') { openModal('edit-team',state.selectedTeamId); return copyMember(id); }
    if (action === 'copy-member') return copyMember(id);
    if (action === 'remove-copy') {
      const form = element.form;
      element.closest('[data-member]').remove();
      for (const option of form.querySelectorAll('.form-grid option')) if (option.value===id) option.remove();
      return syncTeamEditor(form);
    }
    if (action === 'edit-project') return openModal('edit-project', id);
    if (action === 'enable-delivery') {
      const project = state.projects.find(p=>p.id===id);
      if (!workflowReady(state.teams.find(t=>t.id===project.team_id))) {
        openModal('edit-project',id);
        const form=document.querySelector('#project-form');
        const ready=state.teams.find(workflowReady);
        if (ready) form.elements.team_id.value=ready.id;
        form.elements.auto_delivery.click();
        form.elements.team_id.focus();
        toast(tr('Choose a team with a CLI lead, worker and reviewer.','选择包含 CLI 主控、执行成员和审核成员的团队。')); return;
      }
      await request(`/api/projects/${encodeURIComponent(id)}`,{method:'PATCH',body:{auto_delivery:true,auto_pipeline:true,rework_limit:2}});
      await loadAll(); return toast(tr('Automatic delivery enabled','已开启自动交付'),'success');
    }
    if (['retry-delivery','finish-delivery','revise-delivery','finish-report'].includes(action)) {
      const note=action==='revise-delivery' ? await revisionNote(state.taskDetail?.title) : '';
      if (note===null) return;
      await request(`/api/tasks/${encodeURIComponent(id)}/${action}`,{method:'POST',body:{note}});
      await loadAll(); await loadTaskDetail(id); return;
    }
    if (action === 'new-task') return openModal('task');
    if (action === 'new-agent') return openModal('agent');
    if (action === 'edit-agent') return openModal('edit-agent', id);
    if (action === 'remove-agent') {
      const agent = agentById(id);
      if (!agent) return toast('Agent not found', 'error');
      if (!confirm(`${translateText('移除 ')}${agent.name}${translateText(' 吗？已分配任务将取消分配，运行记录会保留。')}`)) return;
      const result = await request(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.modal = null;
      toast(`Agent removed${result.unassignedTasks ? ` · Unassigned ${result.unassignedTasks} tasks` : ''}`, 'success');
      await loadAll();
      return;
    }
    if (action === 'new-team') return openModal('team');
    if (action === 'edit-team') return openModal('edit-team', id);
    if (action === 'close-modal') { state.modal = null; state.modalTaskId = null; document.querySelector('#modal-root').innerHTML = ''; return; }
    if (action === 'task-detail') {
      state.modal = null; state.modalTaskId = id; state.taskDetail = null;
      await loadTaskDetail(id); return;
    }
    if (action === 'select-project') {
      if (state.projectId !== id) resetAsk(null);
      state.projectId = id;
      state.selectedTeamId = selectedProject()?.team_id || '';
      state.filterProjectId = id;
      state.taskSearch = '';
      state.pulls = [];
      if (element?.id !== 'project-switch') state.page = 'tasks';
      localStorage.setItem('agent-hub-project', id);
      renderApp();
      if (state.page === 'github') void loadPulls(false);
      return;
    }
    if (action === 'copy-task-brief') {
      const { brief } = await request(`/api/tasks/${encodeURIComponent(id)}/brief`);
      await navigator.clipboard.writeText(brief);
      return toast(tr('Brief copied','任务说明已复制'), 'success');
    }
    if (action === 'undo-import') {
      await request(`/api/tasks/${encodeURIComponent(id)}/undo-import`, { method: 'POST' });
      if (state.intake) state.intake.report = state.intake.notice = null;
      await loadTaskDetail(id); return toast(tr('Import undone','已撤销导入'), 'success');
    }
    if (action === 'copy-brief') {
      const brief = document.querySelector('#gemini-brief');
      try { await navigator.clipboard.writeText(brief.value); toast('已复制任务说明', 'success'); }
      catch { brief.select(); toast('请手动复制选中的说明。'); }
      return;
    }
    if (['run-task','run-pipeline','run-parallel'].includes(action)) {
      await request(`/api/tasks/${encodeURIComponent(id)}/run`, { method: 'POST', body: { pipeline: action !== 'run-task', parallel: action === 'run-parallel' } });
      toast('任务已进入持久化队列', 'success'); await loadAll({ render: false }); state.modalTaskId = id; await loadTaskDetail(id, false); renderApp(); return;
    }
    if (action === 'prepare-task') {
      await request(`/api/tasks/${encodeURIComponent(id)}/prepare`, { method: 'POST', body: {} });
      toast('隔离 Worktree 已准备好', 'success'); await loadAll({ render: false }); state.modalTaskId = id; await loadTaskDetail(id, false); renderApp(); return;
    }
    if (action === 'pause-task') {
      await request(`/api/tasks/${encodeURIComponent(id)}/pause`, { method: 'POST', body: {} }); toast('已发送暂停请求'); await loadAll(); state.modalTaskId = id; await loadTaskDetail(id, false); renderApp(); return;
    }
    if (action === 'cancel-task') {
      if (!confirm(translateText('取消任务并保留其 Worktree 供检查？'))) return;
      await request(`/api/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }); toast('任务已取消', 'success'); await loadAll(); state.modalTaskId = id; await loadTaskDetail(id, false); renderApp(); return;
    }
    if (action === 'review-task') {
      const select = document.querySelector(`#review-agent-${CSS.escape(id)}`);
      await request(`/api/tasks/${encodeURIComponent(id)}/review`, { method: 'POST', body: { agent_id: select?.value } });
      toast('已请求 Reviewer 独立审计', 'success'); await loadAll(); state.modalTaskId = id; await loadTaskDetail(id, false); renderApp(); return;
    }
    if (action === 'publish-task') {
      await request(`/api/tasks/${encodeURIComponent(id)}/publish`, { method: 'POST', body: {} });
      state.modalTaskId = null; state.modal = null; toast('发布请求已进入人工审批中心', 'success'); await loadAll(); return;
    }
    if (['task-git','project-git','create-pr'].includes(action)) {
      return openGit({ id, scope: action === 'project-git' ? 'projects' : 'tasks', publish: action === 'create-pr',
        request, tr, esc, icon, onChange: async () => {
          await loadAll({render: !state.modalTaskId});
          if (state.modalTaskId === id) await loadTaskDetail(id);
          if (state.page === 'github') void loadPulls(false);
        } });
    }
    if (action === 'open-antigravity') {
      await request(`/api/tasks/${encodeURIComponent(id)}/open-antigravity`, { method: 'POST', body: {} }); toast('已在 Antigravity IDE 打开 Worktree', 'success'); return;
    }
    if (action === 'open-cursor') {
      await request(`/api/tasks/${encodeURIComponent(id)}/open-cursor`, { method: 'POST', body: {} }); toast('已在 Cursor 打开隔离 Worktree', 'success'); return;
    }
    if (action === 'open-editor') {
      await request(`/api/tasks/${encodeURIComponent(id)}/open-editor`, { method: 'POST', body: { provider: element.dataset.provider } });
      toast(`已在 ${element.dataset.provider === 'qoder' ? 'Qoder' : 'ZCode'} 打开隔离 Worktree`, 'success'); return;
    }
    if (action === 'open-folder') {
      await request(`/api/tasks/${encodeURIComponent(id)}/open-folder`, { method: 'POST', body: {} }); toast('已在文件管理器中打开隔离 Worktree', 'success'); return;
    }
    if (action === 'reassign-task') return openReassignModal(id);
    if (action === 'decision') return await decide(id, element.dataset.decision);
    if (action === 'sync-github') {
      const project = selectedProject(); if (!project) return toast('先连接 Git 项目', 'error');
      const result = await request(`/api/projects/${encodeURIComponent(project.id)}/sync`, { method: 'POST', body: {} });
      toast(`同步完成 · 新增 ${result.created} · 评论 ${result.commentsAdded}`, 'success'); await loadAll(); return;
    }
    if (action === 'load-pulls') return loadPulls();
    if (action === 'refresh') { state.github = null; await loadAll(); toast('视图已刷新', 'success'); return; }
    if (action === 'scan-health') {
      state.healthBusy = true; renderApp();
      try {
        [state.health, state.github] = await Promise.all([request('/api/health'), request('/api/github/status')]);
        await loadAll({ render: false });
        renderApp(); toast('CLI 环境检测完成', 'success');
      } finally {
        state.healthBusy = false;
        renderApp();
      }
      return;
    }
    const ask = state.ask;
    if (action === 'ask-settings' && ask.settings) return openModal('ask');
    if (action === 'ask-reset') {
      document.querySelector('#ask-form').elements.preset.value = ask.settings.defaultModel;
      return syncAskModel();
    }
    if (action === 'ask-toggle' || action === 'clear-answer' || action === 'ask-open') {
      ask.open = action === 'ask-open' || (action === 'ask-toggle' && !ask.open);
      return renderCommandDock({ focus: ask.open, latest: true });
    }
    if (action === 'ask-clear') { resetAsk(ask.scope); return renderCommandDock({ focus: true }); }
    if (action === 'ask-copy') { await navigator.clipboard.writeText(ask.turns[id].answer); return toast('已复制', 'success'); }
    if (action === 'ask-stop') {
      ask.controller?.abort(); ask.controller = null;
      if (ask.turns.at(-1)?.pending) {
        const pending = ask.turns.pop();
        ask.draft ||= pending.question;
      }
      return renderCommandDock({ focus: true });
    }
    if (action === 'quick-query') return askConsole(element.textContent, element.dataset.query);
    if (action === 'ask-retry') return askConsole(ask.turns[id].question, ask.turns[id].quick);
    if (action === 'toggle-sidebar') {
      localStorage.setItem('agent-hub-sidebar', document.body.classList.toggle('sidebar-compact') ? 'compact' : '');
      renderSidebar(); translateDom(document.querySelector('#sidebar')); return;
    }
  } catch (error) { toast(error.message, 'error'); }
}

function openReassignModal(taskId) {
  const task = state.tasks.find((item) => item.id === taskId);
  const project = state.projects.find((item) => item.id === task?.project_id);
  const team = state.teams.find((item) => item.id === project?.team_id);
  const candidates = team?.members || state.agents.map((agent) => ({ ...agent, agent_id: agent.id, role: agent.role }));
  state.modalTaskId = null;
  state.modal = { type: 'reassign', id: taskId };
  document.querySelector('#modal-root').innerHTML = `<div class="modal-backdrop" data-action="close-modal"><section class="modal-card narrow-modal"><div class="modal-header"><div><h2>重新分配任务</h2></div><button class="icon-button" data-action="close-modal">${icon('close')}</button></div><form id="reassign-form" class="modal-form"><input type="hidden" name="task_id" value="${esc(taskId)}" /><p class="modal-summary">${esc(task?.title || '')}</p><label>选择下一位 Agent<select name="agent_id">${candidates.filter((agent) => agent.enabled).map((agent) => `<option value="${esc(agent.agent_id)}" ${agent.agent_id === task?.agent_id ? 'selected' : ''}>${esc(agent.name)} · ${esc(agent.role)}${agent.mode === 'manual' ? ' · 人工接力' : ''}</option>`).join('')}</select></label><div class="modal-actions"><button type="button" class="button button-quiet" data-action="close-modal">取消</button><button class="button button-primary">保存分配</button></div></form></section></div>`;
  translateDom(document.querySelector('#modal-root'));
}

function noteDialog({ heading, title, label, placeholder, send, lead = '' }) {
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.id='revision-dialog';
    dialog.setAttribute('aria-labelledby','revision-heading');
    dialog.innerHTML=`<form class="modal-form" method="dialog"><h2 id="revision-heading">${heading}</h2>
      <strong translate="no">${esc(title || '')}</strong>${lead}<label>${label}<textarea name="feedback" rows="5" maxlength="6000" autofocus placeholder="${esc(placeholder)}"></textarea></label>
      <div class="modal-actions"><button class="button button-quiet" value="cancel">${tr('Cancel','取消')}</button><button class="button button-primary" value="send">${send}</button></div></form>`;
    dialog.onsubmit=e=>e.stopPropagation();
    dialog.onclose=()=>{resolve(dialog.returnValue==='send'?dialog.querySelector('textarea').value.trim():null);dialog.remove();};
    document.body.append(dialog);dialog.showModal();
  });
}

const revisionNote = title => noteDialog({ heading: tr('Request changes','退回返工'), title, label: tr('What should change?','需要修改什么？'),
  placeholder: tr('Describe what should be different and how to check it.','写下修改内容和新的验收标准。'), send: tr('Send feedback','提交反馈') });
const checkNote = approval => noteDialog({ heading: tr('Record the real-client check','记录实机验收'), title: approval.task_title, lead: ownerSteps(approval), label: tr('What did you see?','结果如何？'),
  placeholder: approval.owner_record || tr('Client version and result','客户端版本与结果'), send: tr('Accept','验收通过') });

async function decide(id, decision) {
  const approval=state.approvals.find(a=>a.id===id);
  const isComment = approval?.kind === 'github_comment';
  const note = decision === 'reject' && !isComment ? await revisionNote(approval?.task_title)
    : decision === 'approve' && !isComment && approval?.owner_check ? await checkNote(approval) : '';
  if (note === null) return;
  await request(`/api/approvals/${encodeURIComponent(id)}/decision`, { method: 'POST', body: { decision, note } });
  const result=decision==='accept-report'?tr('Accepted · closing issue','已验收，正在关闭 Issue')
    : decision==='reject' ? isComment?tr('Comment declined','已拒绝发布评论'):'已要求修改'
    : isComment?'评论已发布到 GitHub':evidenceOf(approval).files && approval.delivery_state!=='ready'?tr('Accepted · writing the commit','已验收，正在提交'):approval?.delivery_state==='ready'?tr('Accepted · merging on GitHub','已验收，正在合并 PR'):'交付已批准';
  toast(result,'success');
  if (state.modalTaskId) await loadTaskDetail(state.modalTaskId,false);
  await loadAll();
}

async function askConsole(text, quick) {
  const ask = state.ask;
  if (ask.controller || !text.trim() || !ask.settings) return;
  const controller = ask.controller = new AbortController();
  const history = ask.turns.filter(t => t.source === 'model').slice(-3).map(({question, answer}) => ({ question, answer }));
  const turn = { question: text.trim(), pending: true, quick };
  ask.open = true;
  ask.turns = [...ask.turns.slice(-7), turn];
  renderCommandDock({ focus: true, latest: true });
  try {
    const result = await request('/api/command', { method: 'POST', signal: controller.signal,
      body: { text, quick, language: state.language, project_id: askScope(), history } });
    Object.assign(turn, result);
  } catch (error) { turn.error = error.message; }
  if (ask.controller !== controller) return;
  turn.pending = false;
  ask.controller = null;
  renderCommandDock({ latest: true });
}

function applyAskSettings(settings) {
  if (state.ask.settings && state.ask.settings.model !== settings.model) resetAsk(state.ask.scope);
  state.ask.settings = settings;
  renderCommandDock();
  if (state.page === 'settings') { renderContent(); translateDom(document.querySelector('#content')); }
}

async function imported(taskId, result) {
  if (result.report) intakeDraft(taskId).report = null;
  intakeDraft(taskId).notice = [tr(`${result.files.length} files changed`,`已改动 ${result.files.length} 个文件`), ...result.warnings].join('\n');
  await loadTaskDetail(taskId);
  toast(tr('Imported','已导入'), 'success');
}

async function importZip(input) {
  const taskId = input.dataset.intakeZip;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  if (file.size > 50 * 1024 * 1024) return toast(tr('The ZIP is larger than 50 MB. Leave out dependencies and build output.','ZIP 超过 50 MB，请去掉依赖和构建产物。'), 'error');
  try {
    const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/import`, { method: 'POST', headers: { 'content-type': 'application/zip' }, body: file });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    await imported(taskId, body);
  } catch (error) { toast(error.message, 'error'); }
}

async function submit(event) {
  event.preventDefault();
  const form = event.target;
  const formId = form.getAttribute('id');
  const data = new FormData(form);
  try {
    if (formId === 'ask-form') {
      const model = data.get('preset') === 'custom' ? data.get('model').trim() : data.get('preset');
      const settings = await request('/api/ask/settings', { method: 'PUT', body: { model } });
      await act('close-modal'); applyAskSettings(settings); toast('模型已保存', 'success'); return;
    }
    if (formId === 'project-form') {
      const editing=state.modal?.type==='edit-project';
      const project = await request(editing?`/api/projects/${encodeURIComponent(state.modal.id)}`:'/api/projects',{method:editing?'PATCH':'POST',body:{
        name:data.get('name'),path:data.get('path'),team_id:data.get('team_id'),github_repo:data.get('github_repo'),base_ref:data.get('base_ref'),
        auto_delivery:data.has('auto_delivery'),auto_accept:data.has('auto_accept'),auto_sync:data.has('auto_sync'),auto_dispatch:data.has('auto_dispatch'),auto_pipeline:data.has('auto_pipeline'),rework_limit:Number(data.get('rework_limit')),
        check_command:data.get('check_command'),check_timeout:Number(data.get('check_timeout')) || 10,
      }});
      if (state.projectId !== project.id) resetAsk(null);
      state.projectId = project.id;
      state.selectedTeamId = project.team_id || '';
      state.projects = state.projects.some((item) => item.id === project.id)
        ? state.projects.map((item) => item.id === project.id ? { ...item, ...project } : item)
        : [{ ...project }, ...state.projects];
      state.modal = null;
      toast('项目已连接', 'success');
      renderApp();
      void loadAll();
      return;
    }
    if (formId === 'task-form') {
      const task = await request('/api/tasks', { method: 'POST', body: {
        project_id: data.get('project_id'), title: data.get('title'), description: data.get('description'), agent_id: data.get('agent_id'), pipeline: ['pipeline','parallel'].includes(data.get('agent_id')), parallel: data.get('agent_id') === 'parallel', priority: data.get('priority'), status: data.has('start_now') ? 'queued' : 'draft',
        ...(data.has('owner_check') ? { owner_check: true, owner_steps: data.get('owner_steps'), owner_record: data.get('owner_record') } : {}),
      } });
      if (state.projectId !== task.project_id) resetAsk(null);
      state.modal = null; state.projectId = task.project_id; state.selectedTeamId = selectedProject()?.team_id || '';
      state.filterProjectId = task.project_id; state.taskSearch = '';
      toast(task.status === 'draft' ? '任务已保存为草稿' : '任务已创建并排入队列', 'success'); await loadAll();
      if (agentById(task.agent_id)?.provider === 'gemini-web') await act('task-detail', task.id);
      return;
    }
    if (formId === 'owner-check-form') {
      const id = data.get('task_id');
      await request(`/api/tasks/${encodeURIComponent(id)}/owner-check`, { method: 'POST', body: { needed: data.has('owner_check'), steps: data.get('owner_steps'), record: data.get('owner_record') } });
      delete state.ownerDraft[id];
      toast(tr('Saved','已保存'), 'success');
      return loadTaskDetail(id, false);
    }
    if (formId === 'agent-form') {
      const id = data.get('id');
      const provider = data.get('provider') || agentById(id)?.provider;
      const payload = { name: data.get('name'), provider, team_id: data.get('team_id') || undefined, role: data.get('role'), model: pickedModel(data,'model'), fallback_model: pickedModel(data,'fallback_model'), command: data.get('command'), mode: form.elements.manual.checked ? 'manual' : 'cli', intake: form.elements.manual.checked && data.has('intake'), enabled: data.has('enabled') };
      await request(id ? `/api/agents/${encodeURIComponent(id)}` : '/api/agents', { method: id ? 'PATCH' : 'POST', body: payload });
      state.modal = null; toast(id ? 'Agent 配置已保存' : 'Agent 已加入团队', 'success'); await loadAll(); return;
    }
    if (formId === 'team-form') {
      const id = data.get('id');
      const members = [...form.querySelectorAll('[data-member]')].filter(row=>row.querySelector('.member-check input').checked).map(row=>{
        const {member:agent_id,copyOf:copy_of}=row.dataset;
        return {agent_id,copy_of,name:row.querySelector('.copy-name')?.value,role:row.querySelector('.member-role-select').value,
          model_override:pickedModel(data,`model:${agent_id}`),permissions:['repo:read',...(data.has(`write:${agent_id}`)?['repo:write']:[])]};
      });
      const payload = { name: data.get('name'), description: data.get('description'), orchestrator_agent_id: data.get('orchestrator_agent_id'), dispatcher_agent_id: data.get('dispatcher_agent_id'), members };
      const team = await request(id ? `/api/teams/${encodeURIComponent(id)}` : '/api/teams', { method: id ? 'PATCH' : 'POST', body: payload });
      state.selectedTeamId = team.id;
      state.teams = state.teams.some((item) => item.id === team.id)
        ? state.teams.map((item) => item.id === team.id ? team : item)
        : [...state.teams, team];
      state.modal = null;
      toast(id ? '团队设置已保存' : 'Agent Team 已创建', 'success');
      renderApp();
      void loadAll();
      return;
    }
    if (formId === 'reassign-form') {
      const taskId = data.get('task_id');
      await request(`/api/tasks/${encodeURIComponent(taskId)}/reassign`, { method: 'POST', body: { agent_id: data.get('agent_id') } });
      state.modal = null; toast('任务已重新分配', 'success'); await loadAll(); state.modalTaskId = taskId; await loadTaskDetail(taskId, false); renderApp(); return;
    }
    if (formId === 'intake-patch-form') {
      const taskId = state.modalTaskId;
      const result = await request(`/api/tasks/${encodeURIComponent(taskId)}/import`, { method: 'POST', body: { patch: data.get('patch') } });
      intakeDraft(taskId).patch = '';
      return await imported(taskId, result);
    }
    if (formId === 'intake-submit-form') {
      const taskId = state.modalTaskId;
      await request(`/api/tasks/${encodeURIComponent(taskId)}/submit`, { method: 'POST', body: { report: data.get('report') } });
      state.intake = null;
      toast(tr('Handed in','已交稿'), 'success'); await loadAll({ render: false }); await loadTaskDetail(taskId); return;
    }
    if (formId === 'gemini-reply-form') {
      const taskId = state.modalTaskId;
      await request(`/api/tasks/${encodeURIComponent(taskId)}/messages`, { method: 'POST', body: { sender: 'Gemini Web (manual)', body: data.get('reply') } });
      form.reset(); toast('回复已保存', 'success'); await loadTaskDetail(taskId); return;
    }
    if (formId === 'message-form') {
      const taskId = state.modalTaskId;
      await request(`/api/tasks/${encodeURIComponent(taskId)}/messages`, { method: 'POST', body: { body: data.get('body') } });
      form.reset(); await loadTaskDetail(taskId); return;
    }
    if (formId === 'command-form') {
      const text = data.get('text'); if (!text.trim()) return;
      if (state.ask.controller || !state.ask.settings) return;
      state.ask.draft = ''; await askConsole(text); return;
    }
  } catch (error) { toast(error.message, 'error'); }
}

document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  if (target.classList.contains('modal-backdrop') && event.target !== target) return;
  void act(target.dataset.action, target.dataset.id || '', target);
});
document.addEventListener('submit', (event) => void submit(event));
document.addEventListener('change', (event) => {
  if (event.target.dataset?.intakeZip) return void importZip(event.target);
  if (event.target.matches('.model-picker select')) {
    const input=event.target.nextElementSibling;
    input.disabled=input.hidden=event.target.value!=='__custom__';
    input.required=!input.disabled;
    if (!input.disabled) input.focus();
  }
  if (event.target.form?.matches('#team-form')) {
    if (event.target.matches('.member-role-select')) {
      const write=event.target.closest('[data-member]').querySelector('.permission-check input');
      if (!write.disabled) write.checked=!['Reviewer','QA'].includes(event.target.value);
    }
    syncTeamEditor(event.target.form);
  }
  if (event.target.id === 'project-switch') return void act('select-project', event.target.value, event.target);
  if (event.target.name === 'preset') syncAskModel();
  if (event.target.form?.id==='project-form') {
    const f=event.target.form.elements;
    if (event.target===f.auto_delivery && f.auto_delivery.checked) {
      f.auto_pipeline.checked=true;
      if (f.rework_limit.value==='0') f.rework_limit.value='2';
    }
    if (event.target===f.auto_accept && f.auto_accept.checked && f.rework_limit.value==='0') f.rework_limit.value='2';
    if (event.target===f.auto_delivery && !f.auto_delivery.checked || !f.auto_pipeline.checked && f.auto_delivery.checked) f.auto_dispatch.checked=false;
    if (!f.auto_pipeline.checked) f.auto_delivery.checked=f.auto_accept.checked=false;
    document.querySelector('#auto-accept').hidden=!f.auto_pipeline.checked;
    labelDispatch(event.target.form);
    if (event.target===f.auto_dispatch && f.auto_dispatch.checked) f.auto_sync.checked=true;
    if (event.target===f.auto_sync && !f.auto_sync.checked) f.auto_dispatch.checked=false;
    document.querySelector('#revision-limit').hidden=!f.auto_pipeline.checked;
  }
  if (event.target.name === 'owner_check') event.target.form.querySelector('.owner-inputs').hidden = !event.target.checked;
  if (event.target.form?.id === 'owner-check-form') keepOwnerDraft(event.target.form);
  if (event.target.name === 'start_now') syncTaskDispatchMode();
  if (event.target.id === 'ask-scope') { resetAsk(event.target.value); renderCommandDock({focus:true}); }
  if (event.target.id === 'task-project-filter') {
    const projectId = event.target.value;
    if (projectId && projectId !== state.projectId) {
      state.projectId = projectId;
      state.selectedTeamId = selectedProject()?.team_id || '';
      state.pulls = [];
      localStorage.setItem('agent-hub-project', projectId);
      resetAsk(null);
    }
    state.filterProjectId = projectId;
    renderApp();
  }
  if (event.target.id === 'team-selector') {
    state.selectedTeamId = event.target.value;
    renderApp();
  }
  if (event.target.id === 'task-project-select') {
    state.newTaskProjectId = event.target.value;
    const project = state.projects.find((item) => item.id === state.newTaskProjectId);
    const team = state.teams.find((item) => item.id === project?.team_id);
    const members = team?.members || state.agents.map((agent) => ({ ...agent, agent_id: agent.id, role: agent.role }));
    const agentSelect = document.querySelector('#task-agent-select');
    const options = taskAgentOptions(project, members);
    agentSelect.innerHTML = options || '<option value="">该团队还没有启用 CLI Agent</option>';
    translateDom(agentSelect);
    agentSelect.disabled = !options;
    const ownerCheck = document.querySelector('#task-form #owner-check');
    ownerCheck.hidden = !project?.auto_accept;
    if (ownerCheck.hidden) ownerCheck.querySelector('[name=owner_check]').checked = false;
    const submitButton = document.querySelector('#task-form button[type="submit"]');
    if (submitButton) submitButton.disabled = !options;
    syncTaskDispatchMode();
  }
  if (event.target.id === 'task-agent-select') syncTaskDispatchMode();
  if (event.target.name === 'provider' && event.target.form?.getAttribute('id') === 'agent-form') syncAgentMode(true);
  if (event.target.name === 'manual') syncAgentMode();
});
document.addEventListener('input', (event) => {
  if (event.target.form?.id === 'owner-check-form') keepOwnerDraft(event.target.form);
  if (event.target.dataset?.intakeDraft && state.modalTaskId) intakeDraft(state.modalTaskId)[event.target.dataset.intakeDraft] = event.target.value;
  if (event.target.matches('.copy-name')) {
    const id=event.target.closest('[data-member]').dataset.member;
    for (const option of event.target.form.querySelectorAll('.form-grid option')) if (option.value===id) option.textContent=event.target.value;
  }
  if (event.target.form?.id === 'command-form') state.ask.draft = event.target.value;
  if (event.target.id === 'agent-search') {
    const term = state.agentSearch = event.target.value.trim().toLowerCase();
    filterAgents(term);
  }
  if (event.target.id === 'task-search') {
    state.taskSearch = event.target.value;
    filterTasks();
  }
});

document.addEventListener('keydown', event => {
  if (event.isComposing || document.querySelector('dialog[open]')) return;
  if (event.key === 'Escape') {
    if (state.modal || state.modalTaskId) void act('close-modal');
    else if (state.ask.open) void act('clear-answer');
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !state.modal && !state.modalTaskId) {
    event.preventDefault(); void act('ask-open');
  } else if (event.key === 'Enter' && !event.shiftKey && event.target.matches('#command-form textarea')) {
    event.preventDefault(); event.target.form.requestSubmit();
  }
});

const stream = new EventSource('/api/events');
stream.addEventListener('run.activity', event => {
  const { runId, activity } = JSON.parse(event.data);
  const task = state.tasks.find(t=>t.run_id===runId);
  if (!task) return;
  task.activity = activity;
  for (const node of document.querySelectorAll(`[data-run-label="${CSS.escape(runId)}"]`)) node.textContent = workLabel(task);
});
stream.addEventListener('run.line', event => {
  const { runId, line, output_at } = JSON.parse(event.data);
  const task = state.tasks.find(item => item.run_id === runId);
  if (!task) return;
  Object.assign(task, { last_line: line, last_output_at: output_at });
  for (const node of document.querySelectorAll(`[data-run-line="${CSS.escape(runId)}"]`)) if (line) node.textContent = line;
  for (const node of document.querySelectorAll(`[data-run-quiet="${CSS.escape(runId)}"]`)) { node.dataset.quiet = output_at; node.textContent = ''; }
});
setInterval(()=>{
  for (const el of document.querySelectorAll('[data-start]')) el.textContent = elapsed(el.dataset.start);
  for (const el of document.querySelectorAll('[data-quiet]')) el.textContent = quietText(el.dataset.quiet);
},1000);
document.addEventListener('toggle', event => { if (event.target.dataset?.fold) state.folds[event.target.dataset.fold] = event.target.open; }, true);
stream.addEventListener('open',()=>{ if (state.overview) void loadAll(); });
stream.addEventListener('ask.updated', event => applyAskSettings(JSON.parse(event.data)));
for (const name of ['task.updated', 'project.updated', 'agent.updated', 'team.updated', 'approval.updated', 'github.synced', 'activity.updated', 'queue.updated']) {
  stream.addEventListener(name, () => {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void loadAll({ render: !state.modal && !state.modalTaskId }).then(()=>{
        if (state.modalTaskId) void loadTaskDetail(state.modalTaskId, true);
      });
    }, 100);
  });
}

async function boot() {
  document.body.classList.toggle('sidebar-compact', localStorage.getItem('agent-hub-sidebar') === 'compact');
  await Promise.all([loadAll(), request('/api/ask/settings').then(settings => { state.ask.settings = settings; }).catch(error => toast(error.message,'error'))]);
  renderCommandDock();
  try { state.health = await request('/api/health'); renderApp(); }
  catch (error) { toast(error.message, 'error'); }
}
void boot();
