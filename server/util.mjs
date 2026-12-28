import { execFile } from 'node:child_process';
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
  const { stdout, stderr } = await execFileAsync(file, argv, {
    cwd: options.cwd,
    timeout: options.timeout ?? 30_000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    encoding: 'utf8',
    env: options.env || process.env,
  });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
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
