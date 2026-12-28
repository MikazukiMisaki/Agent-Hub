import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';

const exec = promisify(execFile);

// Preserve the leading spaces, NUL delimiters and final newline in Git's machine formats.
export function git(cwd, args, options) {
  // check-ignore refuses to run with literal pathspecs.
  return runNative('git', cwd, args[0] === 'check-ignore' ? args : ['--literal-pathspecs', ...args], options);
}

export function gh(cwd, args, input) {
  return runNative('gh', cwd, args, { input, timeout: 60_000 });
}

async function runNative(command, cwd, args, { input, diff = false, timeout = 30_000, index } = {}) {
  const job = exec(command, args, {
    cwd, timeout, encoding: 'utf8', windowsHide: true, maxBuffer: 12 * 1024 * 1024,
    env: { ...process.env, ...(index ? { GIT_INDEX_FILE: index } : {}), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GH_PROMPT_DISABLED: '1' },
  });
  job.child.stdin.on('error', () => {});
  job.child.stdin.end(input);
  try { return (await job).stdout; }
  catch (error) {
    if (diff && error.code === 1) return error.stdout;
    const message = error.killed ? `${command} timed out. Refresh to verify the latest state.`
      : error.stderr?.trim() || error.stdout?.trim() || `${command} failed. Check the CLI installation and worktree.`;
    throw new Error(message.replace(/(https?:\/\/)[^\s/]+@/gi, '$1').slice(-1200));
  }
}

// Fingerprint the complete proposed commit without modifying the operator's index.
export async function reviewSnapshot(cwd) {
  const directory = (await git(cwd,['rev-parse','--absolute-git-dir'])).trim();
  const index = path.join(directory, `review-${randomUUID()}`);
  const head = (await git(cwd,['rev-parse','HEAD'])).trim();
  try {
    await git(cwd,['read-tree',head],{index});
    await git(cwd,['add','-A','--','.'],{index});
    return { head, tree:(await git(cwd,['write-tree'],{index})).trim() };
  } finally { await unlink(index).catch(() => {}); }
}

export const treeOf = async (cwd, commit) => (await git(cwd, ['rev-parse', '--verify', `${commit}^{tree}`])).trim();

export async function changedFiles(cwd) {
  const raw = await git(cwd, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '-z']);
  return raw.split('\0').filter(Boolean).map(line => {
    const code = line.slice(0,2);
    return { path: line.slice(3), code, staged: ![' ', '?'].includes(code[0]), unstaged: code[1] !== ' ',
      conflict: ['DD','AU','UD','UA','DU','AA','UU'].includes(code) };
  });
}

export async function untrackedEvidence(cwd, file) {
  const fullPath = path.join(cwd, file);
  const stat = await lstat(fullPath);
  if (!stat.isFile() || stat.size > 512_000) return `${file} • preview unavailable`;
  const handle = await open(fullPath, 'r');
  let last;
  try {
    const byte = Buffer.alloc(1);
    if (stat.size) await handle.read(byte, 0, 1, stat.size - 1);
    last = byte[0];
  } finally { await handle.close(); }
  const diff = await git(cwd, ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', '/dev/null', file], { diff: true });
  return `${file} • ${stat.size} bytes • final newline: ${last === 10 ? 'yes' : 'no'}\n${diff}`;
}
