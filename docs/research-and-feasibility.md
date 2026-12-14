# 开源项目与技术可行性

## 结论

有多个值得借鉴的开源项目，但当前 Windows + Antigravity/Codex/OpenCode + GitHub Issue 工作流没有一个能不加改造就覆盖所有需求。Agent Hub 采用小型本地控制面，将任务队列、状态机、去重、权限边界和 GitHub 写入审批放在确定性程序里；Agent 运行交给各厂商 CLI。

## 可复用项目

| 项目 | 可借鉴部分 | 对当前需求的缺口 | Agent Hub 的选择 |
| --- | --- | --- | --- |
| [Paperclip](https://github.com/paperclipai/paperclip) · MIT | 多 Agent 组织、任务线程、审批、预算、审计、插件和多 CLI Adapter；文档列有 Codex、OpenCode、Claude、Gemini 等 | Roadmap 仍把外部工单系统接入列为后续方向；它的原生 Antigravity Runner 文档列出 macOS/Linux 支持，不满足此 Windows 环境 | 参考角色、审批与 Adapter 设计，不引入其完整服务端和数据库栈 |
| [Emdash](https://github.com/generalaction/emdash) | 多 CLI 并行、每任务 Git Worktree、Issue 输入、桌面任务管理 | 核心工作方式是人管理并行会话；不提供这里需要的确定性 Agent 间交接/审批状态机 | 采用 Worktree 隔离思路 |
| [Baton](https://github.com/mraza007/baton) | GitHub Issue 拉取、受限并发、一个 Issue 一个 Worktree | 当前项目聚焦 Claude Code Issue 队列，不能覆盖本机 Provider/团队/审批目标 | 借鉴 Issue 去重和队列入口 |
| [LangGraph](https://github.com/langchain-ai/langgraph) / [CrewAI](https://github.com/crewAIInc/crewAI) | 多 Agent 流程与角色编排框架 | 主要控制自有 LLM/Agent Runtime；不能直接复用各 CLI 已登录的订阅进程与设置 | 不作为底层 Runtime；各 CLI 由 Adapter 启动 |

## 官方接口与本机适配

| 产品 | 官方自动化入口 | 实现方式与状态 |
| --- | --- | --- |
| OpenAI Codex CLI | [Non-interactive `codex exec`](https://developers.openai.com/codex/non-interactive-mode)；支持 JSONL、stdin prompt 和 sandbox flags | 已实现；从 stdin 接收任务，通过官方 CLI 的现有认证运行 |
| OpenCode | [CLI `opencode run`](https://opencode.ai/docs/cli/) | 使用标准输入传递任务并通过 `opencode models` 发现模型 |
| Google Antigravity | [Headless mode](https://antigravity.google/docs/cli/headless) | 使用 `agy` 的 stream-json 协议，桌面端可人工接力 |
| Claude Code | [Headless `claude -p`](https://docs.anthropic.com/en/docs/claude-code/cli-reference) | 通过 CLI 授权启动 |
| WorkBuddy / CodeBuddy | [官方 CodeBuddy Headless mode](https://www.workbuddy.ai/docs/cli/headless) 与 `codebuddy -p` | CLI 可自动执行，WorkBuddy 桌面会话使用人工接力 |
| CC Switch | [CC Switch](https://github.com/farion1231/cc-switch) | 由客户端管理配置切换 |
| GitHub | [GitHub CLI](https://cli.github.com/) | 导入 Issue 和评论，创建或更新 PR，验收后合并和关单 |

### 可行性判断

- **复用订阅登录：可行。** 由 Agent Hub 启动已安装的官方 CLI；不读取、导出或复制 OAuth Token。
- **Windows Worktree：可行。** 系统用 Git 官方命令，在 `%LOCALAPPDATA%\AgentHub\data\worktrees` 管理分支和目录。
- **Agent 并行：可行。** SQLite 持久化任务状态；进程数有上限；单次运行有超时和有限重试。
- **Issue 双向协作。** 支持导入、审批后发布评论和按项目启用自动交付。
- **Provider 特定权限：部分可行。** Agent Hub 把团队读写策略映射到支持的 CLI sandbox/permission flags；用户 CLI 内已有的 MCP、Skills 与账户限制仍归客户端控制。
- **用量统计：部分可行。** 汇总 CLI 输出中的 Token 字段；未报告用量的客户端不伪造成本值。
