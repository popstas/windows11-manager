// Test-only agy screen builder from anonymized nb get-text --escapes captures.
import fs from 'node:fs';

const empty = fs.readFileSync(new URL('./agy-empty.txt', import.meta.url), 'utf8').split('\n');
const scrolled = fs.readFileSync(new URL('./agy-scrolled.txt', import.meta.url), 'utf8');

const agyScreen = (text = '', output = '') => {
  const body = text === ''
    ? [empty[1]]
    : String(text).split('\n').map((line, i) => (i === 0 ? `\u001b[38;5;32m> \u001b[39m${line}` : (line ? `  ${line}` : '')));
  return [output, empty[0], ...body, ...empty.slice(2)].join('\n');
};

const scrolledAgyScreen = (output = '') => `${output}\n${scrolled}`;

export { agyScreen, scrolledAgyScreen };
