// Test-only screen builder from anonymized nb get-text --escapes captures.
import fs from 'node:fs';

const full = fs.readFileSync(new URL('./codex-empty-full.txt', import.meta.url), 'utf8').split('\n');
const collapsed = fs.readFileSync(new URL('./codex-long.txt', import.meta.url), 'utf8');
const status = fs.readFileSync(new URL('./codex-draft-status.txt', import.meta.url), 'utf8').split('\n');

const codexScreen = (text = '', output = '') => [
  output, full[0], text === '' ? full[1] : `\u001b(B\u001b[0;1m›\u001b(B\u001b[0m ${text.replaceAll('\n', '\n  ')}`,
  ...full.slice(2),
].join('\n');
const collapsedCodexScreen = (output = '') => `${output}\n${collapsed}\n${full.slice(3).join('\n')}`;
const codexStatusScreen = (text = '', output = '') => [
  output, status[0], `\u001b(B\u001b[0;1m›\u001b(B\u001b[0m ${text.replaceAll('\n', '\n  ')}`, ...status.slice(2),
].join('\n');

export { codexScreen, codexStatusScreen, collapsedCodexScreen };
