import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastError, latestLine } from '../server/progress.mjs';
import { explainError, plainStderr } from '../server/util.mjs';

const line = value => JSON.stringify(value);
const says = text => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const uses = (name, input) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

test('the latest line is what the member said or edited, never a command or its reasoning', () => {
  assert.equal(latestLine([says('Start'), says('# Plan\n**Read** the menu code')].join('\n')), 'Read the menu code');
  assert.equal(latestLine([says('Start'), uses('Edit', { file_path: 'C:\\work\\src\\menu.js' })].join('\n')), 'menu.js');
  const hidden = [says('Running the tests'), uses('Bash', { command: 'curl -H token=abc' }), line({ type: 'item.completed', item: { type: 'reasoning', text: 'secret thought' } })].join('\n');
  assert.equal(latestLine(hidden), 'Running the tests');
  assert.equal(latestLine('ok 1\n\u001b[32mok 2 done\u001b[0m\n----\n'), 'ok 2 done');
  assert.equal(latestLine(''), '');
  assert.ok(latestLine(says('x'.repeat(5000))).length < 200);
});

test('a failed run gives its last error instead of only an exit code', () => {
  assert.equal(lastError('npm notice\nError: connect ETIMEDOUT host:443\n    at connect (net.js:1)\n'), 'Error: connect ETIMEDOUT host:443');
  assert.equal(lastError('Usage limit reached\n'), 'Usage limit reached');
  assert.equal(lastError(''), '');
});

test('an error names the tool and the next step and never prints an encoded command', () => {
  const missing = explainError(Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }), 'gh', ['pr', 'list']);
  assert.match(missing.message, /gh/);
  assert.doesNotMatch(missing.message, /ENOENT|Check the CLI installation and worktree/);
  const encoded = explainError(Object.assign(new Error('Command failed: powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand SQBFAFgA'), { code: 1, stderr: '' }), 'gh', ['pr', 'list']);
  assert.doesNotMatch(encoded.message, /Encoded|powershell/i);
  assert.match(plainStderr('#< CLIXML\r\n<Objs><S S="Error">gh: not logged in_x000D__x000A_</S></Objs>'), /gh: not logged in/);
});
