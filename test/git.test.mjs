import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { git } from '../server/git-tools.mjs';

const base = process.platform === 'win32' ? path.join(tmpdir(), 'opencode') : tmpdir();
mkdirSync(base, {recursive:true});
const root = mkdtempSync(path.join(base, 'hub-git-test-'));
process.env.AGENT_HUB_DATA_DIR = path.join(root,'data');
const { db } = await import('../server/db.mjs');
const { gitStatus, gitDiff, gitAction } = await import('../server/git.mjs');
const { reviewSnapshot } = await import('../server/git-tools.mjs');
const { processDelivery, retryDelivery, reviseBlockedDelivery } = await import('../server/delivery.mjs');
const { decideApproval, getTask, createTeam, addAgent } = await import('../server/engine.mjs');
after(() => {
  db.close();
  rmSync(root, { recursive:true, force:true, maxRetries:3 });
});

async function fixture(id) {
  const repo = path.join(root,`${id} project`);
  const origin = path.join(root,`${id} remote.git`);
  await git(root,['init','--bare','--initial-branch=main',origin]);
  await git(root,['init','--initial-branch=main',repo]);
  await git(repo,['config','user.email','hub@example.invalid']);
  await git(repo,['config','user.name','Agent Hub Test']);
  await git(repo,['config','commit.gpgsign','false']);
  await git(repo,['config','core.autocrlf','false']);
  await git(repo,['remote','add','origin',origin]);
  writeFileSync(path.join(repo,'README.md'),'Initial\n');
  await git(repo,['add','.']);
  await git(repo,['commit','-m','Initial']);
  await git(repo,['push','-u','origin','main']);
  db.prepare(`INSERT INTO projects (id,name,path,github_repo,base_ref,created_at,updated_at) VALUES (?,?,?,'test/fixture','main','','')`).run(id,id,repo);
  return { repo,origin };
}

test('Report acceptance closes the exact issue without a PR and refuses unpublished files',async()=>{
  const {repo}=await fixture('report');
  const cwd=path.join(root,'report-worktree');
  await git(repo,['worktree','add','-b','agent-hub/report',cwd,'main']);
  await git(repo,['remote','set-url','--push','origin','https://github.com/test/fixture.git']);
  db.prepare(`INSERT INTO tasks (id,project_id,title,source,status,worktree,branch,created_at,updated_at,issue_number,issue_url)
    VALUES ('report','report','Research','github','awaiting_review',?,'agent-hub/report','','',11,'https://github.com/test/fixture/issues/11')`).run(cwd);
  db.exec(`INSERT INTO approvals (id,task_id,kind,title,body,status,created_at) VALUES ('report','report','acceptance','Report','Findings','pending','')`);
  const file=path.join(cwd,'notes.md');
  writeFileSync(file,'Undelivered');
  await assert.rejects(decideApproval('report','accept-report'),/unpublished/);
  rmSync(file);
  await decideApproval('report','accept-report');
  let closed=false;
  await processDelivery('report',()=>{},{command:async (_,args)=>{
    assert.equal(args[0],'issue');assert.equal(args[2],'11');assert.equal(args[4],'test/fixture');
    if(args[1]==='close') closed=true;
    return JSON.stringify({state:closed?'CLOSED':'OPEN'});
  }});
  assert.equal(getTask('report').status,'completed',getTask('report').delivery_error);
  assert.equal(getTask('report').issue_closed,1);
});

