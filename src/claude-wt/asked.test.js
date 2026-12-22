import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAsked, readDialog, readAnswer, readAnswers } from './asked.js';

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

  it('Codex asked must match both the choices id and the published turn', () => {
    const progress = { source: 'codex-choices', turnId: 'new' };
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify({ ...asked, turnId: 'old' }));
    expect(readAsked(dir, 's', 'c1', progress)).toBeNull();
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify({ ...asked, id: 'new', turnId: 'new' }));
    expect(readAsked(dir, 's', 'new', progress)).toEqual({ questions: asked.questions });
    expect(readAsked(dir, 's', 'new', { source: 'codex-choices' })).toBeNull();
  });

  it('agy asked должен совпадать и по choicesId, и по turnId', () => {
    const progress = { source: 'agy', turnId: 't-new' };
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify({ ...asked, id: 't-new', turnId: 't-old' }));
    expect(readAsked(dir, 's', 't-new', progress)).toBeNull();
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify({ ...asked, id: 't-new', turnId: 't-new' }));
    expect(readAsked(dir, 's', 't-new', progress)).toEqual({ questions: asked.questions });
    expect(readAsked(dir, 's', 't-new', { source: 'agy', turnId: '' })).toBeNull();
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

describe('readDialog', () => {
  let dir;
  const QUESTION = 'Какой фрукт выбрать для теста?';
  const dialog = {
    question: QUESTION,
    toolUseId: 'toolu_1',
    questions: [{
      header: 'Фрукт', question: QUESTION, multiSelect: false,
      options: [{ label: 'Яблоко', description: 'Красное' }, { label: 'Груша', description: 'Сладкая' }],
    }],
  };
  const file = () => path.join(dir, 's.dialog.json');
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dialog-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('файл того же вопроса — вопросы и message; без message — ключа нет', () => {
    fs.writeFileSync(file(), JSON.stringify(dialog));
    expect(readDialog(dir, 's', QUESTION)).toEqual({ questions: dialog.questions, toolUseId: 'toolu_1' });
    fs.writeFileSync(file(), JSON.stringify({ ...dialog, toolUseId: undefined, message: 'Текст хода' }));
    expect(readDialog(dir, 's', QUESTION)).toEqual({ questions: dialog.questions, message: 'Текст хода' });
    for (const message of ['', 5, null]) {
      fs.writeFileSync(file(), JSON.stringify({ ...dialog, toolUseId: 7, message }));
      expect(readDialog(dir, 's', QUESTION)).toEqual({ questions: dialog.questions });
    }
  });

  it('чужой вопрос, кривой JSON, questions не списком, нет файла, пустые аргументы — null', () => {
    expect(readDialog(dir, 's', QUESTION)).toBeNull();
    fs.writeFileSync(file(), JSON.stringify(dialog));
    expect(readDialog(dir, 's', 'Другой вопрос?')).toBeNull();
    expect(readDialog(dir, 's', '')).toBeNull();
    expect(readDialog('', 's', QUESTION)).toBeNull();
    fs.writeFileSync(file(), '{не json');
    expect(readDialog(dir, 's', QUESTION)).toBeNull();
    fs.writeFileSync(file(), JSON.stringify({ ...dialog, questions: 'x' }));
    expect(readDialog(dir, 's', QUESTION)).toBeNull();
    fs.writeFileSync(file(), 'null');
    expect(readDialog(dir, 's', QUESTION)).toBeNull();
  });
});

