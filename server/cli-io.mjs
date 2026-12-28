import { spawn } from 'node:child_process';
import { powershellArgs } from './util.mjs';

// Keep CLI transport and result parsing usable without initializing the Hub database.
export function spawnAgent(command, args, cwd, env) {
  if (process.platform === 'win32') {
    return spawn('powershell.exe', powershellArgs(command, args, env.AGENT_HUB_LOAD_PS_PROFILE === '1'), {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }
  return spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
}

export function stopChild(child, leftovers = false) {
  if (!leftovers && (child.exitCode !== null || child.signalCode !== null)) return;
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => child.kill('SIGTERM'));
  } else if (child.ownGroup && child.pid) {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the whole group has ended */ }
  } else child.kill('SIGTERM');
}

export function finalMessage(provider, output) {
  const messages = [];
  let usage = null;
  let error = '';
  let model = '';
  for (const line of output.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line);
      if (event.subtype === 'init' && typeof event.model === 'string') model = event.model;
      if (event.type === 'error' || event.is_error || event.type === 'result' && event.subtype?.startsWith('error')) {
        error = String(event.error?.data?.message || event.error?.message || event.message || event.result || 'CLI reported an error.').slice(0, 500);
      }
      if (provider === 'codex') {
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') messages.push(event.item.text || '');
        if (event.type === 'turn.failed') error = String(event.error?.message || 'Codex could not complete the turn.').slice(0, 500);
        // Codex also reports recoverable problems as errors. A completed turn supersedes them.
        if (event.type === 'turn.completed') {
          error = '';
          usage = event.usage || usage;
        }
      } else if (provider === 'antigravity') {
        if (event.event === 'init' && event.init?.model) model = event.init.model;
        if (event.event === 'result' && event.result?.status && event.result.status !== 'SUCCESS') error = `Antigravity returned ${event.result.status}.`;
        if (event.event === 'result' && event.result?.response) messages.push(event.result.response);
        if (event.event === 'result' && event.result?.usage) usage = event.result.usage;
      } else if (provider === 'opencode') {
        if (event.type === 'text' && event.part?.text) messages.push(event.part.text);
        if (event.part?.type === 'step-finish' && event.part.tokens) {
          usage = { input_tokens: (usage?.input_tokens || 0) + event.part.tokens.input, output_tokens: (usage?.output_tokens || 0) + event.part.tokens.output };
        }
      } else if (provider === 'grok') {
        if (event.type === 'result' && typeof event.result === 'string') messages.push(event.result);
        if (event.type === 'result' && event.result?.response) messages.push(event.result.response);
        if (event.type === 'result' && event.usage) usage = event.usage;
      } else if (event.type === 'result' && event.result) {
        messages.push(typeof event.result === 'string' ? event.result : JSON.stringify(event.result));
        usage = event.usage || usage;
        const cost = event._meta?.['codebuddy.ai/sessionCost']?.total;
        if (cost) usage = { ...cost.usage, credits: cost.credits };
      }
    } catch { /* CLI may emit normal text alongside JSON events */ }
  }
  const text = messages.join('\n').trim();
  if (!text && ['antigravity','opencode', 'workbuddy', 'grok'].includes(provider)) error ||= 'CLI did not return a complete response.';
  return { text: text || (error ? '' : output.trim()), usage, error, model };
}
