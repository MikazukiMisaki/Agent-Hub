import path from 'node:path';
import { existsSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { db, nowIso, recordEvent } from './db.mjs';
import { git, gh, changedFiles, untrackedEvidence, reviewSnapshot } from './git-tools.mjs';

const busy = new Set();
const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
const stale = 'The branch or files changed. Refresh Git and review the latest changes.';
const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
const lines = text => text.trimEnd().split(/\r?\n/).filter(Boolean);
const taskKey = id => `tasks/${id}`;

export function assertGitIdle(id) {
  if (busy.has(taskKey(id))) throw conflict('A Git operation is in progress.');
}

function context(scope, id) {
  const task = scope === 'tasks' ? db.prepare('SELECT * FROM tasks WHERE id=?').get(id) : null;
  if (scope === 'tasks' && (!task?.worktree || !task.branch)) throw new Error('Prepare the task worktree first.');
  const project = db.prepare('SELECT * FROM projects WHERE id=?').get(task?.project_id || id);
  if (!project) throw new Error('Project not found.');
  return { project, task, cwd: task?.worktree || project.path };
}

async function inspect({ project, task, cwd }) {
  const [root, common, expected, directory, branch, head, files, remoteNames] = await Promise.all([
    git(cwd, ['rev-parse', '--show-toplevel']), git(cwd, ['rev-parse','--path-format=absolute','--git-common-dir']),
    git(project.path, ['rev-parse','--path-format=absolute','--git-common-dir']), git(cwd, ['rev-parse','--absolute-git-dir']),
    git(cwd, ['branch','--show-current']), git(cwd, ['rev-parse','--verify','HEAD']).catch(() => ''),
    changedFiles(cwd), git(cwd, ['remote']),
  ]);
  const [actualRoot, expectedRoot, commonPath, expectedPath] = await Promise.all([root.trim(), cwd, common.trim(), expected.trim()].map(p => realpath(p)));
  if (actualRoot !== expectedRoot || commonPath !== expectedPath) throw conflict('This folder no longer matches the connected repository.');
  const name = branch.trim();
  if (task && (name !== task.branch || !name.startsWith('agent-hub/') || name === project.base_ref)) {
    throw conflict('The checked-out branch does not match the task branch. Restore the original task branch first.');
  }
  const inProgress = ['MERGE_HEAD','REVERT_HEAD','CHERRY_PICK_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_LOG']
    .some(marker => existsSync(path.join(directory.trim(), marker)));
  const blocked = !name ? 'Check out a branch before making changes.'
    : task && ['running','queued'].includes(task.status) ? 'Wait for the agent to finish or pause the task.'
    : task?.status === 'waiting_member' ? 'A member is working on this. Hand the work in or pause the task first.'
    : inProgress || files.some(f => f.conflict) ? 'Finish the current Git operation and resolve conflicts first.' : '';
  const stamps = [];
  for (let i = 0; i < files.length; i += 32) {
    stamps.push(...await Promise.all(files.slice(i,i+32).map(async file => {
      const info = await lstat(path.join(cwd, file.path)).catch(() => null);
      return [file.path,file.code,info?.size,info?.mtimeMs,info?.ctimeMs];
    })));
  }
  const origin = lines(remoteNames).includes('origin') ? (await git(cwd, ['remote','get-url','--push','--all','origin'])).trim() : '';
  const index = await git(cwd, ['diff','--cached','--raw','--no-abbrev','--no-renames','-z']);
  const version = createHash('sha256').update(JSON.stringify([name, head, index, stamps, origin, project.github_repo, project.base_ref])).digest('hex');
  return { branch: name, head: head.trim(), files, origin, blocked, version };
}

export function githubName(origin) {
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(origin)?.[1] || '';
}

export function baseBranch(project) {
  return project.base_ref.replace(/^(?:refs\/heads\/|refs\/remotes\/origin\/|origin\/)/, '');
}

async function comparisonRef({cwd,project}) {
  const base = baseBranch(project);
  const remote = `refs/remotes/origin/${base}`;
  await git(cwd,['check-ref-format',`refs/heads/${base}`]);
  return git(cwd,['rev-parse','--verify',remote]).then(() => remote, () => `refs/heads/${base}`);
}

async function branchChanges(ctx) {
  const ref = await comparisonRef(ctx);
  const result = await git(ctx.cwd, [...diffArgs,'--name-status','-z',`${ref}...HEAD`,'--']);
  const parts = result.split('\0');
  const files = [];
  for (let i=0; i+1<parts.length; i+=2) files.push({code:parts[i],path:parts[i+1]});
  return { ref, files };
}

export async function gitStatus(scope, id) {
  const ctx = context(scope,id);
  const { cwd, project, task } = ctx;
  const { origin, ...state } = await inspect(ctx);
  if (task?.delivery_state) state.blocked = 'GitHub delivery is managed by Agent Hub.';
  const [history, branches, upstream, comparison] = await Promise.all([
    state.head ? git(cwd, ['log','-12','--format=%h%x00%s%x00%aI']) : '',
    git(cwd, ['for-each-ref','--format=%(refname:strip=2)','refs/heads']),
    git(cwd, ['rev-parse','--abbrev-ref','--symbolic-full-name','@{upstream}']).catch(() => ''),
    task && state.head ? branchChanges(ctx).catch(() => null) : null,
  ]);
  const tracking = upstream.trim();
  const [ahead,behind] = tracking ? (await git(cwd,['rev-list','--left-right','--count', 'HEAD...@{upstream}'])).trim().split(/\s+/).map(Number) : [0,0];
  const repo = githubName(origin);
  return { ...state, project: project.name, task: task?.title || '', base: baseBranch(project), repo: project.github_repo,
    committed: comparison?.files || [], comparisonAvailable: Boolean(comparison),
    canPublish: !!task && !task.delivery_state && !!project.github_repo && ['awaiting_review','awaiting_approval','completed'].includes(task.status),
    remote: repo || (origin ? 'origin' : ''), upstream: tracking, ahead, behind, branches: lines(branches),
    message: task ? `${task.title}${task.issue_number ? ` (#${task.issue_number})` : ''}` : '',
    prBody: task?.issue_number ? `Refs #${task.issue_number}` : task?.title || '', prUrl: task?.pr_url || '',
    history: lines(history).map(line => { const [hash,subject,date] = line.split('\0'); return {hash,subject,date}; }) };
}

export async function gitDiff(scope, id, file, view) {
  const ctx = context(scope,id);
  const { files, head } = await inspect(ctx);
  const comparison = ctx.task && view === 'committed' ? await branchChanges(ctx) : null;
  const selected = (comparison?.files || files).find(f => f.path === file);
  if (!selected) throw conflict(stale);
  const args = comparison ? [`${comparison.ref}...HEAD`] : view === 'staged' ? ['--cached'] : view === 'working' ? [] : head ? ['HEAD'] : ['--cached'];
  const text = selected.code === '??' ? await untrackedEvidence(ctx.cwd,file)
    : await git(ctx.cwd,[...diffArgs, ...args, '--',file]);
  return { text: text.slice(0,100_000), truncated: text.length > 100_000 };
}

async function changeIndex(cwd, files, action, head) {
  if (!files.length) throw new Error('Select files first.');
  const args = action === 'stage' ? ['add','-A'] : head ? ['restore','--staged'] : ['rm','--cached','-f'];
  await git(cwd, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], {input: files.join('\0')+'\0'});
}

async function commit(ctx, state, message, mode) {
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw new Error('Enter a commit message (up to 4,000 characters).');
  if (mode === 'all') {
    const working = state.files.filter(f => f.unstaged).map(f => f.path);
    if (working.length) await changeIndex(ctx.cwd,working,'stage',state.head);
  } else if (mode !== 'staged' || !state.files.some(f => f.staged)) throw new Error('Stage the files to commit first.');
  await git(ctx.cwd, ['commit','--file=-'], { input: message.trim()+'\n', timeout: 120_000 });
  return (await git(ctx.cwd,['rev-parse','--short','HEAD'])).trim();
}

async function push(ctx, state) {
  if (!state.head || !state.origin) throw new Error('A commit and an origin remote are required to push.');
  if (lines(state.origin).length !== 1) throw new Error('Choose a single push URL for origin first.');
  const [branch,head] = await Promise.all([git(ctx.cwd, ['branch','--show-current']),git(ctx.cwd,['rev-parse','HEAD'])]);
  const current = branch.trim();
  if (current !== state.branch || head.trim() !== state.head) throw conflict(stale);
  const ref = `refs/heads/${current}`;
  await git(ctx.cwd, ['push','--set-upstream','origin',`${ref}:${ref}`], {timeout:120_000});
}

async function pullRequest(ctx, state, input, { repositoryName, command }, automated = false) {
  const { task, project, cwd } = ctx;
  const repo = project.github_repo;
  const base = baseBranch(project);
  const actor = automated ? 'Agent Hub' : 'Human Owner';
  if (!task || !repo || !(automated ? task.status === 'delivering' && task.delivery_state === 'publish' : ['awaiting_review','awaiting_approval','completed'].includes(task.status))) throw new Error('This task is not ready for a pull request.');
  if (repositoryName(state.origin).toLowerCase() !== repo.toLowerCase()) throw new Error('The push URL for origin does not match the GitHub repository in project settings.');
  if (state.branch === base || !base || base.startsWith('-')) throw new Error('Choose a different base branch in project settings.');
  await git(cwd,['check-ref-format',`refs/heads/${base}`]);
  const title = input.title?.trim() || task.title;
  const body = input.body?.trim() || (task.issue_number ? `Refs #${task.issue_number}` : task.title);
  if (title.length > 256 || body.length > 65536) throw new Error('Shorten the pull request title or description.');
  const existingPR = async () => {
    const rows = JSON.parse(await command(cwd,['pr','list','--repo',repo,'--head',state.branch,'--state','open','--json','url,baseRefName,isCrossRepository']));
    const row = rows.find(item => !item.isCrossRepository);
    if (row && row.baseRefName !== base) throw new Error(`This branch already has a pull request into ${row.baseRefName}. Review it first.`);
    return row?.url;
  };
  let url = await existingPR();
  if (automated && task.pr_url && task.pr_url !== url) throw new Error('The original PR is no longer open on this branch.');
  let hash = '';
  let pushed = false;
  try {
    const fresh = await inspect(ctx);
    if (fresh.version !== state.version || fresh.blocked) throw conflict(stale);
    if (automated) {
      const snapshot = await reviewSnapshot(cwd);
      if (snapshot.tree !== task.delivery_tree || (state.files.length && snapshot.head !== task.delivery_head)) throw conflict(stale);
    }
    if (state.files.length) {
      hash = await commit(ctx,state,input.message || title,'all');
      recordEvent(task.id,'git_commit',actor,`Committed ${hash} on ${state.branch}.`);
    }
    const ready = await inspect(ctx);
    if (ready.blocked || ready.files.length || ready.origin !== state.origin) throw conflict('The worktree changed before push. Check the remaining files.');
    if (automated) {
      const [tree,parents] = (await git(cwd,['show','-s','--format=%T%n%P',ready.head])).trim().split('\n');
      if (tree !== task.delivery_tree || parents?.trim() !== task.delivery_head) throw conflict(stale);
    }
    if (!url && !(await branchChanges(ctx)).files.length) throw new Error('There are no changes compared with the base branch.');
    await push(ctx,ready);
    pushed = true;
    recordEvent(task.id,'git_push',actor,`Pushed ${ready.branch} to origin.`);
    const reused = Boolean(url);
    if (!url) {
      try {
        const output = await command(cwd,['pr','create','--repo',repo,'--base',base,'--head',state.branch,'--title',title,'--body-file','-',...(input.draft === true ? ['--draft'] : [])],body);
        url = lines(output).find(line => /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(line));
      } catch (error) {
        url = await existingPR().catch(() => '');
        if (!url) throw error;
      }
    }
    if (!url || !url.toLowerCase().startsWith(`https://github.com/${repo.toLowerCase()}/pull/`)) throw new Error('Refresh to check the pull request URL.');
    db.prepare('UPDATE tasks SET pr_url=?,updated_at=? WHERE id=?').run(url,nowIso(),task.id);
    recordEvent(task.id, reused ? 'github_pr_updated' : 'github_pr_created', actor, `${reused ? 'Updated' : 'Created'} PR ${url}`);
    return { url, hash, pushed, reused, head:ready.head };
  } catch (error) {
    if (hash || pushed) error.message = `${hash ? `Commit ${hash} saved. ` : ''}${pushed ? 'Branch pushed. ' : ''}${error.message}`;
    throw error;
  }
}

// Commits exactly the files that were accepted, on the task branch only. Running it again after a restart finds the commit.
export async function commitReviewed(id, message) {
  assertGitIdle(id);
  const ctx = context('tasks',id);
  const { task, cwd } = ctx;
  busy.add(taskKey(id));
  try {
    const state = await inspect(ctx);
    if (state.blocked) throw conflict(state.blocked);
    if (state.branch !== task.branch) throw conflict('The checked-out branch does not match the task branch.');
    const accepted = async () => {
      const snapshot = await reviewSnapshot(cwd);
      if (snapshot.tree !== task.delivery_tree) throw conflict('The files changed after they were accepted. Send the task back for a new review.');
      return snapshot.head;
    };
    let head = await accepted();
    if (head === task.delivery_head) {
      const hash = await commit(ctx,state,message,'all');
      recordEvent(id,'git_commit','Agent Hub',`Committed ${hash} on ${state.branch}.`);
      head = await accepted();
    }
    const [tree,parents] = (await git(cwd,['show','-s','--format=%T%n%P',head])).trim().split('\n');
    if (tree !== task.delivery_tree || parents?.trim() !== task.delivery_head) throw conflict('The commit does not match the accepted files. Check the task branch and its commit hooks.');
    return { head };
  } finally { busy.delete(taskKey(id)); }
}

export async function publishReviewed(id, github = {repositoryName:githubName, command:gh}, message = '') {
  assertGitIdle(id);
  const ctx = context('tasks',id);
  const { task } = ctx;
  busy.add(taskKey(id));
  try {
    const state = await inspect(ctx);
    if (state.blocked) throw conflict(state.blocked);
    const title = message ? message.split('\n')[0] : task.title.replace(/\s+/g,' ').trim().slice(0,240);
    const body = message ? message.split('\n').slice(2).join('\n') : `Independent review passed in Agent Hub.${task.issue_number ? `\n\nRefs #${task.issue_number}` : ''}`;
    return await pullRequest(ctx,state,{title,body,message},github,true);
  } finally { busy.delete(taskKey(id)); }
}

export async function gitAction(scope,id,action,input = {}, github = { repositoryName: githubName, command: gh }) {
  const key = `${scope}/${id}`;
  if (busy.has(key)) throw conflict('A Git operation is in progress.');
  const ctx = context(scope,id);
  const { cwd, task, project } = ctx;
  if (task?.delivery_state) throw conflict('This task is managed by automatic delivery. Use its task actions.');
  busy.add(key);
  try {
    const state = await inspect(ctx);
    if (state.blocked) throw conflict(state.blocked);
    if (input.version !== state.version) throw conflict(stale);
    if (action === 'pull-request') return await pullRequest(ctx,state,input,github);
    let hash = '';
    switch (action) {
      case 'stage': case 'unstage': {
        const allowed = new Set(state.files.filter(f => action === 'stage' ? f.unstaged : f.staged).map(f => f.path));
        if (!Array.isArray(input.files) || input.files.some(f => !allowed.has(f))) throw conflict(stale);
        await changeIndex(cwd,input.files,action,state.head);
        break;
      }
      case 'commit': hash = await commit(ctx,state,input.message,input.mode); break;
      case 'commit-push': {
        if (lines(state.origin).length !== 1) throw new Error('Choose a single push URL for origin first.');
        hash = await commit(ctx,state,input.message,input.mode);
        recordEvent(task?.id,'git_commit','Human Owner',`${project.name} · ${state.branch} · commit ${hash}`);
        try {
          const ready = await inspect(ctx);
          if (ready.blocked || ready.origin !== state.origin || ready.branch !== state.branch || !ready.head.startsWith(hash)) throw conflict(stale);
          await push(ctx,ready);
        } catch (error) {
          error.message = `Commit ${hash} saved locally. Retry with Push. ${error.message}`;
          throw error;
        }
        recordEvent(task?.id,'git_push','Human Owner',`${project.name} · ${state.branch} · push ${hash}`);
        return { action, hash, pushed: true };
      }
      case 'push': await push(ctx,state); break;
      case 'fetch': await git(cwd, ['fetch','origin'], {timeout:120_000}); break;
      case 'pull':
        if (state.files.length) throw conflict('Commit your changes before pulling.');
        await git(cwd,['pull','--ff-only','--no-rebase','origin',`refs/heads/${state.branch}`],{timeout:120_000});
        break;
      case 'switch': case 'branch': {
        if (task) throw new Error('Task worktrees stay on their assigned branch.');
        if (state.files.length) throw conflict('Commit your changes before switching branches.');
        if (typeof input.name !== 'string' || !input.name || input.name.startsWith('-') || input.name.startsWith('agent-hub/')) throw new Error('Choose a non-task branch name.');
        await git(cwd,['check-ref-format',`refs/heads/${input.name}`]);
        await git(cwd, action === 'branch' ? ['switch','-c',input.name] : ['switch','--no-guess','--',input.name]);
        break;
      }
      default: throw new Error('Unknown Git operation.');
    }
    recordEvent(task?.id, `git_${action}`, 'Human Owner', `${project.name} · ${state.branch} · ${action} ${hash || input.name || ''}`.trim());
    return { action, hash };
  } finally { busy.delete(key); }
}

export function createPullRequest(id, input) {
  return gitAction('tasks',id,'pull-request',input);
}
