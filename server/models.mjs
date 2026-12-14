import { createInterface } from 'node:readline';
import { spawnAgent, stopChild } from './adapters.mjs';
import { dataDir } from './db.mjs';

export function codeBuddyModels(help) {
  const options = help.replace(/\x1b\[[0-9;]*m/g, '').match(/--model\s+<model>[^]*?Currently supported:\s*\(([^)]+)\)/i);
  return [...new Set((options?.[1] || '').split(',').map(id => id.trim()).filter(id => /^[\w.-]+$/.test(id)))];
}

// Query the signed-in CLI's model catalog without starting a conversation.
export function codexModels(command) {
  const child = spawnAgent(command, ['app-server','--stdio'], dataDir, process.env);
  return new Promise((resolve, reject) => {
    const models = new Set();
    const timer = setTimeout(() => { stopChild(child); reject(new Error('Model discovery timed out.')); }, 12_000);
    const send = value => child.stdin.write(JSON.stringify(value) + '\n');
    child.stderr.resume();
    child.stdin.on('error', reject);
    child.once('error', reject);
    child.once('close', () => { clearTimeout(timer); resolve([...models]); });
    let requestId = 1;
    const list = cursor => send({ id: ++requestId, method:'model/list', params:{ includeHidden:false, limit:100, cursor } });
    createInterface({ input:child.stdout }).on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.id !== requestId || child.stdin.writableEnded) return;
      if (msg.error) return child.stdin.end();
      if (requestId === 1) {
        send({ method:'initialized' });
        return list(null);
      }
      if (Array.isArray(msg.result?.data)) {
        for (const row of msg.result.data) {
          const id = row?.model || row?.id;
          if (typeof id === 'string' && id && !row.hidden) models.add(id);
        }
      }
      if (msg.result?.nextCursor && requestId < 6) return list(msg.result.nextCursor);
      child.stdin.end();
      resolve([...models]);
    });
    send({id:1,method:'initialize',params:{clientInfo:{name:'agent_hub',version:'0.1.0'}}});
  });
}
