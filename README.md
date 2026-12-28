# Agent Hub

Run a local team of coding agents from one dashboard. Describe a change, follow the work live, then accept the reviewed pull request or send feedback to the worker. Agent Hub uses Git worktrees, SQLite, the installed agent CLIs and GitHub CLI.

**Quick start** · Windows, Node.js 24+, PowerShell and Git. Sign in to the agent CLIs you use and run `gh auth login` for GitHub integration. Clone this repository and run `npm start`. Open [Agent Hub](http://127.0.0.1:4317) and select **Agent teams**. Configure a CLI orchestrator, a worker with write access and an independent reviewer. **Duplicate** creates a separate profile for another role or model on the same CLI.

Use **New GitHub project** to create a repository or publish a clean local repository. For existing GitHub repositories use **Connect project** and enable **Automatic delivery**. Submit a **New task** using **Team workflow**. After review, the service commits the reviewed files, pushes the task branch, opens a PR and checks GitHub results. **Accept & merge** merges the approved commit and closes the linked issue. **Send back to worker** runs another review cycle on the same PR. GitHub Issue intake and automatic dispatch are separate project settings.

Set a **check command** in the project settings to run your tests before every review. Turn on **Automatic acceptance** to let a reviewer who did not write the work accept it and let Agent Hub write the commit. The overview shows who is working, on which step, for how long, and what is waiting for you. See [UPGRADE.md](UPGRADE.md) before replacing an earlier version. Agents that no CLI can start can still take part: open **work intake** on a manual agent, give it the package from the task and import its ZIP or patch.

Licensed under [MIT](LICENSE). See [brand icon credits](public/icons/LICENSE.txt).

## 中文使用说明

Agent Hub 是一个本机运行的异构 AI Agent 协作控制台。MVP 面向 Windows，使用 Node.js 内置 SQLite、官方 Agent CLI 和 GitHub CLI；任务、消息、运行记录与审批保存在本机。

## 启动

需要 Node.js 24+、Git 和 PowerShell。项目没有额外 npm 依赖。

```powershell
git clone https://github.com/MikazukiMisaki/Agent-Hub.git
cd Agent-Hub
npm start
```

打开 <http://127.0.0.1:4317>。开发时可用 `npm run dev` 热重启服务，运行 `npm test` 验证团队隔离、持久化状态和多 Agent Worktree 交接。

数据默认保存在 `%LOCALAPPDATA%\AgentHub\data`，包括 SQLite 数据库和任务 Worktree。更改位置可设置 `AGENT_HUB_DATA_DIR`。并行数默认 4；运行超时默认 30 分钟；可分别用 `AGENT_HUB_MAX_PARALLEL` 和 `AGENT_HUB_RUN_TIMEOUT_MS` 调整。

## 第一次使用

1. 打开「Agent 团队」，查看默认 `Core Team`，编辑 Main Orchestrator、Dispatcher、成员角色和仓库读写权限。
2. 右上角「新建 GitHub 项目」可以创建新仓库并克隆，或发布已提交、工作区干净且没有 origin 的本地仓库。已有远程仓库时使用「连接项目」。可用 `AGENT_HUB_PROJECTS_DIR` 设置默认父目录。
3. 在项目设置中填 GitHub 仓库 `owner/repository`。GitHub CLI 使用当前 Windows 用户自己的登录状态；可先在终端运行 `gh auth status`。Agent Hub 不复制 GitHub Token。
4. 在「任务流」创建任务，选择项目与 Agent 并确认是否立即派遣。自动 Agent 会在独立 Worktree 中运行；人工接力成员可先准备 Worktree，再从 Dashboard 打开。
5. 在「人工审批」或任务详情验收。选择「验收并合并」可合并自动创建的 PR 并关闭关联 Issue，选择「退回返工」可直接把新要求交回执行成员。

开启「同步 Issue」后，每 60 秒同步开放的 Issue 和评论。自动交付项目可开启「自动处理我新建的 Issue」，仅自动派遣当前 GitHub 登录账号提交的新 Issue，其他人的 Issue 会保留为草稿。同一仓库连接到多个项目时，只由一个项目自动派遣。直接在 Agent Hub 填写需求也可启动流程，无需先创建 Issue。

在项目设置中启用 **Plan, implement and review automatically**，新入队的 GitHub Issue 将依次交给 Main Orchestrator、可写的 Worker 或 Developer、可选的 QA 和独立 Reviewer。如果只有 QA，则由 QA 负责终审。每个阶段使用同一隔离工作区。此流程用于文件变更任务，Worker 需要留下未提交的变更。在新建任务时也可以选择 **Team workflow** 或单个成员，关闭立即派遣即可保存草稿。

### 并行团队流程

新建任务时选择 **并行团队流程**，适合开发游戏、应用等可以按模块拆开的工作。需要 Git 2.38+。

1. Main Orchestrator 先写共享约定（目录、接口、数据结构），再把任务拆成若干批次。批次按顺序执行，同一批次内的部分同时开发。
2. 每个部分是一条子任务，使用独立 Worktree。系统会拒绝同一批次内路径重叠的拆分，并让主控重拆一次。
3. 一个批次完成后自动合并，下一批次从合并结果开始。两个成员改了同一处时，保留路径所有者的版本，另一处改动交给集成成员处理。
4. 全部合并后，由集成成员接通各部分，再进入 QA 和审核。退回返工由集成成员处理。

所有启用 CLI、有写权限的 Worker 和 Developer 都会参与。角色为 **Worker** 的成员优先担任集成，其余成员设为 **Developer**。某个部分失败后会换另一位成员接手一次，仍失败时在该子任务上重试，或取消它以跳过。集成或返工失败时也会自动换人，直到所有可写成员都试过。

需要运行脚本、构建或测试的部分只会分给能运行命令的成员。在当前的自动运行方式下，Claude Code、Gemini CLI、Grok 和 WorkBuddy 只能编辑文件。集成成员需要运行检查，建议把 **Worker** 角色留给 Codex、OpenCode 或 Antigravity。

开启 **Automatic delivery** 后，团队审核明确通过才会提交、推送和创建 PR。GitHub 检查未结束时自动等待。QA、Reviewer 或验收前的 GitHub 检查要求修改时，系统会自动返工，默认最多两次，可改为一次或关闭。到达上限后可补充反馈并重新派遣。人工退回会重置本轮额度，保留原分支，修改后重新检查并更新原 PR。

验收后，服务再次核对 PR 仓库、分支、提交 SHA 和检查结果。优先 squash 合并，仓库禁用时使用可用的合并方式。确认合并和关联 Issue 关闭后标记完成。网络异常会有限重试，服务重启可继续交付。若 GitHub 要求其他审核或存在冲突，在任务详情查看阻塞原因并重试。服务运行时可关闭浏览器。

在 **Edit team** 中用 **Duplicate** 复制 CLI 成员，分别选择角色和模型，或输入自定义模型。**Team model** 仅对当前团队生效，留空沿用 Agent 设置，指定后不会切换到全局备用模型。人数包含主控和 Dispatcher，同一人兼任只计一次。

## 总览：谁在工作

总览页按紧急程度排列：

- **谁在工作**：每个运行中的任务一行，显示成员、任务、第几步、耗时和最新一行输出。5 分钟没有新输出时会标出来。等待交稿的成员、排队和交付中的任务排在下面，附上在等什么。当前项目在前，其他项目和空闲成员可以折叠。
- **需要你处理**：等你决定、失败或受阻的任务，直接写出原因。
- **最近完成**：已完成的任务和验收人。

最新一行输出只取成员说的话或正在修改的文件名，不显示命令参数和推理内容。

## 自动验收

项目设置里的 **自动验收** 默认关闭，需要先开启 **Plan, implement and review automatically**。开启之后：

1. 由审核成员的结论决定是否验收。参与过编写的成员不能审核同一个任务，没有其他审核人时由没有参与编写的主控代为审核。
2. 验收后 Agent Hub 自己提交，提交说明取自审核人给出的一句话摘要。成员自己做的提交会先还原成未提交的变更，文件不变。
3. 没有开启 **Automatic delivery** 时，提交只留在任务分支上，不会合并到基线分支，也不需要 GitHub 仓库。开启之后，GitHub 检查通过就自动合并。
4. 「人工审批」页列出每项成果由谁编写、由谁验收、检查结果和改动文件数。

以下情况会停下来等你决定，不会自动放行：

| 情况 | 说明 |
| --- | --- |
| 需要实机验收 | 新建任务时标注，或在任务详情里补上。任务说明或审核报告提到需要实机验收而没有标注时，同样会停下。页面会列出要做什么、要记录什么，验收时可以写下结果 |
| 检查多次未通过 | 检查命令在自动返工用完之后仍然失败 |
| 审核要求修改 | 自动返工用完之后仍然没有通过 |
| 审核人意见不一致 | 对同一份成果的结论不同，包括文件没有变化、结论却从退回变成通过 |
| 没有独立的审核人 | 团队里的审核成员都参与过编写，或者已停用 |

审核之后文件又有变化时不会提交，需要重新审核。

自动验收不改变成员的权限，也不会启动桌面应用或修改凭据。任务说明会提醒成员不要做这些事，但各 CLI 实际能做什么仍由它们自己的权限设置决定。

## 审核前的自动检查

在项目设置中填写 **审核前的检查命令**，例如 `npm ci && npm test`。执行成员完成后，Agent Hub 在任务工作区运行这条命令，按退出码决定下一步。

- 退出码为 0：进入 QA 或审核。命令输出的末尾会写进协作消息，审核成员能看到。
- 其他退出码或超时：带着输出退回执行成员，占用一次自动返工额度。额度用完后任务停在「需要修改」，等待你处理。单成员任务直接停在「需要修改」。
- 并行流程在合并集成之后检查一次，各部分不单独检查。
- 没有改动文件的报告任务不检查。检查之后文件或命令又有变化，审核前会重新检查。

使用前请了解：

- 命令由你在项目设置中填写。成员的输出、任务内容和 Issue 都不能修改它。
- 命令会以你的 Windows 用户权限运行成员写的代码，不在各 CLI 的沙箱内。请只对信任的项目开启。默认为空，即关闭。
- 每个任务都是新的 Worktree，没有 `node_modules` 之类的本地文件，所以命令要包含安装依赖的步骤。
- 时间上限默认 10 分钟，可设 1 到 120 分钟。暂停任务会停止检查，恢复后只重新运行检查。
- 检查过程生成的文件如果没有写进 `.gitignore`，会成为任务变更的一部分，协作消息会列出来。

## 收件口：没有 CLI 的成员

有些成员不能由 CLI 启动，例如只在网页或其他应用里工作的 Agent。它们可以作为人工成员加入团队，由你传递文件，成果走同样的检查和审核。

1. 在 **Agent 团队** 新增或编辑成员，开启「人工接力模式」和「收件口」。升级前已有的人工成员默认关闭收件口。
2. 把成员加入团队，角色选 Worker 或 Developer，并开启仓库写权限。团队流程会优先把实施阶段交给它，返工也回到它。规划、集成、QA 和审核仍由 CLI 成员完成。
3. 任务到它手上时显示「等待交稿」。在任务详情下载工作包，里面有任务说明 `BRIEF.md` 和 `repo/` 下的当前文件。也可以只复制任务说明。
4. 带回成果时三种方式任选：导入 ZIP、粘贴 `git diff` 格式的补丁，或者直接修改任务工作区。
5. 在 **Git 变更** 里看过文件后，附上成员的报告交稿。

交回的 ZIP 按下面的结构放文件：

```text
repo/…        新增或修改过的完整文件，按仓库路径存放
REPORT.md     成员的报告，导入后自动填入
DELETE.txt    需要删除的文件，每行一个路径，没有就省略
```

ZIP 上限 50 MB、5000 个文件，解压后 200 MB。路径越界、写入 `.git`、链接和加密文件都会被拒绝，被拒绝时工作区保持原样。`.gitignore` 忽略的文件会跳过并提示。最近一次导入可以撤销。仓库里用 `export-ignore` 标记的文件不会出现在工作包中。

工作区里的换行符跟随 Git 的 `core.autocrlf` 设置。Windows 上开启转换时，打补丁和合并后的文件是 CRLF，提交到仓库的内容仍是 LF，不影响差异和审核。

收件口只负责传递文件，不会联系成员，也不会读取它们的网页或账户。

## 手动交付

单成员处理的 GitHub 调研、答疑等纯报告任务，可以选择「验收报告并关闭 Issue」。已验收的报告也可以从详情页关单。系统会核对仓库、任务分支和工作区，有未交付的变更时保留 Issue。

打开 **Overview → Recent tasks** 或 **Task board**，点击任务。**Completed** 表示本地已验收。Git 提交、推送、PR 和合并各有自己的状态。

1. 点击 **Commit, push & create PR**。预览会显示任务分支、目标仓库、目标分支、文件差异和预填的提交说明。可修改 PR 标题和正文，或勾选 **Create as draft**。关联 Issue 时默认写入 `Refs #编号`。
2. 检查变更列表。发布按钮会把当前任务工作区列出的全部变更一起提交，包括未跟踪的新文件、删除和未暂存的内容。若需拆分提交，可先进入 **Git changes** 操作。
3. 点击预览底部的发布按钮。Agent Hub 将任务分支推送到 `origin`，再以项目的基线分支为目标创建 PR。若工作区已经干净，按钮会变成 **Push & create PR**，复用已有提交。**Already committed vs. main** 可查看已经提交的差异，其中 `main` 为示例基线。
4. 成功后点击 **Open PR**。同一来源分支在相同目标上有开放 PR 时，继续推送会更新该 PR 的代码。已验收的历史任务在关联 PR 后也可以从任务详情合并并关闭对应 Issue。

### Git 操作入口

**任务详情 → Git changes** 管理这条任务的隔离 Worktree。**Overview 或 GitHub → Project Git** 管理连接项目时选定的本地仓库目录。两个目录可同时处于不同分支。顶部显示当前操作的目录类型和分支。需要交付 Agent 的工作时，从任务详情进入。

| 操作 | 用法 |
| --- | --- |
| Diff | 点文件名对比变更。Combined 显示相对 HEAD 的修改，Staged 和 Unstaged 分别查看暂存和工作区差异。新文件可查看内容和末尾换行。 |
| Stage / Unstage | 按文件暂存或取消暂存，保留磁盘文件。也可批量操作。 |
| Commit staged / Commit all | 输入提交说明，提交暂存区或全部列出的修改。 |
| Commit staged & push / Commit all & push | 有暂存内容时只提交暂存区，否则提交全部变更，随后推送当前分支。推送失败会保留本地提交，可单独点击 Push 重试。 |
| Push | 只推送已有提交到 `origin` 的同名分支，建立跟踪关系。 |
| Fetch / Pull | Fetch 更新远端分支信息。工作区干净时，Pull 仅允许从 `origin` 同名分支快进更新。 |
| Local branches | 在 Project Git 中创建或切换本地分支。任务目录固定使用对应的 `agent-hub/…` 分支。 |
| Recent commits / Refresh | 查看最近 12 条提交和分支领先、落后数量。Refresh 重新读取本地状态。 |

### 复用三成员测试团队

在 **Agent teams → Edit team** 选择主控和成员，给 Worker 开启仓库写权限。以下示例的模型可根据已登录 CLI 的可用列表调整。

| 阶段 | Agent | 团队模型 |
| --- | --- | --- |
| Main Orchestrator | Antigravity | `gemini-4-hydrogen-high` |
| Worker | Codex | 留空，使用 CLI 默认模型 |
| Reviewer | OpenCode | 从可用的 `provider/model` 中选择 |

在顶部选择项目。点击 **New task**，填写文件变更和验收条件，选择 **Team workflow**。规划、修改和审核完成后，在 **Approvals** 查看结果并验收。

## 本机工具接入状态

Agent Hub 启动时检测 CLI、登录状态和桌面端；不会读取或复制 Provider 凭据。检测到的 CLI 和 IDE 会自动加入默认 `Core Team`，桌面端以人工接力方式加入，并能直接打开任务 Worktree。

| 客户端 | 自动化方式 | 接入情况 |
| --- | --- | --- |
| Antigravity | 官方 `agy` Headless stream-json CLI | 自动检查 PATH 和 `%USERPROFILE%\.gemini\bin\agy.exe`；可运行时启用 Orchestrator |
| Codex CLI | `codex exec --json --sandbox ... -` | 通过 CLI 登录后运行 |
| Gemini CLI | Headless stream-json | 自动运行需配置 Gemini API、Google Code Assist、Vertex AI 或 OAuth 认证 |
| Gemini Web | 需要手动转发 | 在任务详情复制说明，打开 Gemini Web，手动粘贴并保存回复。不会自动发送任务或启动 CLI |
| Grok Build CLI | `grok --prompt-file ... --output-format streaming-messages-json` | 从 `%USERPROFILE%\.grok\bin` 自动发现并加入团队 |
| Cursor | Cursor Agent CLI / 桌面端 | CLI 尚未安装时可直接打开 Worktree |
| Qoder、ZCode | 桌面端 Worktree 接力 | 自动加入团队，任务详情可直接启动应用并打开隔离目录 |
| OpenCode | `opencode run --format json` | 以任务 Worktree 为工作目录，从标准输入接收多行任务。自动检测 `opencode models`，支持模型补全与 Dispatcher 路由 |
| Claude Code | `claude -p --output-format stream-json` | 使用 CLI 的登录状态 |
| WorkBuddy / CodeBuddy Code CLI | `codebuddy -p --output-format stream-json` | 使用标准输入传递多行任务，支持指定 `deepseek-v4.1-flash`。WorkBuddy 桌面版通过人工接力打开工作区 |
| GitHub Copilot | GitHub Copilot CLI | 检测独立 CLI 的安装情况 |
| CC Switch | 管理 Provider / MCP / Skills | 继续由 CC Switch 管理；Agent Hub 不读写其数据库或账户令牌 |
| GitHub | `gh issue` / `gh pr` | 复用现有 GitHub CLI 登录 |

#### 手动接入步骤

- **OpenCode**：运行 `opencode models` 检查本机模型，Agent Hub 会在启动时接入可用 CLI。可将检测到的 `provider/model` 选为 Dispatcher 或 Worker 模型；留空时使用 OpenCode CLI 默认模型。
- **Claude Code**：运行 `claude` 并在 CLI 中执行 `/login`。确认 `claude auth status` 显示已登录，再重启 Agent Hub。
- **Cursor Agent CLI**：运行 `irm 'https://cursor.com/install?win32=true' | iex` 安装，再运行 `cursor-agent login`。完成浏览器登录后重启服务，应用会把已登录 CLI 自动接入团队。
- **WorkBuddy CLI（可选）**：WorkBuddy 桌面端与 CodeBuddy Code CLI 是不同的入口。安装并登录 `@tencent-ai/codebuddy-code` 后重启 Agent Hub，即可在任务 Worktree 中自动运行 CodeBuddy。
- **GitHub Copilot CLI（可选）**：需要有效 Copilot 订阅。运行 `npm install -g @github/copilot` 并完成 CLI 登录；GitHub CLI 登录本身不代表有 Copilot 订阅。

Qoder、ZCode 和 WorkBuddy 桌面版没有被当作 CLI 运行时。Qoder、ZCode 可从任务详情直接打开隔离目录；WorkBuddy 桌面版可先准备 Worktree，再从文件管理器打开该目录。单独检测到 CodeBuddy Code CLI 时，WorkBuddy Agent 会使用已安装的 `codebuddy` 命令自动运行。

## 当前 MVP 能力

- 多项目、多团队；团队可配置 Main Orchestrator、Dispatcher、Worker、Reviewer、QA 等角色。
- 本地 Agent 配置可更换 Provider、模型、备用模型、CLI 命令与人工接力模式；新增 Agent 可直接加入选定团队，也可安全删除并保留运行审计历史。
- SQLite 持久化任务队列、事件记录、消息去重、失败重试上限、运行超时、暂停/恢复/取消和显式交接。
- 每个任务独立 Git Worktree；并行任务由确定性队列调度。
- GitHub Issue 和评论同步、PR 列表、审批后评论发布、按项目启用自动交付。
- 审核前运行项目自己的检查命令，未通过时带着输出返工。
- 可按项目开启自动验收：独立审核人验收，Agent Hub 提交，实机验收和有争议的情况留给你。
- 没有 CLI 的成员通过工作包和 ZIP、补丁交稿。
- 审批中心、运行日志、用量汇总、自然语言本地状态查询、深浅主题、中文 / English 切换与更易读的默认字号。
- 本地 API 仅绑定 `127.0.0.1`；Agent Hub 不保存厂商 OAuth Token 或 API Key。

自定义 CLI 目前只支持人工接力。只有确认过仓库权限、审批和取消语义的官方 Provider Adapter 才会自动启动。

## 运行边界

团队读写策略会传给支持该能力的官方 CLI。供应商 CLI 内已配置的 MCP、Skills 和权限规则仍由对应客户端管理。Agent Hub 通过 Git 和 `gh` 执行项目配置的交付流程。

## Ask Agent Hub

点击底栏或按 **Ctrl+K**（macOS 为 **⌘K**）打开问答。默认查询当前项目，可以切换到所有项目。按 **Enter** 发送，**Shift+Enter** 换行，**Esc** 收起。快捷按钮使用本机统计，适合快速核对进度、运行成员和待审批数量。

通过底栏齿轮或 **Settings → Ask model** 配置独立的问答模型。默认使用 CodeBuddy 的 `codebuddy/deepseek-v4.1-flash`。自定义模型支持 `codebuddy/模型名`，或 OpenCode 接受的 `provider/model`，例如 `opencode/deepseek-v4.1-flash-free`。需有对应 CLI 和可用额度。设置保存在本机 SQLite，供同一服务的页面共用。模型不可用、限流或超时后显示本地摘要和重试入口。选择 **Local queries only** 可只使用本地查询。

自由提问会把问题、最多三轮模型问答、指定范围的任务统计、任务标题和有限的运行元数据交给所选 CLI。快照最多包含 16 项任务，其中前 5 项各带最近 8 次运行，问题中指定的 `#编号` 优先。快照排除任务正文、消息、文件内容、原始日志和工作区路径。Agent Hub 只在当前页面内存中保留近期问答。切换范围、切换模型或新建对话会清空。问答不会派遣任务或替你审批，CLI 返回的 credits 单独显示。

当前协作是可追踪的显式分派/交接/审计流程。自动拆解复杂任务为子任务、GitHub Webhook/PR 评论自动唤醒、完整供应商用量统计和 WorkBuddy 桌面会话控制属于后续迭代；Agent Hub 不会假装这些功能已接通。

详细研究与架构说明：

- [开源项目与可行性评估](docs/research-and-feasibility.md)
- [系统架构与开发计划](docs/architecture.md)
- [Agent Autoloop 内核与 Agent Hub 调度](docs/autoloop.md)
