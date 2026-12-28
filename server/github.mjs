import { db, newId, nowIso, recordEvent } from './db.mjs';
import { runCommand } from './util.mjs';
import { teamPipeline } from './pipeline.mjs';

const MAX_ISSUES_PER_SYNC = 50;
const BOT_MARKER = '<!-- agent-hub:';

export async function githubStatus() {
  try {
    const { stdout } = await runCommand('gh', ['auth', 'status'], { timeout: 15_000 });
    return { connected: true, message: 'GitHub CLI 已登录', detail: stdout.split(/\r?\n/).filter((line) => line.includes('Logged in to github.com')).map((line) => line.trim()).join('\n') };
  } catch (error) {
    const text = `${error.stderr || ''} ${error.message || ''}`;
    return { connected: false, message: text.includes('not logged') || text.includes('not logged in') ? '请先运行 gh auth login' : '无法连接 GitHub CLI', detail: error.message.slice(0, 280) };
  }
}

const syncing = new Map();

// The timer and a manual refresh can overlap. Both callers share one import per project.
export function syncProject(projectId, emit) {
  if (!syncing.has(projectId)) {
    syncing.set(projectId, importIssues(projectId, emit).finally(() => syncing.delete(projectId)));
  }
  return syncing.get(projectId);
}

async function importIssues(projectId, emit) {
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);
  if (!project?.github_repo) throw new Error('项目尚未配置 GitHub 仓库');
  const { stdout } = await runCommand('gh', [
    'issue', 'list', '--repo', project.github_repo, '--state', 'open', '--limit', String(MAX_ISSUES_PER_SYNC),
    '--json', 'number,title,body,url,updatedAt,author',
  ], { timeout: 45_000 });
  const issues = JSON.parse(stdout || '[]');
  const current = db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);
  if (current.github_repo !== project.github_repo) throw new Error('Project repository changed during sync.');
  Object.assign(project,current);
  const now = nowIso();
  let created = 0;
  let updated = 0;
  let commentsAdded = 0;
  let viewer;
  // A missing number on the first page of open issues alone doesn't prove closure.
  const missing = db.prepare(`SELECT issue_url FROM tasks WHERE project_id=? AND source='github' AND issue_closed=0`).all(projectId)
    .filter(t=>!issues.some(issue=>issue.url===t.issue_url));
  if (missing.length) {
    const result=await runCommand('gh',['issue','list','--repo',project.github_repo,'--state','closed','--limit','100','--json','url'],{timeout:30_000});
    const closed=new Set(JSON.parse(result.stdout).map(issue=>issue.url));
    for (const {issue_url} of missing) if (closed.has(issue_url)) {
      updated+=db.prepare('UPDATE tasks SET issue_closed=1 WHERE issue_url=? COLLATE NOCASE AND issue_closed=0').run(issue_url).changes;
    }
  }
  const upsert = db.prepare(`INSERT INTO tasks
    (id,project_id,title,description,status,priority,source,source_id,source_updated_at,issue_number,issue_url,agent_id,created_at,updated_at,stage)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(project_id,source,source_id) DO UPDATE SET
      title=excluded.title, description=excluded.description, issue_url=excluded.issue_url, issue_closed=0,
      source_updated_at=excluded.source_updated_at, updated_at=excluded.updated_at`);

  for (const issue of issues) {
    const sourceId = String(issue.number);
    const existing = db.prepare('SELECT * FROM tasks WHERE project_id=? AND source=? AND source_id=?').get(project.id, 'github', sourceId);
    if (!existing?.issue_closed && existing?.source_updated_at && issue.updatedAt === existing.source_updated_at && existing.issue_url === issue.url) continue;
    let pipeline;
    let blocked;
    if (!existing && project.auto_dispatch && project.auto_pipeline) {
      try { pipeline = teamPipeline(project.team_id); } catch (error) { blocked = error.message; }
    }
    const worker = db.prepare(`SELECT tm.agent_id AS id FROM team_members tm JOIN agents a ON a.id=tm.agent_id
      WHERE tm.team_id=? AND tm.role IN ('Worker','Developer') AND a.enabled=1 AND a.mode='cli'
      ORDER BY CASE tm.role WHEN 'Worker' THEN 0 ELSE 1 END LIMIT 1`).get(project.team_id);
    const taskId = existing?.id || newId();
    // Keep a new issue out of the queue until its handoff context has been imported.
    upsert.run(taskId, project.id, issue.title, issue.body || '', existing?.status || 'draft',
      'normal', 'github', sourceId, issue.updatedAt || null, issue.number, issue.url,
      existing?.agent_id || pipeline?.plan.id || worker?.id || null, existing?.created_at || now, now, pipeline ? 'plan' : '');
    if (existing) updated += 1;
    else created += 1;

    if (!existing || !existing.source_updated_at || issue.updatedAt > existing.source_updated_at) {
      try {
        const detail = await runCommand('gh', ['issue', 'view', sourceId, '--repo', project.github_repo, '--json', 'comments'], { timeout: 30_000 });
        const comments = JSON.parse(detail.stdout || '{}').comments || [];
        for (const comment of comments) {
          const body = String(comment.body || '');
          if (!body || body.includes(BOT_MARKER)) continue;
          const externalId = `gh:${project.github_repo}#${sourceId}:${comment.databaseId || comment.createdAt || comment.id}`;
          const result = db.prepare(`INSERT OR IGNORE INTO messages
            (id,task_id,sender,recipient,body,external_id,created_at) VALUES (?,?,?,?,?,?,?)`)
            .run(newId(), taskId,
              comment.author?.login || 'GitHub', 'team', body, externalId, comment.createdAt || now);
          if (result.changes) commentsAdded += 1;
        }
      } catch (error) {
        db.prepare('UPDATE tasks SET source_updated_at=NULL WHERE id=?').run(taskId);
        blocked = 'Issue comments could not be loaded. Review the task before dispatching.';
        recordEvent(taskId, 'github_comment_sync_failed', 'GitHub', `Issue #${sourceId} 评论拉取失败：${error.message}`);
      }
    }
    if (!existing && project.auto_dispatch) {
      if (project.auto_delivery) {
        viewer ??= (await runCommand('gh',['api','user','--hostname','github.com','--jq','.login'],{timeout:15_000})).stdout.trim().toLowerCase();
        if (!viewer || issue.author?.login?.toLowerCase() !== viewer) {
          recordEvent(taskId,'dispatch_skipped','Agent Hub','Only issues opened by the signed-in GitHub user run automatically.');
          continue;
        }
      }
      const settings = db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);
      if (!settings.auto_dispatch || ['team_id','github_repo','auto_pipeline','auto_delivery'].some(key=>settings[key]!==project[key])) continue;
      const owner = db.prepare(`SELECT id FROM projects WHERE github_repo=? COLLATE NOCASE AND auto_dispatch=1
        ORDER BY auto_delivery DESC,auto_sync DESC,auto_pipeline DESC,created_at DESC,id LIMIT 1`).get(project.github_repo);
      if (owner?.id !== project.id || db.prepare(`SELECT 1 FROM tasks WHERE issue_url=? COLLATE NOCASE AND id<>? AND status NOT IN ('draft','cancelled')`).get(issue.url,taskId)) {
        recordEvent(taskId,'dispatch_skipped','Agent Hub','Another project handles this GitHub Issue.');
        continue;
      }
      if (blocked || !(pipeline?.implement?.id || worker?.id)) recordEvent(taskId, 'dispatch_failed', 'Agent Hub', blocked || 'No enabled CLI worker in this team.');
      else db.prepare("UPDATE tasks SET status='queued' WHERE id=? AND status='draft' AND agent_id=?").run(taskId, pipeline?.plan.id || worker.id);
    }
  }

  if (created || updated || commentsAdded) {
    recordEvent(null, 'github_sync', 'GitHub', `${project.github_repo} 同步完成：${created} 个新 Issue、${updated} 个更新、${commentsAdded} 条新评论。`);
    emit?.('github.synced', { projectId, created, updated, commentsAdded });
  }
  return { repository: project.github_repo, fetched: issues.length, created, updated, commentsAdded, syncedAt: now };
}

export async function listPullRequests(projectId) {
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(projectId);
  if (!project?.github_repo) throw new Error('项目尚未配置 GitHub 仓库');
  const { stdout } = await runCommand('gh', ['pr', 'list', '--repo', project.github_repo, '--state', 'all', '--limit', '30', '--json', 'number,title,state,url,headRefName,updatedAt,author'], { timeout: 30_000 });
  return JSON.parse(stdout || '[]');
}

export { createPullRequest } from './git.mjs';

export async function publishGitHubComment(taskId, body) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  const project = task && db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id);
  if (!task?.issue_number || !project?.github_repo) throw new Error('任务没有关联 GitHub Issue');
  const marker = `<!-- agent-hub:${task.id}:approval -->`;
  await runCommand('gh', ['issue', 'comment', String(task.issue_number), '--repo', project.github_repo, '--body', `${body}\n\n${marker}`], { timeout: 30_000 });
  recordEvent(taskId, 'github_comment_published', 'Human Owner', `已向 ${project.github_repo}#${task.issue_number} 发布评论。`);
}

export function commentBotMarker() {
  return BOT_MARKER;
}
