// Keep the user's Git form and diff open while the underlying task receives live updates.
export async function openGit({ scope, id, publish, request, tr, esc, icon, onChange }) {
  const previous = document.getElementById('git-dialog');
  if (previous?.open) return;
  previous?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'git-dialog';
  dialog.setAttribute('aria-labelledby', 'git-heading');
  const endpoint = `/api/${scope}/${encodeURIComponent(id)}`;
  const task = scope === 'tasks';
  const fields = {};
  let state, busy = false, changed = false, notice = '', failed = false, selected = 0, view = 'all', revision = 0;
  const find = selector => dialog.querySelector(selector);
  const fileKinds = { '?': tr('New','新增'), A: tr('Added','已添加'), D: tr('Deleted','删除'), M: tr('Modified','修改'), T: tr('Type','类型变更'), U: tr('Conflict','冲突') };
  const labels = {
    'commit-push': tr('Commit & push','提交并推送'),
    stage: tr('Stage','暂存'), unstage: tr('Unstage','取消暂存'), commit: tr('Commit','提交'), push: tr('Push','推送'),
    fetch: tr('Fetch','获取远端更新'), pull: tr('Pull · fast-forward only','拉取 · 仅快进'), branch: tr('Create & switch','新建并切换'),
    switch: tr('Switch','切换'), refresh: tr('Refresh','刷新'), publish: tr('Create PR','创建 PR'),
  };
  const button = (action, label, disabled = false, primary = false, index = '') =>
    `<button type="button" data-git="${action}" data-index="${index}" class="button button-small button-${primary ? 'primary' : 'secondary'}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  const link = url => `<a class="button button-secondary" href="${esc(url)}" target="_blank" rel="noreferrer">${tr('Open PR','查看 PR')}${icon('external')}</a>`;
  const heading = () => `<header class="modal-header"><div><div class="eyebrow">${task ? tr('TASK WORKTREE','任务工作区') : tr('PROJECT DIRECTORY','项目目录')}</div>
    <h2 id="git-heading">${publish ? tr('Publish pull request','发布 Pull Request') : tr('Git changes','Git 变更')}</h2></div>
    <button class="icon-button" data-git="close" aria-label="${tr('Close','关闭')}">${icon('close')}</button></header>`;
  const feedback = () => notice ? `<div class="git-feedback ${failed ? 'git-error' : ''}" role="status">${esc(notice)}</div>` : '';

  function changes() {
    const { files, blocked } = state;
    if (!files.length) return `<div class="git-clean">${icon('check')}${tr('Working tree clean','工作区干净')}</div>`;
    const count = files.filter(f => f.staged).length;
    return `<div class="git-subhead"><strong>${tr('Changes','变更')} · ${files.length}</strong>
      ${publish ? '' : `<span>${count} ${tr('staged','已暂存')}</span><button class="text-button" data-git="stage" ${blocked || !files.some(f=>f.unstaged) ? 'disabled' : ''}>${tr('Stage all','全部暂存')}</button><button class="text-button" data-git="unstage" ${blocked || !count ? 'disabled' : ''}>${tr('Unstage all','全部取消暂存')}</button>`}</div>
      <div class="git-files">${files.map((f,i) => `<div class="git-file ${i === selected ? 'is-active' : ''}">
        <button class="git-filename" data-git="diff" data-index="${i}" aria-pressed="${i === selected}"><span>${esc(fileKinds[f.code.trim()[0]] || f.code)}</span><b>${esc(f.path)}</b>
        ${f.staged ? `<small>${f.unstaged ? tr('Partly staged','部分暂存') : tr('Staged','已暂存')}</small>` : ''}</button>
        ${!publish && f.unstaged ? button('stage',labels.stage,blocked,false,i) : ''}${!publish && f.staged ? button('unstage',labels.unstage,blocked,false,i) : ''}</div>`).join('')}</div>
      <div class="git-diff-tabs"><strong>${tr('Diff','差异')}</strong>${['all','staged','working'].map((mode,i) => `<button data-git="view" data-index="${mode}" aria-pressed="${mode === view}" ${mode==='staged'&&!files[selected]?.staged || mode==='working'&&!files[selected]?.unstaged ? 'disabled' : ''}>${[tr('Combined','全部'),tr('Staged','已暂存'),tr('Unstaged','未暂存')][i]}</button>`).join('')}</div>
      <pre id="git-diff" tabindex="0">${tr('Loading diff…','正在读取差异…')}</pre>`;
  }

  function committedChanges() {
    if (!task) return '';
    if (!state.comparisonAvailable) return `<p class="git-hint">${tr('Base branch unavailable. Fetch from origin or check the project base branch.', '无法比较目标分支。请获取远端更新或检查项目基线分支。')}</p>`;
    if (!state.committed.length) return '';
    return `<details class="git-section git-committed" ${publish || !state.files.length ? 'open' : ''}>
      <summary>${tr('Already committed vs.', '已提交的变更，相对')} ${esc(state.base)} · ${state.committed.length}</summary>
      <div class="git-files">${state.committed.map((file,i) => `<div class="git-file"><button type="button" class="git-filename" data-git="committed" data-index="${i}"><span>${esc(fileKinds[file.code] || file.code)}</span><b>${esc(file.path)}</b>${icon('arrow')}</button></div>`).join('')}</div>
      <pre class="git-preview" hidden tabindex="0"></pre></details>`;
  }

  function tools() {
    const { files, blocked, head, remote, branch, history } = state;
    const branches = state.branches.filter(name => !name.startsWith('agent-hub/'));
    const dirty = files.length > 0;
    return `<div class="git-toolbar">${button('fetch',labels.fetch,blocked || !remote)}${button('pull',labels.pull,blocked || !remote || dirty || !head)}
      ${button('push',labels.push,blocked || !remote || !head)}${button('refresh',icon('refresh') + labels.refresh)}</div>
      ${task ? '' : `<details class="git-section"><summary>${tr('Local branches','本地分支')} · ${branches.length}</summary>
      <div class="git-pair"><select aria-label="${tr('Local branch','本地分支')}" name="target">${branches.map(name => `<option ${name === (fields.target || branch) ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select>${button('switch',labels.switch,blocked || dirty || !branches.length)}</div>
      <div class="git-pair"><input name="newBranch" placeholder="${tr('New branch name','新分支名称')}" value="${esc(fields.newBranch || '')}" />${button('branch',labels.branch,blocked || dirty)}</div>
      ${dirty ? `<small>${tr('Commit your changes before switching branches.','请先提交修改，再切换分支。')}</small>` : ''}</details>`}
      <details class="git-section"><summary>${tr('Recent commits','最近提交')} · ${history.length}</summary>
      ${history.map(c => `<div class="git-log"><code>${esc(c.hash)}</code><span>${esc(c.subject)}</span><time>${esc(c.date.slice(0,10))}</time></div>`).join('')}</details>`;
  }

  function delivery() {
    return `<div class="git-destination">${icon('github')}<span>${esc(state.repo)}</span><span>${tr('Base','目标分支')} <b>${esc(state.base)}</b></span></div>
      <p class="git-hint">${state.files.length ? tr('All listed changes, including new files, will be committed to this task branch.','将把所列变更和新文件一起提交到此任务分支。') : tr('The branch is clean. No extra commit will be made.','工作区干净，会直接推送已有提交。')} ${tr('An existing open PR for this branch will be reused.','同一分支已有开放的 PR 时会直接更新。')}</p>
      <div class="git-pr-fields"><label>${tr('PR title','PR 标题')}<input name="title" maxlength="256" value="${esc(fields.title)}" required /></label>
      <label>${tr('Description','说明')}<textarea rows="2" name="body" maxlength="65536">${esc(fields.body)}</textarea></label>
      <label class="git-checkbox"><input type="checkbox" name="draft" ${fields.draft ? 'checked' : ''} />${tr('Create as draft','创建草稿 PR')}</label></div>`;
  }

  function render() {
    if (!dialog.open) return;
    const scroll = find('.git-scroll')?.scrollTop || 0;
    const fileScroll = find('.git-files')?.scrollTop || 0;
    const expanded = [...dialog.querySelectorAll('details')].map(el => el.open);
    if (!state) {
      dialog.innerHTML = `${heading()}<div class="git-scroll">${feedback() || tr('Reading Git status…','正在读取 Git 状态…')}${failed ? button('refresh',labels.refresh) : ''}</div>`;
      return;
    }
    const { branch, head, upstream, ahead, behind, files, blocked, canPublish, prUrl } = state;
    const dirty = files.length > 0;
    const staged = files.some(f => f.staged);
    const commitPush = dirty && state.remote ? button('commit-push', staged
      ? tr('Commit staged & push','提交已暂存并推送') : tr('Commit all & push','全部提交并推送'), blocked, true, staged ? 'staged' : 'all') : '';
    const publishLabel = dirty ? tr('Commit, push & create PR','提交、推送并创建 PR') : tr('Push & create PR','推送并创建 PR');
    dialog.innerHTML = `${heading()}<div class="git-scroll">
      <div class="git-info"><strong>${esc(state.task || state.project)}</strong><div>${icon('branch')}<b>${esc(branch || 'HEAD')}</b><code>${esc(head.slice(0,8))}</code></div>
        ${publish ? '' : `<small>${esc(upstream || state.remote || tr('Local only','仅本地'))} ${upstream ? ` · ↑ ${ahead} ${tr('ahead','领先')} · ↓ ${behind} ${tr('behind','落后')}` : ''}</small>`}</div>
      ${blocked ? `<div class="git-feedback git-error">${esc(blocked)}</div>` : ''}
      ${publish ? delivery() : tools()}${committedChanges()}${changes()}
      </div><footer class="git-bottom">${feedback()}
      ${dirty ? `<label>${tr('Commit message','提交说明')}<input name="message" maxlength="4000" value="${esc(fields.message)}" placeholder="${tr('Describe the change','简要描述变更')}" /></label>` : ''}
      <div class="git-buttons">${publish ? `${button('manage',tr('Git changes','Git 变更'))}${button('refresh',labels.refresh)}${button('publish',icon('github')+(prUrl ? tr('Push & update PR','推送并更新 PR') : publishLabel), blocked || !canPublish || !state.remote,true)}`
        : `${prUrl ? link(prUrl) : ''}${canPublish ? button('preview',icon('github')+tr('Publish PR','发布 PR'),blocked) : ''}${dirty ? `${button('commit',tr('Commit all','全部提交'),blocked,!staged && !commitPush,'all')}${button('commit',tr('Commit staged','提交已暂存'),blocked || !staged,staged && !commitPush,'staged')}${commitPush}` : button('close',tr('Done','完成'),false,true)}`}</div></footer>`;
    dialog.querySelectorAll('details').forEach((el,i) => { if (expanded[i] !== undefined && !el.classList.contains('git-committed')) el.open = expanded[i]; });
    find('.git-scroll').scrollTop = scroll;
    if (find('.git-files')) find('.git-files').scrollTop = fileScroll;
    if (dirty) void loadDiff();
  }

  async function loadDiff(file = state.files[selected], mode = view, target = find('#git-diff')) {
    const current = String(++revision);
    target.dataset.revision = current;
    target.hidden = false;
    target.textContent = tr('Loading diff…','正在读取差异…');
    try {
      const data = await request(`${endpoint}/git/diff?${new URLSearchParams({file:file.path,view:mode})}`);
      if (current !== target.dataset.revision) return;
      target.innerHTML = data.text.split('\n').map(line => `<span class="${line.startsWith('+')?'added':line.startsWith('-')?'removed':line.startsWith('@@')?'hunk':''}">${esc(line)}</span>`).join('\n')
        || tr('No changes in this view.','此视图暂无变更。');
      if (data.truncated) target.append(tr('\nPreview truncated.','\n预览已截断。'));
    } catch (error) { if (current === target.dataset.revision) target.textContent = error.message; }
  }

  async function refresh() {
    const last = state?.files[selected]?.path;
    state = await request(`${endpoint}/git`);
    selected = Math.max(0,state.files.findIndex(f => f.path === last));
    view = 'all';
    fields.message ??= state.message;
    fields.title ??= state.task;
    fields.body ??= state.prBody;
  }

  async function act(action, index) {
    if (busy) return;
    if (action === 'close') return dialog.close();
    if (action === 'committed') {
      dialog.querySelectorAll('.git-committed .git-file').forEach((el,i) => el.classList.toggle('is-active',i === Number(index)));
      return loadDiff(state.committed[Number(index)],'committed',find('.git-committed pre'));
    }
    if (action === 'diff' || action === 'view') {
      if (action === 'diff') { selected = Number(index); view = 'all'; } else view = index;
      return render();
    }
    if (action === 'manage' || action === 'preview') {
      publish = action === 'preview';
      render(); find('.git-scroll').scrollTop = 0;
      return;
    }
    const body = { version: state?.version };
    if (action === 'stage' || action === 'unstage') {
      body.files = (index !== '' ? [state.files[Number(index)]] : state.files.filter(f => action === 'stage' ? f.unstaged : f.staged)).map(f => f.path);
    }
    if (action === 'commit' || action === 'commit-push' || action === 'publish') {
      body.message = fields.message.trim();
      if (state.files.length && !body.message) return find('[name=message]').focus();
      if (action !== 'publish') body.mode = index;
      else {
        if (!fields.title.trim()) return find('[name=title]').focus();
        Object.assign(body,{title:fields.title,body:fields.body,draft:!!fields.draft});
      }
    }
    if (action === 'switch') body.name = find('[name=target]').value;
    if (action === 'branch') body.name = fields.newBranch?.trim();
    if (action === 'push' && !confirm(tr(`Push committed changes on ${state.branch} to ${state.remote}?`,`推送 ${state.branch} 的已有提交至 ${state.remote}？`))) return;
    busy = true; failed = false; notice = '';
    dialog.setAttribute('aria-busy','true');
    dialog.querySelectorAll('button,input,textarea,select').forEach(el => { el.disabled = true; });
    const pending = document.createElement('div');
    pending.className = 'git-pending'; pending.role = 'status';
    pending.textContent = action === 'publish' ? tr('Publishing task branch…','正在发布任务分支…') : tr('Updating Git…','正在更新 Git…');
    dialog.append(pending);
    try {
      if (action !== 'refresh') {
        const result = await request(action === 'publish' ? `${endpoint}/pull-request` : `${endpoint}/git/${action}`, {method:'POST',body});
        changed = true;
        if (result.url) {
          publish = false;
          notice = (result.reused ? tr('Pull request updated','PR 已更新') : tr('Pull request created','PR 已创建')) + ` · #${result.url.split('/').pop()}`;
        } else notice = `${labels[action]} ${result.hash || ''} ✓`;
        if (result.hash) fields.message = undefined;
        if (action === 'branch') fields.newBranch = '';
        if (action === 'switch' || action === 'branch') fields.target = '';
      }
    } catch (error) {
      failed = true; notice = error.message;
      if (action === 'publish' || action === 'commit-push') changed = true;
    }
    try { await refresh(); }
    catch (error) { failed = true; notice = [notice,error.message].filter(Boolean).join(' '); state = null; }
    busy = false; dialog.removeAttribute('aria-busy'); render();
  }

  dialog.addEventListener('input', event => {
    const el = event.target;
    if (el.name) fields[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  });
  dialog.addEventListener('click', event => {
    const el = event.target.closest('[data-git]');
    if (el) void act(el.dataset.git,el.dataset.index ?? '');
  });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { dialog.remove(); if (changed) void onChange(); }, {once:true});
  document.body.append(dialog);
  dialog.showModal(); render();
  try { await refresh(); } catch (error) { notice = error.message; failed = true; }
  render();
}
