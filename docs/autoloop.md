# Agent Autoloop 内核与 Agent Hub 调度

参考 [Agent Autoloop 的内核源码](https://github.com/KKKKhazix/agent-autoloop/tree/f40385a4cddb3b30f77237658ab4c4b0035c43bf/kernel)，版本为 `f40385a`。

## 一次事件如何变成任务

1. [`decide.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/f40385a4cddb3b30f77237658ab4c4b0035c43bf/kernel/decide.ts#L77-L95) 接收当前视图、输入、时间和环境，计算本次需要记录的事实与答复。它在临时视图上做决策。
2. `ingest` 按来源和事件 ID 去重，匹配规则。`enqueue` 把相同规则和处理通道中尚未领取的事件并到同一轮。超过 8 跳的事件仍被记录，内核停止继续派发并通知用户。
3. `claimNext` 分配执行轮次。执行进程结束后，`finish` 校验轮次和结果，重复提交相同结果时返回原答复。`applyReceipt` 处理通知、提问、预约和后续事件。等待用户回答时，Agent 进程可以退出。`answer` 将决定转成事件，唤醒下一轮，并在适用时带上原会话。
4. [`store.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/f40385a4cddb3b30f77237658ab4c4b0035c43bf/kernel/store.ts) 在同一个 SQLite 事务写入追加日志和索引视图。[`evolve.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/f40385a4cddb3b30f77237658ab4c4b0035c43bf/kernel/evolve.ts) 用事实更新或重建视图。[`due.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/f40385a4cddb3b30f77237658ab4c4b0035c43bf/kernel/due.ts) 计算下一次重试、复查或租约到期的时间，外层设置最近的定时器。

## Agent Hub 采用的机制

```mermaid
flowchart LR
  A[GitHub Issue 或本地任务] --> B[规划]
  B --> C[Worker 实施]
  C --> D{配置了独立 QA?}
  D -->|是| E[QA]
  D -->|否| F[独立审核]
  E -->|通过| F
  E -->|要求修改| G{有自动返工额度?}
  F -->|要求修改| G
  G -->|有| C
  G -->|无| H[等待手动派遣]
  F -->|自动交付| P[提交并推送分支，创建或更新 PR]
  P --> K{GitHub 检查}
  K -->|失败| G
  K -->|通过或未配置| I[人工验收]
  F -->|手动交付| I
  I -->|退回| C
  I -->|验收通过| J[自动交付时合并 PR，关闭关联 Issue]
  H -->|继续派遣| C
```

- `server/github.mjs` 在同一服务内合并同项目并发同步，数据库继续按项目、来源和 Issue 编号去重。`server/engine.mjs` 按紧急、高、普通排序，同优先级先创建的任务先执行。
- `server/pipeline.mjs` 的 `nextStep` 从阶段、审核末行、QA 配置和剩余返工次数决定下一步。`server/adapters.mjs` 在一个事务中写入运行结果、消息、任务状态、返工计数和事件。缺少清晰结论时停止并标记失败。模型输出无权选择下一位成员或重设预算。
- `server/engine.mjs` 在同一事务保存本地审批决定、任务状态及返工意见。`server/delivery.mjs` 持久化交付阶段，重启后核对 GitHub 状态并从上一次中断的阶段继续。人工退回会给新一轮任务独立的自动返工额度。
- Agent Hub 使用现有 SQLite 业务表作为当前状态，事件用于审计。队列和 GitHub 仍按间隔检查。后续运行由同一 Worktree 和已存消息衔接。完整事件重放、任意延时唤醒与跨 CLI 原会话续接尚未实现。