test('Automatic delivery gates merge on review, CI, human acceptance and exact PR head, then resumes issue closure',async()=>{
  const {repo,origin}=await fixture('automatic');
  const cwd=path.join(root,'reviewed');
  const branch='agent-hub/auto';
  await git(repo,['worktree','add','-b',branch,cwd,'main']);
  const members=['Main Orchestrator','Worker','Reviewer'].map(role=>({agent_id:addAgent({name:`Auto ${role}`,role,command:'unused',provider:'codex'}).id,role,permissions:role==='Worker'?['repo:write']:[]}));
  const team=createTeam({name:'Delivery',orchestrator_agent_id:members[0].agent_id,members});
  db.prepare("UPDATE projects SET team_id=?,auto_pipeline=1,auto_delivery=1,rework_limit=2 WHERE id='automatic'").run(team.id);
  const file=path.join(cwd,'hello.txt');
  writeFileSync(file,'one\n');
  const {head,tree}=await reviewSnapshot(cwd);
  assert.match(await git(cwd,['status','--porcelain']),/^\?\? hello/);
  const id='auto';
  db.prepare(`INSERT INTO tasks (id,project_id,title,source,status,stage,worktree,branch,created_at,updated_at,issue_number,issue_url,delivery_state,delivery_head,delivery_tree)
    VALUES (?,'automatic','Reviewed change','github','delivering','review',?,?,'','',7,'https://github.com/test/fixture/issues/7','publish',?,?)`).run(id,cwd,branch,head,tree);
  const url='https://github.com/test/fixture/pull/9';
  let creates=0, merges=0, closes=0, closed=false, state='OPEN', check='PENDING', drift=false;
  const github={repositoryName:()=> 'test/fixture',command:async (_,args)=>{
    if (args[0]==='pr' && args[1]==='list') return JSON.stringify(creates?[{url,baseRefName:'main',isCrossRepository:false}]:[]);
    if (args[0]==='pr' && args[1]==='create') { creates++; return url; }
    if (args[0]==='pr' && args[1]==='view') return JSON.stringify({state,headRefName:branch,baseRefName:'main',headRefOid:drift?'changed':(await git(origin,['rev-parse',branch])).trim(),mergeStateStatus:'CLEAN',statusCheckRollup:[{state:check,context:'build'}]});
    if (args[0]==='repo') return '{"squashMergeAllowed":true}';
    if (args[0]==='api') {
      assert.ok(args.includes('repos/test/fixture/pulls/9/merge'));
      assert.ok(args.includes('sha='+(await git(origin,['rev-parse',branch])).trim()));
      merges++;state='MERGED';return '{"merged":true}';
    }
    assert.equal(args[0],'issue');assert.equal(args[2],'7');assert.equal(state,'MERGED');
    if (args[1]==='view') return JSON.stringify({state:closed?'CLOSED':'OPEN'});
    if (!closes++) throw Error('Access denied');
    closed=true;
  }};
  const run=()=>processDelivery(id,()=>{},github);
  const current=()=>getTask(id);
  const approval=()=>db.prepare("SELECT id FROM approvals WHERE task_id=? AND status='pending'").get(id)?.id;
  writeFileSync(file,'unreviewed\n');
  await run();
  assert.equal(current().status,'delivery_failed');assert.equal(creates,0);
  writeFileSync(file,'one\n');retryDelivery(id);
  await Promise.all([run(),run()]);
  assert.equal(current().delivery_state,'checks',current().delivery_error);
  assert.equal(await git(origin,['show',`${branch}:hello.txt`]),'one\n');
  await run();assert.ok(current().retry_at);assert.equal(approval(),undefined);
  check='FAILURE';await run();assert.equal(current().status,'queued');assert.equal(current().rework_count,1);
  assert.equal(current().agent_id,members[1].agent_id);assert.match(current().messages.at(-1).body,/build/);
  async function reviewedAgain(text) {
    writeFileSync(file,text);
    const snapshot=await reviewSnapshot(cwd);
    db.prepare("UPDATE tasks SET status='delivering',delivery_state='publish',stage='review',delivery_tree=? WHERE id=?").run(snapshot.tree,id);
    await run();check='SUCCESS';await run();
    assert.equal(current().status,'awaiting_approval',current().delivery_error);
    assert.equal(creates,1);assert.equal(merges,0);assert.equal(closes,0);
  }
  await reviewedAgain('two\n');
  const first=approval();await decideApproval(first,'reject','Include tests.');
  assert.equal(current().status,'queued');assert.equal(current().stage,'implement');assert.equal(current().messages.at(-1).body,'Include tests.');
  assert.equal(current().rework_count,0);assert.equal(current().pr_url,url);
  await assert.rejects(decideApproval(first,'approve'));
  await reviewedAgain('three\n');
  await decideApproval(approval(),'approve');drift=true;await run();
  assert.match(current().delivery_error,/commit changed/);assert.equal(merges,0);
  drift=false;retryDelivery(id);await run();
  assert.equal(current().delivery_state,'close');assert.equal(current().status,'delivery_failed');
  await assert.rejects(reviseBlockedDelivery(id,'Too late',github.command),/cannot be revised/);
  retryDelivery(id);await run();
  assert.equal(current().status,'completed');assert.equal(current().issue_closed,1);assert.equal(merges,1);assert.equal(creates,1);assert.equal(closes,2);
});

