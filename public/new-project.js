export async function openGitHubProject({ request, teams, teamId, esc, tr, icon, connected }) {
  if (document.querySelector('#new-repo')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'new-repo';
  dialog.setAttribute('aria-labelledby','new-repo-title');
  const label = tr('New GitHub project','新建 GitHub 项目');
  dialog.innerHTML = `<header class="modal-header"><div><div class="eyebrow">GITHUB</div><h2 id="new-repo-title">${label}</h2></div>
    <button type="button" class="icon-button" aria-label="${tr('Close','关闭')}" data-close>${icon('close')}</button></header>
    <form id="new-repo-form" class="modal-form">
      <div class="repo-source"><label><input type="radio" name="source" checked value="new">${tr('Start a new repository','新建仓库')}</label>
      <label><input type="radio" name="source" value="existing">${tr('Publish a local repository','发布本地仓库')}</label></div>
      <label>${tr('Repository name','仓库名称')}<span class="repo-name"><span id="repo-owner">…</span><input name="name" placeholder="my-project" maxlength="100" pattern="[a-zA-Z0-9_.\\-]+" required autofocus></span></label>
      <label>${tr('Description (optional)','项目描述（可选）')}<input name="description" maxlength="350"></label>
      <div class="form-grid"><label>${tr('Visibility','可见性')}<select name="visibility"><option value="private">${tr('Private','私有')}</option><option value="public">${tr('Public','公开')}</option></select></label>
      <label>${tr('Team','团队')}<select name="team_id" required>${teams.map(t=>`<option value="${esc(t.id)}" ${teamId===t.id?'selected':''}>${esc(t.label)}</option>`).join('')}</select></label></div>
      <label><span id="folder-label"></span><input name="folder" required autocomplete="off" /></label>
      <div class="form-check-row"><label class="toggle-line"><input type="checkbox" name="auto_sync" checked><span class="toggle-ui"></span>${tr('Sync Issues','同步 Issue')}</label>
      <label class="toggle-line"><input type="checkbox" name="auto_dispatch"><span class="toggle-ui"></span><span id="dispatch-label"></span></label></div>
      <label class="toggle-line"><input type="checkbox" name="auto_delivery"><span class="toggle-ui"></span>${tr('Automatic delivery','自动交付')}</label>
      <div class="modal-footnote" id="delivery-info"></div>
      <div class="modal-footnote" id="repo-summary"></div><div class="repo-error" role="alert" hidden></div>
      <div class="modal-actions"><button type="button" data-close class="button button-quiet">${tr('Cancel','取消')}</button>
      <button type="submit" class="button button-primary" disabled>${icon('github')}<span></span></button></div></form>`;
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const submit = form.querySelector('button[type=submit]');
  const error = dialog.querySelector('.repo-error');
  let busy = false, owner = '', parent = '', local = '';
  const existing = () => fields.source.value === 'existing';
  const showError = message => { error.hidden = !message; error.textContent = message; };
  function applyTeam() {
    const ready = teams.find(t=>t.id===fields.team_id.value)?.ready;
    fields.auto_delivery.disabled = !ready;
    fields.auto_delivery.checked = !!ready;
    dialog.querySelector('#delivery-info').textContent = ready ? tr('Plan, implement, review and open a PR. Approve to merge and close the issue.', '自动规划、执行、审核并创建 PR。验收通过后合并并关闭关联 Issue。') : tr('Select a team with a CLI lead, a writable worker and a reviewer to automate delivery.', '选择含 CLI 主控、可写执行成员和审核成员的团队即可自动交付。');
  }
  applyTeam();
  function describe() {
    const name = fields.name.value.trim() || 'my-project';
    const folder = fields.folder.value.trim().replace(/[\\/]+$/, '');
    const destination = `${folder}${folder.includes('\\') ? '\\' : '/'}${name}`;
    const summary = existing()
      ? tr('Publish the current committed branch of a clean Git repository with no origin.','发布本地仓库的当前分支。请使用没有 origin 且变更已提交的 Git 仓库。')
      : tr(`Create a README, clone to ${destination} and connect this team.`,`创建 README，克隆到 ${destination}，并绑定所选团队。`);
    dialog.querySelector('#folder-label').textContent = existing() ? tr('Local repository folder','本地仓库目录') : tr('Parent folder','本地父目录');
    dialog.querySelector('#repo-summary').textContent = summary;
    const visibility = fields.visibility.value;
    dialog.querySelector('#dispatch-label').textContent=fields.auto_delivery.checked?tr('Run my new issues','自动处理我新建的 Issue'):tr('Run all new issues','自动处理全部新 Issue');
    submit.querySelector('span').textContent = tr(`Create ${visibility} repo`, `创建${visibility==='public'?'公开':'私有'}仓库`);
    submit.disabled = !owner || busy;
  }
  dialog.querySelectorAll('[data-close]').forEach(el=>el.onclick=()=>{ if (!busy) dialog.close(); });
  dialog.oncancel = e => { if (busy) e.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  form.oninput = event => {
    if (event.target.name==='auto_delivery' && !fields.auto_delivery.checked) fields.auto_dispatch.checked=false;
    if (event.target.name==='team_id') applyTeam();
    if (event.target.name==='auto_dispatch' && fields.auto_dispatch.checked) fields.auto_sync.checked=true;
    if (!fields.auto_sync.checked) fields.auto_dispatch.checked=false;
    if (event.target.name === 'source') {
      if (existing()) { parent = fields.folder.value; fields.folder.value = local; }
      else { local = fields.folder.value; fields.folder.value = parent; }
    }
    describe();
  };
  form.onsubmit = async event => {
    event.preventDefault(); event.stopPropagation();
    if (busy || !owner) return;
    const data = new FormData(form);
    busy = true; showError(''); form.inert = true;
    submit.querySelector('span').textContent = tr('Creating and connecting…','正在创建并连接…');
    try {
      const project = await request('/api/github/new-project',{method:'POST',body:{...Object.fromEntries(data),owner,
        auto_sync:data.has('auto_sync'),auto_dispatch:data.has('auto_dispatch'),auto_pipeline:data.has('auto_delivery'),auto_delivery:data.has('auto_delivery')}});
      dialog.close();
      await connected(project);
    } catch (err) { showError(err.message); }
    finally { busy = false; form.inert = false; describe(); }
  };
  document.body.append(dialog); describe(); dialog.showModal();
  try {
    const info = await request('/api/github/new-project');
    owner = info.owner; parent = info.folder;
    dialog.querySelector('#repo-owner').textContent = `${owner} /`;
    if (!existing() && !fields.folder.value) fields.folder.value = parent;
    describe();
  } catch { showError(tr('Sign in with gh auth login, then reopen this form.','请先执行 gh auth login 登录，再重新打开此窗口。')); }
}