describe('readAnswer', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (v) => fs.writeFileSync(path.join(dir, 's.answer.json'), typeof v === 'string' ? v : JSON.stringify(v));

  it('файл этого хода (at >= turnAt) — текст', () => {
    write({ text: 'Полный ответ', at: 500 });
    expect(readAnswer(dir, 's', 500)).toBe('Полный ответ');
    expect(readAnswer(dir, 's', 400)).toBe('Полный ответ');
  });

  it('файл прошлого хода (at < turnAt) — null', () => {
    write({ text: 'Старый ответ', at: 499 });
    expect(readAnswer(dir, 's', 500)).toBeNull();
  });

  it('Codex answer requires the published turnId even with a newer timestamp', () => {
    const progress = { source: 'codex-choices', turnId: 'new' };
    write({ text: 'Other turn', at: 500.8, turnId: 'old' });
    expect(readAnswer(dir, 's', 500.2, progress)).toBeNull();
    write({ text: 'This turn', at: 500.2, turnId: 'new' });
    expect(readAnswer(dir, 's', 500.2, progress)).toBe('This turn');
    expect(readAnswer(dir, 's', 500.3, progress)).toBeNull();
    expect(readAnswer(dir, 's', 500.2, { source: 'codex-choices' })).toBeNull();
    write({ text: 'Unversioned', at: 500.8 });
    expect(readAnswer(dir, 's', 500.2, progress)).toBeNull();
  });

  it('agy answer требует совпадения turnId с опубликованным ходом', () => {
    const progress = { source: 'agy', turnId: 't-new' };
    write({ text: 'Другой ход', at: 500.8, turnId: 't-old' });
    expect(readAnswer(dir, 's', 500.2, progress)).toBeNull();
    write({ text: 'Этот ход', at: 500.2, turnId: 't-new' });
    expect(readAnswer(dir, 's', 500.2, progress)).toBe('Этот ход');
    expect(readAnswer(dir, 's', 500.2, { source: 'agy', turnId: '' })).toBeNull();
  });

  it('нет файла, кривой JSON, text не строка или пусто, at не число — null', () => {
    expect(readAnswer(dir, 's', 0)).toBeNull();
    for (const bad of ['{', 'null', '[]', { text: '', at: 5 }, { text: 5, at: 5 }, { text: 'x' }, { text: 'x', at: '5' }]) {
      write(bad);
      expect(readAnswer(dir, 's', 0), JSON.stringify(bad)).toBeNull();
    }
  });

  it('без каталога или id — null', () => {
    expect(readAnswer('', 's', 0)).toBeNull();
    expect(readAnswer(dir, '', 0)).toBeNull();
  });
});

describe('чтение мимо кеша SMB', () => {
  // Замер 10.12 на nb: после одних r+ клиент SMB отдавал r+ старый файл 30–40 с.
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asked-')); });
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('каждый файл — сначала обычное чтение по пути, потом r+', () => {
    fs.writeFileSync(path.join(dir, 's.asked.json'), JSON.stringify({ id: 'c1', questions: [] }));
    fs.writeFileSync(path.join(dir, 's.dialog.json'), JSON.stringify({ question: 'Q?', questions: [] }));
    fs.writeFileSync(path.join(dir, 's.answer.json'), JSON.stringify({ text: 'ok', at: 5 }));
    const order = [];
    const plain = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation((f, ...rest) => {
      if (typeof f === 'string') order.push(`read ${path.basename(f)}`);
      return plain(f, ...rest);
    });
    const open = fs.openSync;
    // readFileSync по пути внутри сам может звать openSync — смотрим только на r+.
    vi.spyOn(fs, 'openSync').mockImplementation((f, mode) => {
      if (mode === 'r+') order.push(`r+ ${path.basename(f)}`);
      return open(f, mode);
    });
    expect(readAsked(dir, 's', 'c1')).toEqual({ questions: [] });
    expect(readDialog(dir, 's', 'Q?')).toEqual({ questions: [] });
    expect(readAnswer(dir, 's', 5)).toBe('ok');
    expect(order).toEqual([
      'read s.asked.json', 'r+ s.asked.json',
      'read s.dialog.json', 'r+ s.dialog.json',
      'read s.answer.json', 'r+ s.answer.json',
    ]);
  });
});

describe('readAnswers', () => {
  let dir;
  const file = () => path.join(dir, 's.answers.json');
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answers-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const ask = { id: 'q1', at: 10, kind: 'questions', questions: [{ n: 1, text: 'Да?', options: { a: 'Да', b: 'Нет' } }] };
  const marked = { id: 'm1', at: 20, kind: 'marked', text: 'итог' };

  it('пункты по порядку файла', () => {
    fs.writeFileSync(file(), JSON.stringify({ items: [ask, marked] }));
    expect(readAnswers(dir, 's')).toEqual([ask, marked]);
  });

  it('любой сбой — пусто', () => {
    expect(readAnswers(dir, 's')).toEqual([]);
    expect(readAnswers('', 's')).toEqual([]);
    // id приходит из запроса: за каталог состояний он не выводит.
    fs.writeFileSync(file(), JSON.stringify({ items: [marked] }));
    expect(readAnswers(path.join(dir, 'sub'), '../s')).toEqual([]);
    fs.rmSync(file());
    for (const raw of ['{', '[]', '{"items":{}}', 'null']) {
      fs.writeFileSync(file(), raw);
      expect(readAnswers(dir, 's')).toEqual([]);
    }
  });

  it('кривые пункты отброшены', () => {
    const bad = [
      null, { ...marked, id: '' }, { ...marked, id: 'live' }, { ...marked, at: '20' }, { ...marked, text: '' },
      { ...marked, kind: 'other' }, { ...ask, questions: [] }, { ...ask, questions: [{ n: '1', options: { a: 'x' } }] },
      { ...ask, questions: [{ n: 1, options: {} }] },
    ];
    fs.writeFileSync(file(), JSON.stringify({ items: [...bad, marked] }));
    expect(readAnswers(dir, 's')).toEqual([marked]);
  });
});