test('New GitHub project validates account, clones and connects a repo without duplicate creation after interrupted clone', async()=>{
  const {origin}=await fixture('clone');
  const {newGitHubProject}=await import('../server/new-project.mjs');
  const input={name:'new-repository',folder:root,source:'new',visibility:'private',owner:'demo',team_id:db.prepare('SELECT id FROM teams LIMIT 1').get().id};
  let created=0,clones=0;
  const command=async (cwd,args)=>{
    if (args[0]==='api') return 'demo';
    if (args[1]==='view') return 'PRIVATE';
    if (args[1]==='create') { assert.ok(args.includes('--private'));assert.ok(args.includes('--add-readme'));created++;return ''; }
    if (!clones++) throw Error('Network timeout');
    await git(cwd,['clone',origin,args[3]]);
    await git(args[3],['remote','set-url','origin','https://github.com/demo/new-repository.git']);
  };
  await assert.rejects(newGitHubProject({...input,owner:'other'},command),/account changed/);
  await assert.rejects(newGitHubProject(input,command),/Retry with the same settings/);
  const project=await newGitHubProject(input,command);
  assert.equal(project.github_repo,'demo/new-repository');assert.equal(project.base_ref,'main');assert.equal(created,1);
  await assert.rejects(newGitHubProject(input,command),/already connected/);
});

test('Project Git stages exact paths, preserves unstaged work and syncs a normal branch with a bare remote',async () => {
  const { repo,origin } = await fixture('project');
  const status = () => gitStatus('projects','project');
  const act = async (name, input = {}) => gitAction('projects','project',name,{version:(await status()).version,...input});
  const special = '中文 file [1].txt';
  const initial = await status();
  writeFileSync(path.join(repo,special),'alpha\n');
  writeFileSync(path.join(repo,'README.md'),'Updated\n');
  await assert.rejects(act('commit',{version:initial.version,mode:'all',message:'Outdated'}), /changed/);
  await act('stage',{files:[special]});
  assert.equal((await status()).files.find(f=>f.path===special).staged,true);
  await act('unstage',{files:[special]});
  assert.equal(readFileSync(path.join(repo,special),'utf8'),'alpha\n');
  await act('stage',{files:[special]});
  writeFileSync(path.join(repo,special),'beta\n');
  assert.match((await gitDiff('projects','project',special,'staged')).text,/\+alpha/);
  assert.match((await gitDiff('projects','project',special,'working')).text,/\+beta/);
  await act('commit',{mode:'staged',message:'Stage only 你好'});
  assert.equal(await git(repo,['show',`HEAD:${special}`]),'alpha\n');
  assert.equal(await git(repo,['show','HEAD:README.md']),'Initial\n');
  await assert.rejects(act('pull'),/Commit your changes/);
  await act('commit',{mode:'all',message:'Remaining files'});
  assert.equal((await status()).files.length,0);
  assert.equal((await status()).ahead,2);
  await act('push');
  assert.equal(await git(origin,['show',`main:${special}`]),'beta\n');
  await act('branch',{name:'other'});
  assert.equal((await status()).branch,'other');
  writeFileSync(path.join(repo,'README.md'),'Remote\n');
  await act('commit',{mode:'all',message:'Remote update'});
  await git(repo,['push','origin','other:main']);
  await act('switch',{name:'main'});
  await act('fetch');
  assert.equal((await status()).behind,1);
  await act('pull');
  assert.equal((await status()).behind,0);
  assert.equal(readFileSync(path.join(repo,'README.md'),'utf8'),'Remote\n');
});

