import { spawnSync } from 'node:child_process';

const PROCESS_QUERY = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
@(Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object {
  [pscustomobject]@{ pid=$_.ProcessId; ppid=$_.ParentProcessId; started=$_.CreationDate.ToUniversalTime().ToString('o') }
}) | ConvertTo-Json -Compress`;

function listProcesses() {
  const windows = process.platform === 'win32';
  const result = windows
    ? spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PROCESS_QUERY, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })
    : spawnSync('ps', ['-axo', 'pid=,ppid=,stat=,lstart='], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, LC_ALL: 'C' } });
  if (result.error || result.status !== 0) throw result.error || new Error('Process list unavailable.');
  if (windows) return JSON.parse(result.stdout).map(row => ({ ...row, started: Date.parse(row.started) }));
  return result.stdout.split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+([^Z\s]\S*)\s+(.+)$/)).filter(Boolean)
    .map(([, pid, ppid, , started]) => ({ pid: Number(pid), ppid: Number(ppid), started: Date.parse(started) }));
}

// PIDs are reused, so a process belongs to a run only if its start time also fits.
export function orphanTree(processes, pid, startedAt) {
  const start = Date.parse(startedAt);
  const root = processes.find(item => item.pid === pid);
  const ours = root && root.started >= start - 3000 && root.started <= start + 30_000;
  const reusedAt = root && !ours ? root.started : Infinity;
  const found = ours ? [pid] : [];
  const parents = [pid];
  const seen = new Set(parents);
  while (parents.length) {
    const parent = parents.shift();
    for (const item of processes) {
      if (item.ppid !== parent || seen.has(item.pid) || item.started < start - 3000) continue;
      if (parent === pid && item.started >= reusedAt) continue;
      seen.add(item.pid);
      parents.push(item.pid);
      found.push(item.pid);
    }
  }
  return found;
}

// Returns false when a leftover agent process may still be writing to the worktree.
export function stopOrphans(pid, startedAt) {
  if (!pid) return true;
  try {
    const targets = orphanTree(listProcesses(), pid, startedAt);
    if (!targets.length) return true;
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', [...targets.flatMap(id => ['/PID', String(id)]), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 15_000 });
    } else {
      for (const id of targets) {
        try { process.kill(id, 'SIGKILL'); } catch { /* already gone */ }
      }
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!orphanTree(listProcesses(), pid, startedAt).length) return true;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
    return false;
  } catch { return false; }
}
