import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAsked } from './asked.js';

describe('readAsked', () => {
  let dir;
  const asked = {
    id: 'c1',
    questions: [{ n: 1, text: 'Поставить обход?', options: { a: 'Да (рекомендую)', b: 'Нет' }, recommended: 'a' }],
  };
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asked-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('файл с тем же id — вопросы', () => {
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify(asked));
    expect(readAsked(dir, 's', 'c1')).toEqual({ questions: asked.questions });
  });

  it('message — строкой в ответе; не строка или пусто — ключа нет', () => {
    const file = path.join(dir, 's.asked.json');
    fs.writeFileSync(file, JSON.stringify({ ...asked, message: 'Текст хода' }));
    expect(readAsked(dir, 's', 'c1')).toEqual({ questions: asked.questions, message: 'Текст хода' });
    for (const message of ['', 5, null, { x: 1 }]) {
      fs.writeFileSync(file, JSON.stringify({ ...asked, message }));
      expect(readAsked(dir, 's', 'c1')).toEqual({ questions: asked.questions });
    }
  });

  it('id другого ответа — null', () => {
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify(asked));
    expect(readAsked(dir, 's', 'c2')).toBeNull();
  });

  it('нет файла — null', () => {
    expect(readAsked(dir, 's', 'c1')).toBeNull();
  });

  it('мусор или вопросы не списком — null', () => {
    fs.writeFileSync(path.join(dir, 's.asked.json'), '{не json');
    expect(readAsked(dir, 's', 'c1')).toBeNull();
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify({ id: 'c1', questions: 'x' }));
    expect(readAsked(dir, 's', 'c1')).toBeNull();
  });

  it('читает заново на каждый вызов, без кеша', () => {
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify(asked));
    expect(readAsked(dir, 's', 'c1')).not.toBeNull();
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify({ ...asked, id: 'c9' }));
    expect(readAsked(dir, 's', 'c1')).toBeNull();
  });
});