test('Commit and push preserves unstaged edits and retains the commit if the remote rejects it', async () => {
  const { repo, origin } = await fixture('sync');
  const act = async (action, input) => gitAction('projects','sync',action,{version:(await gitStatus('projects','sync')).version,...input});
  const file = path.join(repo,'README.md');
  writeFileSync(file,'Reviewed\n');
  await act('stage',{files:['README.md']});
  writeFileSync(file,'In progress\n');
  await act('commit-push',{mode:'staged',message:'Reviewed only'});
  assert.equal(await git(origin,['show','main:README.md']),'Reviewed\n');
  assert.equal(readFileSync(file,'utf8'),'In progress\n');
  await git(repo,['remote','set-url','origin',path.join(root,'unavailable.git')]);
  await assert.rejects(act('commit-push',{mode:'all',message:'Finish'}),/saved locally.*Push/);
  await git(repo,['remote','set-url','origin',origin]);
  await act('push');
  assert.equal(await git(origin,['show','main:README.md']),'In progress\n');
  assert.equal((await git(origin,['rev-list','--count','main'])).trim(),'3');
});

test('Task delivery commits new and modified files, retries a failed PR after push and reuses the open PR', async () => {
  const {repo,origin} = await fixture('delivery');
  const cwd = path.join(root,'task worktree');
  const branch = 'agent-hub/task';
  await git(repo,['worktree','add','-b',branch,cwd,'main']);
  db.prepare(`INSERT INTO tasks (id,project_id,title,status,worktree,branch,created_at,updated_at,issue_number) VALUES ('check','delivery','Delivery title','completed',?,?,'','',3)`).run(cwd,branch);
  const status = () => gitStatus('tasks','check');
  const url = 'https://github.com/test/fixture/pull/8';
  let creates = 0;
  const github = {
    repositoryName: value => { assert.equal(path.resolve(value),path.resolve(origin)); return 'test/fixture'; },
    command: async (directory,args,body) => {
      assert.equal(directory,cwd);
      assert.equal(args[args.indexOf('--head')+1],branch);
      if (args[1] === 'list') return creates >= 2 ? JSON.stringify([{url,baseRefName:'main',isCrossRepository:false}]) : '[]';
      assert.equal(args[1],'create');
      assert.equal(args[args.indexOf('--base')+1],'main');
      assert.ok(args.includes('--draft'));
      assert.equal(body,'Refs #3');
      if (++creates === 1) throw new Error('GitHub temporarily unavailable');
      return `${url}\n`;
    },
  };
  const publish = version => gitAction('tasks','check','pull-request',{version,draft:true,message:'Delivery from Agent Hub'},github);
  const empty = await status();
  await assert.rejects(publish(empty.version), /no changes compared/);
  await assert.rejects(gitAction('tasks','check','switch',{name:'main',version:empty.version}),/assigned branch/);
  writeFileSync(path.join(cwd,'README.md'),'Update\n');
  writeFileSync(path.join(cwd,'NEW.md'),'New\n');
  const before = await status();
  assert.match((await gitDiff('tasks','check','NEW.md')).text,/final newline: yes[\s\S]*\+New/);
  await assert.rejects(gitAction('tasks','check','pull-request',{version:before.version}),/does not match/);
  const attempt = publish(before.version);
  await assert.rejects(publish(before.version),/in progress/);
  await assert.rejects(attempt,/Commit .* saved\. Branch pushed\. GitHub temporarily unavailable/);
  assert.equal(await git(origin,['show',`${branch}:NEW.md`]),'New\n');
  assert.equal(await git(origin,['show',`${branch}:README.md`]),'Update\n');
  assert.equal(await git(origin,['show','main:README.md']),'Initial\n');
  const clean = await status();
  assert.equal(clean.files.length,0);
  assert.deepEqual(clean.committed.map(f=>f.path),['NEW.md','README.md']);
  assert.match((await gitDiff('tasks','check','NEW.md','committed')).text,/\+New/);
  const first = await publish(clean.version);
  assert.equal(first.url,url);
  assert.equal(first.hash,'');
  assert.equal((await status()).prUrl,url);
  const again = await publish((await status()).version);
  assert.equal(again.reused,true);
  assert.equal(creates,2);
  assert.equal((await status()).history.length,2);
  assert.equal(db.prepare("SELECT count(*) n FROM events WHERE type='git_commit' AND task_id='check'").get().n,1);
  assert.equal(db.prepare("SELECT status FROM tasks WHERE id='check'").get().status,'completed');
});

