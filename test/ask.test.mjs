import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const base = process.platform === 'win32' ? path.join(tmpdir(), 'opencode') : tmpdir();
mkdirSync(base, { recursive: true });
const root = mkdtempSync(path.join(base, 'ask-test-'));
process.env.AGENT_HUB_DATA_DIR = root;
const { db } = await import('../server/db.mjs');
const { askSettings, saveAskSettings, askHub } = await import('../server/ask.mjs');
const originalPath = process.env.PATH;
after(() => {
  db.close();
  process.env.PATH = originalPath;
  rmSync(root, { force: true, recursive: true });
});

test('Ask scopes questions and follow-ups, switches model, and labels local fallback', async () => {
  const script = path.join(root, 'console.cjs');
  writeFileSync(script, `
    const question = require('node:fs').readFileSync(0, 'utf8');
    const args = process.argv.slice(2);
    const model = args[args.indexOf('--model')+1];
    if (question.includes('OTHER_PROJECT') || question.includes('PRIVATE_BODY')) process.exit(2);
    if (!question.includes('SAMPLE_TASK') || !question.includes('Follow up') || !question.includes('Who reviewed issue #3?')) process.exit(3);
    if (!question.includes('"role":"Reviewer"') || question.includes('Grok Build · Worker')) process.exit(4);
    if (model === 'deepseek-v4.1-flash' && args.includes('--tools=') && args.includes('--strict-mcp-config')) {
      console.log(JSON.stringify({type:'result',result:'A project answer',_meta:{'codebuddy.ai/sessionCost':{total:{credits:0}}}}));
    } else if (model === 'test/model#fast' && args.includes('hub-ask')) {
      console.log(JSON.stringify({type:'text',part:{text:'A custom answer'}}));
    } else console.log(JSON.stringify({type:'error',error:{message:'Free usage limit reached'}}));
  `);
  for (const name of ['codebuddy', 'opencode']) {
    const cmd = path.join(root, name + (process.platform === 'win32' ? '.cmd' : ''));
    writeFileSync(cmd, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(cmd, 0o755);
  }
  process.env.PATH = root + path.delimiter + originalPath;
  for (const id of ['SAMPLE_TASK','OTHER_PROJECT']) {
    db.prepare("INSERT INTO projects (id,name,path,created_at,updated_at) VALUES (?,?,?,'','')").run(id,id,id);
    db.prepare("INSERT INTO tasks (id,project_id,title,description,status,created_at,updated_at) VALUES (?,?,?,'PRIVATE_BODY','completed','','')").run(id,id,id);
  }
  const req = { project_id:'SAMPLE_TASK', text:'Who reviewed issue #3?', history:[{question:'Follow up',answer:'Previous answer'}] };
  db.exec(`INSERT INTO runs (id,task_id,agent_name,provider,status,started_at,finished_at) VALUES ('legacy','SAMPLE_TASK','Grok Build · Worker','grok','completed','2026-01-01','2026-01-03');
    INSERT INTO events (id,task_id,type,actor,detail,created_at) VALUES ('audit','SAMPLE_TASK','review_started','Grok Build · Worker','','2026-01-02');`);
  assert.equal(askSettings().model,'codebuddy/deepseek-v4.1-flash');
  assert.match((await askHub({...req, quick:'progress'})).answer, /1\/1 completed/);
  assert.match((await askHub({...req, project_id:'', quick:'progress'})).answer, /2\/2 completed/);
  const live = await askHub(req);
  assert.equal(live.answer,'A project answer');
  assert.equal(live.credits,0);
  assert.throws(() => saveAskSettings({ model:'bad model' }), /provider\/model/);
  saveAskSettings({ model:'test/model#fast' });
  assert.equal((await askHub(req)).answer,'A custom answer');
  saveAskSettings({ model:'test/exhausted' });
  const limited = await askHub(req);
  assert.equal(limited.source,'local');
  assert.equal(limited.fallback,'limit');
  assert.equal(limited.attemptedModel,'test/exhausted');
  saveAskSettings({ model:'local' });
  assert.equal((await askHub(req)).model,null);
  await assert.rejects(askHub({ ...req, project_id:'missing' }), /not found/);
  assert.equal(db.prepare("SELECT count(*) n FROM runs WHERE id!='legacy'").get().n,0);
});
