# 架构与计划

## 系统结构

```mermaid
flowchart LR
  Owner[Human Owner / Dashboard] --> API[本机 HTTP API]
  API --> DB[(SQLite WAL)]
  API --> Queue[确定性任务队列]
  Queue --> Worktree[Git Worktree 管理器]
  Worktree --> Adapter[CLI Adapter]
  Adapter --> Codex[Codex CLI]
  Adapter --> OpenCode[OpenCode CLI]
  Adapter --> AGY[Antigravity CLI / 人工 IDE 接力]
  Adapter --> Claude[Claude Code CLI]
  Adapter --> WB[CodeBuddy CLI / 人工接力]
  Queue --> Intake[收件口 / 工作包、ZIP、补丁]
  Queue --> Check[检查命令 / 退出码]
  Intake --> Worktree
  Check --> Worktree
  API --> GH[GitHub CLI / gh]
  GH --> Issues[Issues / Comments / PR]
  DB --> SSE[Server-Sent Events]
  SSE --> Owner
```

服务端只监听 `127.0.0.1`。前端是无构建依赖的 HTML/CSS/ES Module Dashboard；后端是 Node.js HTTP API + `node:sqlite`。数据保存在 `%LOCALAPPDATA%\AgentHub\data`，代码仓库不保存本机任务数据。

## 确定性状态机

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> queued: 人工派遣
  queued --> running: 队列锁定并创建 Worktree
  running --> awaiting_review: Worker 完成
  running --> failed: CLI 失败 / 超时
  running --> paused: 人工暂停
  running --> cancelled: 人工取消
  queued --> waiting_member: 轮到收件口成员
  waiting_member --> queued: 交稿，进入检查或审核
  waiting_member --> paused: 人工暂停
  waiting_member --> cancelled: 人工取消
  running --> queued: 检查通过，或带着输出返工
  running --> changes_requested: 检查未通过且没有返工额度
  awaiting_review --> queued: 交给下一 Agent
  awaiting_review --> awaiting_approval: Reviewer 完成
  running --> delivering: 自动交付审核通过，或自动验收后提交
  running --> awaiting_approval: 自动验收遇到需要人决定的情况
  delivering --> awaiting_approval: PR 检查通过
  awaiting_approval --> queued: 退回执行成员
  awaiting_approval --> completed: 手动交付验收
  awaiting_approval --> delivering: 同意合并
  delivering --> completed: 合并及关单完成
  delivering --> delivery_failed: 交付受阻
  delivery_failed --> delivering: 重试交付
  changes_requested --> queued: 再次派遣
  failed --> queued: 有限次数内重试
  paused --> queued: 恢复
  queued --> cancelled