test('With automatic acceptance an accepted change merges by itself, and a real-client check still waits for the owner',async()=>{
  for (const owner of [0,1]) {
    const id=`accepted${owner}`, branch=`agent-hub/${id}`, cwd=path.join(root,`${id}-tree`);
    const {repo,origin}=await fixture(id);
    await git(repo,['worktree','add','-b',branch,cwd,'main']);
    db.prepare('UPDATE projects SET auto_pipeline=1,auto_delivery=1,auto_accept=1,rework_limit=2 WHERE id=?').run(id);
    writeFileSync(path.join(cwd,'hello.txt'),'one\n');
    const {head,tree}=await reviewSnapshot(cwd);
    db.prepare(`INSERT INTO tasks (id,project_id,title,source,status,stage,worktree,branch,created_at,updated_at,delivery_state,delivery_head,delivery_tree,commit_subject,owner_check)
      VALUES (?,?,'Private title','local','delivering','review',?,?,'','','publish',?,?,'Greet the player',?)`).run(id,id,cwd,branch,head,tree,owner);
    db.prepare("INSERT INTO approvals (id,task_id,kind,title,body,status,created_at,decided_at,decided_by,tree) VALUES (?,?,'review','Accepted','Fine','approved','','','Reviewer',?)").run(id,id,tree);
    const url='https://github.com/test/fixture/pull/9';
    let created=false, merges=0;
    const run=()=>processDelivery(id,()=>{},{repositoryName:()=>'test/fixture',command:async (_,args)=>{
      if (args[0]==='repo') return '{"squashMergeAllowed":true}';
      if (args[1]==='list') return JSON.stringify(created?[{url,baseRefName:'main',isCrossRepository:false}]:[]);
      if (args[1]==='create') { created=true; return url; }
      if (args[1]==='view') return JSON.stringify({state:merges?'MERGED':'OPEN',headRefName:branch,baseRefName:'main',headRefOid:(await git(origin,['rev-parse',branch])).trim(),mergeStateStatus:'CLEAN',statusCheckRollup:[]});
      assert.equal(args[0],'api');merges++;return '{"merged":true}';
    }});
    for (let step=0;step<6 && !['completed','awaiting_approval'].includes(getTask(id).status);step++) { db.prepare("UPDATE tasks SET retry_at='' WHERE id=?").run(id);await run(); }
    assert.match(await git(origin,['log','-1','--format=%s',branch]),/^Greet the player/);
    if (owner) {
      assert.equal(getTask(id).status,'awaiting_approval',getTask(id).delivery_error);assert.equal(merges,0);
      const waiting=db.prepare("SELECT id,reason FROM approvals WHERE task_id=? AND status='pending'").get(id);
      assert.equal(waiting.reason,'owner_check');
      await decideApproval(waiting.id,'approve','Version 1, works');
      for (let step=0;step<4 && getTask(id).status!=='completed';step++) await run();
      assert.equal(db.prepare('SELECT note FROM approvals WHERE id=?').get(waiting.id).note,'Version 1, works');
    }
    assert.equal(getTask(id).status,'completed',getTask(id).delivery_error);assert.equal(merges,1);
  }
});
