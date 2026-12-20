import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { CLAUDE_CONFIG_FIELDS, SESSIONS_SORT_MODES, coerceFieldValue } from './claude-config-fields.js';
import { CHILD_PLACEMENTS, normalizeChildPlacement } from '../claude-wt/head-zones-helpers.js';
import { CLAUDE_WT_DEFAULTS } from '../claude-wt/daemon-helpers.js';
import { normalizeSort } from '../claude-wt/ha/session-groups.js';

describe('CLAUDE_CONFIG_FIELDS', () => {
  it('несёт только скаляры — структуры формой не выражаются', () => {
    for (const field of CLAUDE_CONFIG_FIELDS) {
      expect(['boolean', 'number', 'string']).toContain(field.type);
      expect(typeof field.default).toBe(field.type);
    }
  });

  it('имена уникальны и совпадают с парой секция.ключ', () => {
    const names = CLAUDE_CONFIG_FIELDS.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    for (const field of CLAUDE_CONFIG_FIELDS) {
      expect(field.name).toBe(`${field.section}.${field.key}`);
    }
  });

  // Подпись поля в форме — это `default` отсюда, а работает умолчание в
  // CLAUDE_WT_DEFAULTS. Разъедутся — форма начнёт врать плейсхолдером, и
  // заметить это глазами нельзя.
  it('умолчания claudeWt совпадают с CLAUDE_WT_DEFAULTS', () => {
    for (const field of CLAUDE_CONFIG_FIELDS.filter((f) => f.section === 'claudeWt')) {
      expect(CLAUDE_WT_DEFAULTS).toHaveProperty(field.key);
      expect(field.default).toBe(CLAUDE_WT_DEFAULTS[field.key]);
    }
  });

  it('умолчания claudeWt.windowIcons совпадают с CLAUDE_WT_DEFAULTS.windowIcons', () => {
    const fields = CLAUDE_CONFIG_FIELDS.filter((f) => f.section === 'claudeWt.windowIcons');
    expect(fields.map((f) => f.key).sort()).toEqual(['enabled', 'head', 'headMode']);
    for (const f of fields) expect(f.default).toBe(CLAUDE_WT_DEFAULTS.windowIcons[f.key]);
  });

  it('на форме нет полей telegramInbox: inbox\'ы правятся в YAML', () => {
    expect(CLAUDE_CONFIG_FIELDS.filter((f) => /telegramInbox|inboxes/.test(f.name) || /telegramInbox|inboxes/.test(f.section))).toEqual([]);
  });

  // Переключатель «как ставить ребёнка head» на вкладке Claude.
  it('claudeWt.childPlacement — выбор stack | free | deck, тот же список, что знает нормализация', () => {
    const field = CLAUDE_CONFIG_FIELDS.find((f) => f.name === 'claudeWt.childPlacement');
    expect(field).toMatchObject({ type: 'string', default: 'stack', choices: CHILD_PLACEMENTS });
    expect(CHILD_PLACEMENTS).toEqual(['stack', 'free', 'deck']);
    for (const mode of CHILD_PLACEMENTS) expect(normalizeChildPlacement(mode)).toBe(mode);
  });

  it('список сортировок слотов — тот же, что знает normalizeSort', () => {
    for (const mode of SESSIONS_SORT_MODES) expect(normalizeSort(mode)).toBe(mode);
    expect(normalizeSort('не-режим')).toBe('recent');
  });
});

describe('coerceFieldValue', () => {
  it('пропускает булево как есть', () => {
    expect(coerceFieldValue('claudeWt.debug', true)).toBe(true);
    expect(coerceFieldValue('claudeWt.debug', false)).toBe(false);
  });

  it('отвергает не-булево в булевом поле', () => {
    expect(() => coerceFieldValue('claudeWt.debug', 'true')).toThrow(/true или false/);
  });

  it('приводит число из строки формы', () => {
    expect(coerceFieldValue('claudeWt.interval', '2000')).toBe(2000);
    expect(coerceFieldValue('claudeWt.interval', 2000)).toBe(2000);
  });

  it('отвергает мусор вместо числа', () => {
    expect(() => coerceFieldValue('claudeWt.interval', '12abc')).toThrow(/целое число/);
    expect(() => coerceFieldValue('claudeWt.stableTicks', '2.5')).toThrow(/целое число/);
  });

  it('ноль — законное значение, а не пустота', () => {
    expect(coerceFieldValue('claudeWt.focusSettleMs', '0')).toBe(0);
  });

  // Пустое поле — просьба вернуть умолчание: undefined означает для патчера
  // «убрать ключ». Записанный вместо этого `terminal: ''` затёр бы `wt`.
  it('пустое поле означает удаление ключа', () => {
    expect(coerceFieldValue('claudeWt.terminal', '')).toBeUndefined();
    expect(coerceFieldValue('claudeWt.interval', '')).toBeUndefined();
    expect(coerceFieldValue('claudeWt.profile', '   ')).toBeUndefined();
    expect(coerceFieldValue('claudeWt.profile', null)).toBeUndefined();
  });

  it('обрезает пробелы по краям строки', () => {
    expect(coerceFieldValue('claudeWt.terminal', ' wezterm ')).toBe('wezterm');
  });

  it('отвергает перевод строки в однострочном поле', () => {
    expect(() => coerceFieldValue('claudeWt.statePath', 'a\nb')).toThrow(/перевод строки/);
  });

  it('проверяет список допустимых значений', () => {
    expect(coerceFieldValue('homeassistant.sessionsSort', 'cost')).toBe('cost');
    expect(() => coerceFieldValue('homeassistant.sessionsSort', 'дороже')).toThrow(/ожидается одно из/);
  });

  it('childPlacement: stack и free проходят, прочее — отказ с именем поля', () => {
    expect(coerceFieldValue('claudeWt.childPlacement', 'free')).toBe('free');
    expect(coerceFieldValue('claudeWt.childPlacement', ' stack ')).toBe('stack');
    expect(coerceFieldValue('claudeWt.childPlacement', '')).toBeUndefined();
    for (const bad of ['FREE', 'yolo', 'стопка']) {
      expect(() => coerceFieldValue('claudeWt.childPlacement', bad)).toThrow(/claudeWt\.childPlacement: ожидается одно из stack \| free \| deck/);
    }
  });

  it('отвергает неизвестное поле по имени', () => {
    expect(() => coerceFieldValue('claudeWt.чужое', 1)).toThrow(/неизвестное поле/);
  });
});

