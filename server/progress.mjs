// The latest thing a run said or did, in one short line for the overview.
// Raw command arguments and model reasoning are never forwarded.

const LIMIT = 180;
const tidy = text => String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim();
const cut = text => text.length > LIMIT ? `${text.slice(0, LIMIT)}…` : text;
const lastLine = text => cut(String(text || '').split(/\r?\n/).map(tidy).filter(line => /[\p{L}\p{N}]/u.test(line)).at(-1)?.replace(/^[#>*\-\s]+|[*`]+/g, '') || '');
const fileName = value => typeof value === 'string' ? cut(value.split(/[\\/]/).at(-1)) : '';

function edited(event) {
  const part = event?.message?.content?.find?.(item => item?.type === 'tool_use' && /edit|write|patch/i.test(item.name || ''));
  const change = event?.item?.type === 'file_change' && event.item.changes?.[0];
  const tool = event?.part?.type === 'tool' && /edit|write|patch/i.test(event.part.tool || '') && event.part.state?.input;
  return fileName(part?.input?.file_path || part?.input?.path || change?.path || tool?.filePath || tool?.file_path);
}

function said(event) {
  const content = event?.message?.content;
  if (event?.type === 'assistant' && Array.isArray(content)) return content.filter(item => item?.type === 'text').map(item => item.text).join('\n');
  if (event?.item?.type === 'agent_message') return event.item.text;
  if (event?.type === 'text') return event.part?.text;
  if (event?.type === 'message' && event.role === 'assistant' && !event.delta) return event.content;
  if (event?.event === 'result') return event.result?.response;
  if (event?.type === 'result' && typeof event.result === 'string') return event.result;
  return '';
}

// Why a run failed, in one line: the last error a tool printed, or else its last words.
export function lastError(stderr) {
  const lines = String(stderr || '').split(/\r?\n/).map(tidy).filter(line => /[\p{L}\p{N}]/u.test(line) && !/^at /.test(line));
  return cut(lines.findLast(line => /error|fail|denied|not found|invalid|unable|cannot/i.test(line)) || lines.at(-1) || '');
}

export function latestLine(output) {
  const lines = String(output || '').split(/\r?\n/);
  let text = '';
  for (let index = lines.length - 1; index >= 0 && index > lines.length - 400; index--) {
    const line = lines[index].trim();
    if (!line) continue;
    if (line.startsWith('{')) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      const file = edited(event);
      if (file) return file;
      const message = lastLine(said(event));
      if (message) return message;
    } else if (!text) text = lastLine(line);
    // Plain text only counts when no structured event follows from the same tool.
    if (text && !lines.some(item => item.startsWith('{"'))) return text;
  }
  return '';
}

// Tells the page at most once in two seconds. Without new output the line stays, and only the time grows.
export function trackLine(entry, output, emit, ids) {
  const now = Date.now();
  entry.outputAt = new Date(now).toISOString();
  if (now - (entry.lineSent || 0) < 2000) {
    entry.lineTimer ||= setTimeout(() => { entry.lineTimer = null; entry.lineSent = 0; trackLine(entry, entry.output, emit, ids); }, 2000);
    entry.lineTimer.unref?.();
    return;
  }
  entry.lineSent = now;
  entry.line = latestLine(output) || entry.line || '';
  emit?.('run.line', { ...ids, line: entry.line, output_at: entry.outputAt });
}
