import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function powershellArgs(command, args, loadProfile = false) {
  const spec = Buffer.from(JSON.stringify({ command, args }), 'utf8').toString('base64');
  // A PowerShell script shim receives @($s.args) as one argument. Splat a named array instead.
  const script = `$ProgressPreference='SilentlyContinue'
    $ErrorActionPreference='Stop'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    $s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${spec}')) | ConvertFrom-Json
    $cliArgs=@($s.args)
    & $s.command @cliArgs
    exit $LASTEXITCODE`;
  return ['-NoLogo', ...(loadProfile ? [] : ['-NoProfile']), '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

export async function runCommand(command, args, options = {}) {
  const file = process.platform === 'win32' ? 'powershell.exe' : command;
  const argv = process.platform === 'win32' ? powershellArgs(command, args, options.loadProfile) : args;
  try {
    const { stdout, stderr } = await execFileAsync(file, argv, {
      cwd: options.cwd,
      timeout: options.timeout ?? 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
      env: options.env || process.env,
    });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) { throw explainError(error, command, args, options.cwd); }
}

// PowerShell writes errors to a redirected stderr as CLIXML. Return the text a person would have seen.
export function plainStderr(value) {
  const text = String(value || '');
  if (!text.includes('#< CLIXML')) return text.trim();
  const errors = [...text.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map(match => match[1]);
  const before = text.slice(0, text.indexOf('#< CLIXML'));
  return (before + errors.join('')).replace(/_x([0-9A-Fa-f]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/\r/g, '').trim();
}

// Say what failed and what to do. Node's own message repeats the full command line, which on Windows is an
// encoded PowerShell script that hides the cause.
export function explainError(error, command, args = [], cwd) {
  const name = path.basename(String(command).replaceAll('\\', '/')).replace(/\.(exe|cmd|ps1)$/i, '');
  const said = (plainStderr(error.stderr) || (error.code !== 0 && String(error.stdout || '').trim()) || '')
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1');
  const missing = /is not recognized as (?:the|a) name of|CommandNotFoundException/i.test(said);
  let message;
  if (cwd && !existsSync(cwd)) message = `The folder ${cwd} no longer exists, so ${name} could not run. Move the folder back to that place, then try again.`;
  else if (error.code === 'ENOENT' || missing) message = `The ${name} command was not found. Install it, or add it to PATH, then restart Agent Hub.`;
  else if (error.code === 'EACCES' || error.code === 'EPERM') message = `The system did not allow Agent Hub to start ${name}. Check the file permissions and the antivirus history.`;
  else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') message = `${name} returned more output than Agent Hub can read.`;
  else if (error.killed) message = `${name} timed out. Refresh to verify the latest state.${said ? `\n${said.slice(-600)}` : ''}`;
  else if (said) message = said.slice(-1200);
  else {
    const step = args.filter(item => !item.startsWith('-')).slice(0, 2).join(' ');
    message = `${name}${step ? ` ${step}` : ''} stopped with exit code ${error.code ?? 'unknown'} and gave no reason.${name === 'gh' ? ' Run "gh auth status" in a terminal to check the sign-in.' : ''}`;
  }
  return Object.assign(new Error(message), { code: error.code, killed: error.killed, stderr: plainStderr(error.stderr), stdout: String(error.stdout || '') });
}

export function slug(value) {
  return String(value).normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44).toLowerCase() || 'task';
}

export function readJson(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > limit) {
        reject(Object.assign(new Error('Request body is too large'), { statusCode: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); }
      catch { reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 })); }
    });
    req.on('error', reject);
  });
}

// Collects a file upload. The size is checked while it arrives.
export async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('This file is too large.'), { statusCode: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function sendText(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}
