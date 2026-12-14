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
  awaiting_review --> queued: 交给下一 Agent
  awaiting_review --> awaiting_approval: Reviewer 完成
  running --> delivering: 自动交付审核通过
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

关键规则由程序执行：SQLite 唯一索引处理 GitHub Issue 去重；同一个任务只能被队列一次锁定；Worker/Reviewer 运行由进程生命周期决定状态；默认最多并行 2 个任务、最多自动尝试 2 次、一次最多 30 分钟；团队成员可被限制为仓库只读；同一任务显式交接最多 6 次并检查最近运行 Agent 以阻止 A↔B 循环。LLM 输出不会直接改变队列状态或执行 GitHub 写入。

服务重启后，数据库中 `running` 的任务恢复为 `queued`，Worktree 与日志保留；Agent CLI 会以持久化任务描述和协作消息重新运行。

## 团队与项目模型

- Team 保存成员 Agent、成员角色、仓库读写权限、Main Orchestrator 和 Dispatcher。
- Project 绑定本地 Git 仓库、一个 Team、基线分支与 GitHub `owner/repo`。
- Task 指向项目和当前 Agent，并记录 GitHub Issue、Worktree 分支、重试次数、消息和审计事件。
- 本机默认 `Core Team` 供首次启动使用。新增 Agent 不会自动加入每个 Team；由 Human Owner 明确选择成员。

只读 Team 成员在 Codex、OpenCode、Antigravity、Claude Code 和 CodeBuddy Adapter 中进入对应的只读/plan 模式。自定义 CLI 暂时只支持人工接力。开启自动交付时，服务使用独立 Git 索引记录审核内容，验证提交树和父提交，推送任务分支并核对 PR。验收后通过 GitHub 合并接口指定已验收的提交 SHA。合并确认后关闭关联 Issue。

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

- 用结构化计划审批和子任务依赖做 Main Orchestrator 自动拆解；Worker 并行完成后再汇总给 Reviewer。
- 扩展 CLI 模型发现和用量统计。
- 评估 ACP 双向进程控制。
- 增加 PR 评论和 Review 事件同步与 GitHub Webhook。
- 扩充代理级安全边界，使它覆盖用户级 MCP、工具与远程网络权限。当前已有的客户端权限仍由各官方 CLI 自己执行。
