import { describe, it, expect } from 'vitest';
import { normTitle, pickPane, plainScreen, inputBox, hasMark } from './wezterm-screen.js';

// Тесты скопированных функций перенесены из ccfzf/tests/cli/session-type.test.mjs,
// заголовки и тексты придуманы.
const E = '\u001b';
const RULE = '─'.repeat(60);
const screen = (box) => (box === null
  ? ['● Bash(make clean)', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ''].join('\r\n')
  : ['● Done.', '', `${RULE} .child-one ─`, `❯\u00a0${box}`, RULE, '  ⏵⏵ auto mode on', ''].join('\r\n'));
const LIST = JSON.stringify([{ window_id: 0, tab_id: 0, pane_id: 0, title: '✳ child-one' }]);

describe('normTitle', () => {
  it('глиф и └ снимаются, точка в имени остаётся', () => {
    expect(normTitle('✳ .waiting')).toBe('.waiting');
    expect(normTitle('◐ .session-type')).toBe('.session-type');
    expect(normTitle('└child-one')).toBe('child-one');
    expect(normTitle(undefined)).toBe('');
  });

  it('приставка zellij снимается до глифа, чужой « | » остаётся', () => {
    expect(normTitle('work | ✳ demo-head')).toBe('demo-head');
    expect(normTitle('Some App | thing')).toBe('Some App | thing');
  });
});

describe('pickPane', () => {
  it('одна панель с нужным заголовком, номер 0 — тоже номер', () => {
    expect(pickPane(LIST, ['└child-one'])).toEqual({ pane: 0, title: '✳ child-one' });
    expect(pickPane(JSON.stringify([{ pane_id: 3, title: 'work | ✳ demo-head' }]), ['demo-head']))
      .toEqual({ pane: 3, title: 'work | ✳ demo-head' });
  });

  it('нет панелей, две панели, чужой или пустой заголовок, кривой JSON, нет pane_id — отказ', () => {
    expect(pickPane('[]', ['x']).error).toMatch(/no panes/);
    expect(pickPane(JSON.stringify([{ pane_id: 0, title: 'a' }, { pane_id: 1, title: 'b' }]), ['a']).error).toMatch(/2 panes/);
    expect(pickPane(LIST, ['someone-else']).error).toMatch(/wrong window/);
    expect(pickPane(JSON.stringify([{ pane_id: 0, title: '' }]), ['']).error).toMatch(/wrong window/);
    expect(pickPane('nope', ['x']).error).toMatch(/bad JSON/);
    expect(pickPane(JSON.stringify([{ title: 'a' }]), ['a']).error).toMatch(/no pane_id/);
  });
});

describe('inputBox и plainScreen', () => {
  it('пустое поле, текст, многострочное, диалог вместо поля', () => {
    expect(inputBox(screen(''))).toBe('');
    expect(inputBox(screen('hello'))).toBe('hello');
    expect(inputBox(['out', RULE, '❯\u00a0first line', '  second line', RULE, 'status'].join('\n')))
      .toBe('first line\n  second line');
    expect(inputBox(screen(null))).toBe(null);
    expect(inputBox('')).toBe(null);
    // Линии без ❯ между ними (рамка вывода) — не поле, ищется выше.
    expect(inputBox(['x', RULE, '❯ typed', RULE, 'mid', RULE, 'not a prompt', RULE].join('\n'))).toBe('typed');
  });

  it('бледная подсказка Claude Code в поле — не текст', () => {
    const ghost = [
      `${E}[38;5;244m${RULE}`,
      `${E}[39m❯\u00a0${E}(B${E}[0;2mпридуманная подсказка${E}(B${E}[0m${E}[38;5;246m     \r`,
      `${E}[38;5;244m${RULE}`,
      `${E}[39m  ${E}[38;5;246m⏸ manual mode on · PR ${E}]8;id=u-1;https://x.test/45${E}\\#45${E}]8;;${E}\\\r`,
    ].join('\n');
    expect(inputBox(ghost)).toBe('');
    expect(inputBox(ghost.replace(`${E}[0;2mпридуманная подсказка`, `${E}[0mнабрано руками`))).toBe('набрано руками');
  });

  it('38;2;r;g;b — цвет, а не «бледный»; 22 снимает бледный', () => {
    expect(plainScreen(`${E}[38;2;10;20;30mцвет${E}[2mтень${E}[22mснова`)).toBe('цветснова');
    expect(plainScreen(`a${E}[1;2mb${E}[mc`)).toBe('ac');
  });
});

describe('hasMark', () => {
  // Метка — первые 40 букв и цифр строки «Выкатываем придуманный сервис №7 сегодня вечером?».
  const MARK = 'Выкатываемпридуманныйсервис7сегоднявечер';

  it('строка перенесена, раскрашена и размечена — метка находится', () => {
    expect(MARK).toHaveLength(40);
    const shown = [
      `${E}[38;5;231m●${E}[39m ${E}[1mВыкатываем${E}[22m придуманный сер\r`,
      `  вис №7 — ${E}]8;;https://x.test/a1${E}\\сегодня${E}]8;;${E}\\ «вечером»?\r`,
      screen(''),
    ].join('\n');
    expect(hasMark(shown, ['другаяпридуманнаястрока', MARK])).toBe(true);
  });

  it('другой ответ, пустой экран, нет меток — false', () => {
    expect(hasMark(`● Совсем другой придуманный ответ\n${screen('')}`, [MARK])).toBe(false);
    expect(hasMark('', [MARK])).toBe(false);
    expect(hasMark(null, [MARK])).toBe(false);
    expect(hasMark(`Выкатываем придуманный сервис №7 сегодня вечером?`, [])).toBe(false);
    expect(hasMark('что угодно', [''])).toBe(false);
    expect(hasMark('что угодно', undefined)).toBe(false);
  });

  it('бледный текст (подсказка в поле) меткой не считается', () => {
    expect(hasMark(`${E}[2mВыкатываем придуманный сервис №7 сегодня вечером?${E}[22m`, [MARK])).toBe(false);
  });
});
