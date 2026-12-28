# 升级到 0.3.0

适用于任何更早的版本，可以直接升级，不需要先装中间版本。仍然需要 Node.js 24+，没有 npm 依赖。

## 1. 停下服务并备份数据库

等运行中的任务结束，或先暂停，然后关闭 Agent Hub 的服务窗口。在 PowerShell 中运行下面的命令。设置过 `AGENT_HUB_DATA_DIR` 时，把第一行换成那个路径。

```powershell
$data = "$env:LOCALAPPDATA\AgentHub\data"
$backup = "$env:LOCALAPPDATA\AgentHub\backup-before-0.3.0"
New-Item -ItemType Directory $backup
Copy-Item "$data\agent-hub.sqlite*" $backup
Get-ChildItem $backup
```

最后一行应列出 `agent-hub.sqlite`。升级不会改动任务的 Worktree。

## 2. 在新文件夹里安装

不要覆盖旧文件夹，尤其是里面还有没提交的改动时。

```powershell
git clone https://github.com/MikazukiMisaki/Agent-Hub.git Agent-Hub-0.3.0
cd Agent-Hub-0.3.0
npm test
npm start
```

还没有合并到 `main` 时，在 `git clone` 后面加上 `--branch 分支名`。打开 <http://127.0.0.1:4317>，确认项目、团队和任务都在。

第一次启动会给数据库增加几列，原有数据不变。所有新功能默认关闭，不改设置时，任务的运行和审批方式与之前一样。总览页的新布局直接生效。

## 3. 开启自动验收

打开 **项目设置**：

1. 开启「自动规划、实施和审核」。
2. 开启「自动验收」。自动返工为 0 时会改为 2 次，可以自己调整。
3. 建议填写「审核前的检查命令」，例如 `npm ci && npm test`。它会以你的 Windows 用户权限运行成员写的代码，请只对信任的项目开启。
4. 团队里至少要有一个不写代码的审核成员，否则每个任务都会停下来等你。

只有你能做的验收，在新建任务时开启「需要我做实机验收」，写下要做什么、要记录什么。

要自动合并到 GitHub，再开启「自动交付」。否则提交只留在任务分支上。完整规则见 [README.md](README.md)。

## 退回旧版

停掉新版服务，恢复数据库，再从旧文件夹启动。升级之后新建的任务和记录会丢失。

```powershell
$data = "$env:LOCALAPPDATA\AgentHub\data"
$backup = "$env:LOCALAPPDATA\AgentHub\backup-before-0.3.0"
Remove-Item "$data\agent-hub.sqlite*"
Copy-Item "$backup\agent-hub.sqlite*" $data
```

只想回到手动验收时，关掉项目设置里的「自动验收」即可，不需要退回旧版。