```

关键规则由程序执行：SQLite 唯一索引处理 GitHub Issue 去重；同一个任务只能被队列一次锁定；Worker/Reviewer 运行由进程生命周期决定状态；默认最多并行 4 个任务；限流、网络错误或审核结论不清时自动重试，每阶段最多运行 2 次；一次最多 30 分钟；团队成员可被限制为仓库只读；同一任务显式交接最多 6 次并检查最近运行 Agent 以阻止 A↔B 循环。LLM 输出不会直接执行 GitHub 写入。审核结论只能取固定的两个值。开启自动验收后，程序核对审核人没有参与编写、文件与审核时一致之后，才把「通过」当作验收。

服务重启后，数据库中 `running` 的任务恢复为 `queued`，Worktree 与日志保留；Agent CLI 会以持久化任务描述和协作消息重新运行。

## 检查与收件口

`server/check.mjs` 运行项目的检查命令。`tasks.check_pending` 表示检查还没有结果，暂停、失败或服务重启后只重新运行检查。通过后 `check_tree` 保存命令和 Git tree 的指纹，QA 和审核开始前再次比较，文件或命令有变化就重新检查。检查未通过时使用 `rework_limit` 和 `rework_count`，与审核退回共用一份额度。命令只能通过项目设置接口修改，每次修改都写入事件记录。

`server/intake.mjs` 处理收件口。任务轮到开启 `agents.intake` 的人工成员时进入 `waiting_member`，不占用并行名额。`server/unzip.mjs` 在写入任何文件之前检查全部名称、大小和校验值。导入前后各记录一次 Git tree，失败或撤销时据此恢复。交稿生成一条 `runs` 记录，随后进入 `server/stages.mjs` 中与 CLI 成员相同的步骤。

本机接口：`GET /api/tasks/:id/brief`、`GET /api/tasks/:id/package`、`POST /api/tasks/:id/import`、`POST /api/tasks/:id/undo-import`、`POST /api/tasks/:id/submit`。

目前文件由 Human Owner 传递。要让外部成员自己取件和交稿，还需要：只允许这几个接口、按成员发放并可撤销的令牌，成员一侧能调用的连接器（例如 MCP），以及从外部到本机的受控通道。接口现在只接受本机访问，没有为此开放任何端口。

## 自动验收与进度

`server/acceptance.mjs` 负责自动验收的规则。`projects.auto_accept` 是项目开关。每次审核把结论和当时的 Git tree 写进 `runs.verdict` 与 `runs.tree`，据此判断审核人是否对同一份文件给出不同结论。需要人决定时，`tasks.stop_reason` 记录原因，任务进入 `awaiting_approval`。`tasks.owner_check` 表示需要实机验收，`owner_steps` 与 `owner_record` 是要做的事和要记录的内容，来源（标注、任务说明或审核报告）写在 `owner_check_from`。

每次决定都保存在 `approvals`：`decided_by` 是验收人，`evidence` 是编写人、审核结论、检查结果和文件数，`tree` 是被验收的内容。提交或合并之前会再次比较 tree，文件变了就停下。没有自动交付的项目经过本地状态 `commit`，只在任务分支上提交。

`server/progress.mjs` 从运行输出里取最新一行，最多每 2 秒通过 SSE 事件 `run.line` 发送一次。只取成员的回复和修改的文件名，不转发命令参数和推理内容。

本机接口：`POST /api/tasks/:id/owner-check`，内容为 `{ needed, steps, record }`。

## 团队与项目模型

- Team 保存成员 Agent、成员角色、仓库读写权限、Main Orchestrator 和 Dispatcher。
- Project 绑定本地 Git 仓库、一个 Team、基线分支与 GitHub `owner/repo`。
- Task 指向项目和当前 Agent，并记录 GitHub Issue、Worktree 分支、重试次数、消息和审计事件。
- 本机默认 `Core Team` 供首次启动使用。新增 Agent 不会自动加入每个 Team；由 Human Owner 明确选择成员。

只读 Team 成员在 Codex、OpenCode、Antigravity、Claude Code 和 CodeBuddy Adapter 中进入对应的只读/plan 模式。自定义 CLI 暂时只支持人工接力，可通过收件口交稿。开启自动交付时，服务使用独立 Git 索引记录审核内容，验证提交树和父提交，推送任务分支并核对 PR。验收后通过 GitHub 合并接口指定已验收的提交 SHA。合并确认后关闭关联 Issue。

## 事件流

```mermaid
sequenceDiagram
  participant H as Human Owner
  participant UI as Dashboard
  participant Q as SQLite 队列
  participant G as Git / Worktree
  participant A as 官方 Agent CLI
  participant GH as gh / GitHub
  H->>UI: 新建或同步 Issue
  UI->>GH: 拉取开放 Issue 与新评论
  GH-->>UI: Issue/评论
  UI->>Q: 按项目、Issue 编号幂等写入
  H->>UI: 确认 Agent 并派遣
  UI->>Q: queued
  Q->>G: 创建 agent-hub/<task> Worktree
  Q->>A: 官方 CLI + 用户登录 + Team 权限
  A-->>Q: stdout/stderr / 完成 / 失败
  Q->>UI: 状态、消息与审批
  Q->>GH: 自动交付时创建或复用 PR
  H->>UI: 验收或退回
  UI->>Q: 持久化决定
  Q->>GH: 验收通过后合并并关闭 Issue
```

## MVP 已落地

1. 本机环境审计与官方入口对比。
2. Windows 本机服务、SQLite 结构、队列、事件、SSE、进程超时与停止。
3. Codex、OpenCode、Antigravity、Claude Code、CodeBuddy CLI 的 Adapter；Antigravity/WorkBuddy 支持人工接力路径。
4. Team/Project/Task/Approval/GitHub Dashboard，深色与浅色主题。
5. GitHub Issue/评论导入、去重、人工审批评论发布、PR 列表与创建。
6. 多 Agent Worktree 交接集成测试和使用文档。

## 后续里程碑

- 为并行团队流程的拆分计划增加人工审批。
- 扩展 CLI 模型发现和用量统计。
- 评估 ACP 双向进程控制。
- 增加 PR 评论和 Review 事件同步与 GitHub Webhook。
- 扩充代理级安全边界，使它覆盖用户级 MCP、工具与远程网络权限。当前已有的客户端权限仍由各官方 CLI 自己执行。
