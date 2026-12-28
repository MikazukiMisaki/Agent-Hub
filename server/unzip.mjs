// Reads ZIP files that members hand in. Everything in them is untrusted, so names and sizes are checked before any file is written.
import { crc32, inflateRawSync } from 'node:zlib';

export const maxUpload = 50 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const MAX_BYTES = 200 * 1024 * 1024;

export function safePath(name) {
  const clean = String(name).replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = clean.split('/');
  const bad = part => !part || part === '.' || part === '..' || /[<>:"|?*\0-\x1f\x7f]/.test(part) || /[. ]$/.test(part)
    || /^\.?git(~\d+)?$/i.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(part);
  if (parts.some(bad)) throw new Error(`This file name cannot be used in a worktree: ${clean.slice(0, 200)}`);
  return clean;
}

export function readZip(buffer) {
  let end = buffer.length - 22;
  const stop = Math.max(0, end - 65_535);
  while (end >= stop && (buffer.readUInt32LE(end) !== 0x06054b50 || end + 22 + buffer.readUInt16LE(end + 20) !== buffer.length)) end -= 1;
  if (end < stop || end < 0) throw new Error('This is not a complete ZIP file.');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('ZIP64 files are not supported. Send fewer or smaller files.');
  if (count > MAX_ENTRIES) throw new Error(`The ZIP holds more than ${MAX_ENTRIES} files. Leave out dependencies and build output.`);
  const files = [], seen = new Set();
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('The ZIP directory is damaged.');
    const flags = buffer.readUInt16LE(at + 8), method = buffer.readUInt16LE(at + 10), sum = buffer.readUInt32LE(at + 16);
    const packed = buffer.readUInt32LE(at + 20), size = buffer.readUInt32LE(at + 24), length = buffer.readUInt16LE(at + 28);
    const unix = buffer[at + 5] === 3 ? buffer.readUInt32LE(at + 38) >>> 16 : 0, start = buffer.readUInt32LE(at + 42);
    let name;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(at + 46, at + 46 + length)); }
    catch { throw new Error('A file name in the ZIP is not UTF-8. Create the ZIP with another tool.'); }
    at += 46 + length + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    if (/[\\/]$/.test(name) || /(^|[\\/])(__MACOSX[\\/]|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i.test(name)) continue;
    name = safePath(name);
    if (flags & 1) throw new Error('Encrypted ZIP files are not supported.');
    if (unix && ![0, 0o100000].includes(unix & 0o170000)) throw new Error(`Links and special files are not accepted: ${name}`);
    if (![0, 8].includes(method)) throw new Error(`Unsupported compression for ${name}.`);
    if (seen.has(name.toLowerCase())) throw new Error(`The ZIP holds two files with the same name: ${name}`);
    seen.add(name.toLowerCase());
    total += size;
    if (total > MAX_BYTES) throw new Error('The ZIP unpacks to more than 200 MB.');
    if (start + 30 > buffer.length || buffer.readUInt32LE(start) !== 0x04034b50) throw new Error('The ZIP is damaged.');
    const from = start + 30 + buffer.readUInt16LE(start + 26) + buffer.readUInt16LE(start + 28);
    const body = buffer.subarray(from, from + packed);
    let data;
    // One byte of slack keeps the limit above zero for empty files.
    try { data = method === 8 ? inflateRawSync(body, { maxOutputLength: size + 1 }) : Buffer.from(body); }
    catch { throw new Error(`The ZIP is damaged: ${name}`); }
    if (data.length !== size || crc32(data) !== sum) throw new Error(`The ZIP is damaged: ${name}`);
    files.push({ name, data });
  }
  return files;
}