// Форма знает поля тем же списком, повторённым разметкой (data-cfg*). Список
// и разметка сверяются здесь: поле, которое есть только с одной стороны,
// либо не показывается, либо отвергается на записи как неизвестное.
describe('разметка вкладки Claude', () => {
  const html = fs.readFileSync(new URL('../../tauri-app/src/index.html', import.meta.url), 'utf8');
  const nodes = [...html.matchAll(/<(input|select)\b([^>]*\bdata-cfg="[^"]+"[^>]*)>/g)].map(([, tag, attrs]) => {
    const attr = (n) => attrs.match(new RegExp(`\\b${n}="([^"]*)"`))?.[1];
    return { tag, name: attr('data-cfg'), type: attr('data-cfg-type'), def: attr('data-cfg-default'), id: attr('id') };
  });

  it('те же поля, что в CLAUDE_CONFIG_FIELDS, с теми же типами и умолчаниями', () => {
    expect(nodes.map((n) => n.name).sort()).toEqual(CLAUDE_CONFIG_FIELDS.map((f) => f.name).sort());
    for (const field of CLAUDE_CONFIG_FIELDS) {
      const node = nodes.find((n) => n.name === field.name);
      expect(node.type).toBe(field.type);
      expect(node.def).toBe(String(field.default));
    }
  });

  it('у поля с выбором — select ровно с этими значениями и пустым «по умолчанию»', () => {
    for (const field of CLAUDE_CONFIG_FIELDS.filter((f) => f.choices)) {
      const node = nodes.find((n) => n.name === field.name);
      expect(node.tag).toBe('select');
      const body = html.slice(html.indexOf(`id="${node.id}"`), html.indexOf('</select>', html.indexOf(`id="${node.id}"`)));
      const values = [...body.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
      expect(values).toEqual(['', ...field.choices]);
    }
  });

  // Тексты — дословно из спеки 2026-11-12, часть 3.
  it('у каждого режима childPlacement — блок подсказки с текстом из спеки', () => {
    const TEXTS = {
      stack: 'ребёнок во второй зоне монитора head; зона делится по вертикали, до трёх мест, четвёртый ложится поверх первого.',
      free: 'ребёнок в свободную основную зону любого монитора; свободных нет — делит зону со своими, затем поверх.',
      deck: 'все дети во второй зоне целиком, друг на друге; видно верхнего, остальные через пикер.',
    };
    for (const mode of CHILD_PLACEMENTS) {
      const start = html.indexOf(`data-placement-help="${mode}"`);
      expect(start, mode).toBeGreaterThan(-1);
      const block = html.slice(start, html.indexOf('</div>', start));
      expect(block).toContain(TEXTS[mode]);
      expect(block).toContain('<pre class="schema">');
    }
    expect(html.split('Ctrl+Win+F10 раскладывает группу по этому же режиму').length - 1).toBe(1);
  });
});

describe('claudeWt.cacheRedMin', () => {
  it('число минут 0…59, умолчание 15', () => {
    expect(CLAUDE_CONFIG_FIELDS.find((f) => f.name === 'claudeWt.cacheRedMin'))
      .toMatchObject({ type: 'number', default: 15, min: 0, max: 59 });
    for (const [raw, value] of [['25', 25], ['0', 0], [59, 59], ['', undefined], [null, undefined]]) {
      expect(coerceFieldValue('claudeWt.cacheRedMin', raw)).toBe(value);
    }
  });

  it('вне пределов — отказ с именем поля', () => {
    for (const raw of ['-1', '60', '2.5']) {
      expect(() => coerceFieldValue('claudeWt.cacheRedMin', raw), raw).toThrow(/claudeWt\.cacheRedMin/);
    }
    expect(() => coerceFieldValue('claudeWt.cacheRedMin', '60')).toThrow(/от 0 до 59/);
  });
});

describe('claudeWt.dashboard.compactStaleMinutes', () => {
  const NAME = 'claudeWt.dashboard.compactStaleMinutes';

  it('минуты от 1, умолчание то же, что у демона', () => {
    const field = CLAUDE_CONFIG_FIELDS.find((f) => f.name === NAME);
    expect(field).toMatchObject({ type: 'number', default: 10, min: 1, createSection: true });
    expect(field.default).toBe(CLAUDE_WT_DEFAULTS.dashboard.compactStaleMinutes);
    for (const [raw, value] of [['25', 25], ['1', 1], [180, 180], ['', undefined], [null, undefined]]) {
      expect(coerceFieldValue(NAME, raw)).toBe(value);
    }
  });

  it('меньше минуты и дробное — отказ с именем поля', () => {
    for (const raw of ['0', '-1', '2.5']) {
      expect(() => coerceFieldValue(NAME, raw), raw).toThrow(/claudeWt\.dashboard\.compactStaleMinutes/);
    }
    expect(() => coerceFieldValue(NAME, '0')).toThrow(/ожидается не меньше 1, пришло 0/);
  });
});
