import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { loadDockSkills, learnedFor } from './dock-skills.js';

const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-skills-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const write = (dir, data) => fs.writeFileSync(path.join(dir, 'dock-skills.json'), typeof data === 'string' ? data : JSON.stringify(data));
const FILE = {
  version: 1, generated: 1,
  projects: { '/home': { start: [{ text: '/new-task', label: 'new-task', score: 3 }], done: [{ text: '/worklog', label: 'log', score: 2 }] } },
};

describe('loadDockSkills', () => {
  it('читает и разбирает файл каталога состояний', () => {
    const dir = tmp();
    write(dir, FILE);
    const skills = loadDockSkills(dir, 1000);
    expect(learnedFor(skills, '/home', 'start')).toEqual([{ label: 'new-task', text: '/new-task' }]);
    expect(learnedFor(skills, '/home', 'done')).toEqual([{ label: 'log', text: '/worklog' }]);
    expect(learnedFor(skills, '/other', 'done')).toEqual([]);
    expect(learnedFor(skills, '', 'done')).toEqual([]);
  });

  it('держит прочитанное 30 с, потом перечитывает', () => {
    const dir = tmp();
    write(dir, FILE);
    expect(Object.keys(loadDockSkills(dir, 10_000))).toEqual(['/home']);
    write(dir, { ...FILE, projects: { '/new': { start: [], done: [] } } });
    expect(Object.keys(loadDockSkills(dir, 39_999))).toEqual(['/home']);
    expect(Object.keys(loadDockSkills(dir, 40_000))).toEqual(['/new']);
  });

  it('нет файла, кривой JSON, нет каталога — пусто', () => {
    expect(loadDockSkills(tmp(), 1)).toEqual({});
    const bad = tmp();
    write(bad, '{не json');
    expect(loadDockSkills(bad, 1)).toEqual({});
    expect(loadDockSkills('', 1)).toEqual({});
  });
});
