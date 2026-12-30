import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { normTitle, pickPane, plainScreen, dialogOptions, scrolledDialog, agyInputBox } from './wezterm-screen.js';
import { inputBox, inputBoxState, sameInput, landedOpaque, hasMark } from './vendor-screen.js';

// Тесты скопированных функций перенесены из ccfzf/tests/cli/session-type.test.mjs,
// заголовки и тексты придуманы.
const E = '\u001b';
const RULE = '─'.repeat(60);
const screen = (box) => (box === null
  ? ['● Bash(make clean)', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ''].join('\r\n')
  : ['● Done.', '', `${RULE} .child-one ─`, `❯\u00a0${box}`, RULE, '  ⏵⏵ auto mode on', ''].join('\r\n'));
const LIST = JSON.stringify([{ window_id: 0, tab_id: 0, pane_id: 0, title: '✳ child-one' }]);

describe('Codex input safety', () => {
  const fixture = (name) => fs.readFileSync(new URL(`./fixtures/codex-${name}.txt`, import.meta.url), 'utf8');
  const footer = fixture('empty-full').split('\n').slice(3).join('\n');

  it('real faint placeholder is empty; real draft and wrapped text are read', () => {
    expect(inputBox(fixture('empty-full'), 'codex')).toBe('');
    expect(inputBox(`${fixture('draft')}\n${footer}`, 'codex')).toBe('1a 2b');
    expect(inputBox(`${fixture('wrap')}\n${footer}`, 'codex')).toBe(
      'DraftProbe-\nabc1234567abc1234567abc1234567abc1234567abc1234567abc1234567abc123456\n7abc1234567abc1234567abc1234567abc1234567abc1234567',
    );
    expect(inputBox(`${fixture('long')}\n${footer}`, 'codex')).toBeNull();
  });

  it('visible placeholder text is a draft, and copy mode is unknown', () => {
    const full = fixture('empty-full');
    expect(inputBox(full.replace('[0;2mAsk', '[0mAsk'), 'codex')).toBe('Ask Codex to do anything');
    expect(inputBox(full.replace('←', 'copy & follow ←'), 'codex')).toBeNull();
    expect(inputBox(full.split('\n').slice(0, 3).join('\n'), 'codex')).toBeNull();
  });

  it('real inserted text keeps a known status footer after shortcut hints disappear', () => {
    const shown = fixture('draft-status');
    expect(inputBox(shown, 'codex')).toBe('1a');
    expect(inputBox(`${shown}\nNew activity · ^c copy · enter copy & follow · esc clear`, 'codex')).toBeNull();
    expect(inputBox(shown.split('\n').slice(0, 3).join('\n'), 'codex')).toBeNull();
    expect(inputBox(shown.replace('Context 15% used', 'No recognized status'), 'codex')).toBeNull();
    const codex0180 = shown.replace(
      /^.*Context 15% used.*$/m,
      '  GPT-6.3 Astra low · Context 1% used · 5h 0% left · /tmp/stand-enter-test',
    );
    expect(inputBox(codex0180, 'codex')).toBe('1a');
  });

  it('codexInputBox с подсказкой /compact над верхней рамкой и статусом под нижней читает /compact', () => {
    const rule = `\u001b[38;5;244m${'─'.repeat(72)}`;
    const slashScreen = [
      '  \u001b[38;5;246m› /compact  summarize conversation to prevent hitting the context limit\u001b[39m',
      rule,
      '\u001b(B\u001b[0;1m›\u001b(B\u001b[0m /compact',
      rule,
      '  GPT-6.3 Astra low · Context 18% used',
      '',
    ].join('\n');
    expect(inputBox(slashScreen, 'codex')).toBe('/compact');
    expect(inputBoxState(slashScreen, 'codex')).toEqual({ text: '/compact', visibleText: '/compact' });
  });

  it('never accepts the Claude prompt for an indexed Codex session', () => {
    expect(inputBox(screen(''), 'codex')).toBeNull();
    expect(inputBox(screen('1a'), 'unknown')).toBeNull();
    expect(inputBox(screen('1a'), 'claude')).toBe('1a');
  });

  it('a quoted prompt or a frame without its footer is unknown', () => {
    const empty = fs.readFileSync(new URL('./fixtures/codex-empty.txt', import.meta.url), 'utf8');
    expect(inputBox(empty, 'codex')).toBeNull();
    expect(inputBox(`An example:\n${empty}\nAnd more explanation`, 'codex')).toBeNull();
    expect(inputBox(`${RULE}\n› Ask Codex to do anything\n${RULE}`, 'codex')).toBeNull();
  });

  it('sameInput для codex игнорирует мягкие переносы и табы, но ловит потерю и лишние символы', () => {
    const unbroken = `DraftProbe-${'abc1234567'.repeat(12)}`;
    expect(sameInput(inputBox(`${fixture('wrap')}\n${footer}`, 'codex'), unbroken, 'codex')).toBe(true);
    expect(sameInput('a    b', 'a\tb', 'codex')).toBe(true);
    expect(sameInput('1a 2b', '1a 2bx', 'codex')).toBe(false);
    expect(sameInput('1a 2bx', '1a 2b', 'codex')).toBe(false);
  });
});

describe('agy input safety', () => {
  const fixture = (name) => fs.readFileSync(new URL(`./fixtures/agy-${name}.txt`, import.meta.url), 'utf8');

  it('пустое поле с серым placeholder (38;5;246) и без него читается как пустое; черновик, перенос и многострочка читаются точно', () => {
    expect(inputBox(fixture('empty'), 'agy')).toBe('');
    expect(inputBox(fixture('empty-accept'), 'agy')).toBe('');
    expect(inputBox(fixture('empty').replace('\u001b[38;5;246mPlan mode: research & plan only (shift+tab to cycle)', ''), 'agy')).toBe('');
    expect(inputBox(fixture('draft'), 'agy')).toBe('1a 2b');
    expect(inputBox(fixture('wrap'), 'agy')).toBe(
      '1a 2b и ещё длинный комментарий чтобы текст гарантированно перенёсся на\nвторую строку в поле ввода agy',
    );
    expect(inputBox(fixture('multiline'), 'agy')).toBe('1a 2b\n\nКомментарий на третьей строке');
  });

  it('видимый текст (не 38;5;246) с текстом подсказки считается черновиком; прокрученная вставка и copy mode — null', () => {
    const empty = fixture('empty');
    expect(inputBox(empty.replace('\u001b[38;5;246mPlan mode:', '\u001b[39mPlan mode:'), 'agy'))
      .toBe('Plan mode: research & plan only (shift+tab to cycle)');
    expect(inputBox(fixture('scrolled'), 'agy')).toBeNull();
    expect(inputBox(empty.replace('? for shortcuts', 'copy & follow · ? for shortcuts'), 'agy')).toBeNull();
    expect(inputBox(empty.replace('? for shortcuts', 'copy mode'), 'agy')).toBeNull();
  });

  it('блок фоновых задач под нижней рамкой поля не мешает найти поле ввода agy', () => {
    expect(inputBox(fixture('bg-task'), 'agy')).toBe('1a 2b');
  });

  it('нативный диалог, цитата с обычным >, история с жирным > и чужой вендор — null', () => {
    expect(inputBox(fixture('dialog'), 'agy')).toBeNull();
    expect(inputBox(screen(''), 'agy')).toBeNull();
    // Без подвала режима agy — не поле
    const empty = fixture('empty');
    expect(inputBox(empty.split('\n').slice(0, 3).join('\n'), 'agy')).toBeNull();
    // Обычный нестилизованный > или жирный > из истории промптов — не поле
    expect(inputBox(fixture('draft').replace('\u001b[38;5;32m> ', '> '), 'agy')).toBeNull();
    expect(inputBox(fixture('draft').replace('\u001b[38;5;32m> ', '\u001b(B\u001b[0;1m\u001b[38;5;32m> '), 'agy')).toBeNull();
  });

  it('sameInput для agy игнорирует переносы и табы, но ловит лишние символы; hasMark ищет метку только над полем ввода', () => {
    const MARK = 'Придуманныйвопросдляпроверкиметкиэкрана';
    const shown = `  Придуманный вопрос для проверки метки экрана?\n${fixture('empty')}`;
    expect(hasMark(shown, [MARK], 'agy')).toBe(true);
    // Метка только внутри самого поля (черновик/цитата) не считается ответом агента!
    const inDraftOnly = fixture('draft').replace('1a 2b', 'Придуманный вопрос для проверки метки экрана?');
    expect(hasMark(inDraftOnly, [MARK], 'agy')).toBe(false);
    expect(sameInput('1a 2b', '1a 2b', 'agy')).toBe(true);
    expect(sameInput('1a\n2b', '1a 2b', 'agy')).toBe(true);
    expect(sameInput(
      inputBox(fixture('wrap'), 'agy'),
      '1a 2b и ещё длинный комментарий чтобы текст гарантированно перенёсся на вторую строку в поле ввода agy',
      'agy',
    )).toBe(true);
    expect(sameInput('a    b', 'a\tb', 'agy')).toBe(true);
    expect(sameInput('1a 2b x', '1a 2b', 'agy')).toBe(false);
  });

  it('подвал agy 1.6.0 в auto-режиме без префикса режима: idle, busy, черновик с effort и с фиксированным effort', () => {
    const top = `\u001b[38;5;23m${'─'.repeat(96)}`;
    const bottomCtx = `\u001b[38;5;23m${'─'.repeat(85)} \u001b[38;5;246mctx \u001b[38;5;32m38% \u001b[38;5;23m──`;
    const bottomPlain = `\u001b[38;5;23m${'─'.repeat(96)}`;
    const emptyBody = '\u001b[38;5;32m> \u001b[38;5;246mType your message...';
    const draftBody = '\u001b[38;5;32m> \u001b[39m1a\u001b[38;5;32m                                                                                            ';
    const build = (body, bottom, footer) => [top, body, bottom, footer, ''].join('\n');

    // 1. auto idle (? for shortcuts + модель с effort и без effort)
    const idleEffort = build(emptyBody, bottomCtx, '\u001b[38;5;246m? for shortcuts                                                             Gemini 4 Neon · high');
    expect(inputBox(idleEffort, 'agy')).toBe('');
    expect(inputBoxState(idleEffort, 'agy')).toEqual({ text: '', visibleText: '' });

    const idleFixed = build(emptyBody, bottomPlain, '\u001b[38;5;246m? for shortcuts                                                                 Gemini 4 Flash');
    expect(inputBox(idleFixed, 'agy')).toBe('');
    expect(inputBoxState(idleFixed, 'agy')).toEqual({ text: '', visibleText: '' });

    // 2. auto busy (esc to cancel + модель с effort и без effort)
    const busyEffort = build(emptyBody, bottomCtx, '\u001b[38;5;246mesc to cancel                                                               Gemini 4 Neon · high');
    expect(inputBox(busyEffort, 'agy')).toBe('');
    expect(inputBoxState(busyEffort, 'agy')).toEqual({ text: '', visibleText: '' });

    const busyFixed = build(emptyBody, bottomPlain, '\u001b[38;5;246mesc to cancel                                                                   Gemini 4 Flash');
    expect(inputBox(busyFixed, 'agy')).toBe('');
    expect(inputBoxState(busyFixed, 'agy')).toEqual({ text: '', visibleText: '' });

    // 3. auto с текстом в поле — подсказка слева исчезает, остаётся модель · effort (все уровни)
    for (const effort of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      const draftEffort = build(draftBody, bottomCtx, `\u001b[39m                                                                            \u001b[38;5;246mGemini 4 Neon · ${effort}`);
      expect(inputBox(draftEffort, 'agy')).toBe('1a');
      expect(inputBoxState(draftEffort, 'agy')).toEqual({ text: '1a', visibleText: '1a' });
    }

    // 4. auto с текстом и моделью фиксированного effort: принимается с ctx N% ── и выравниванием вправо
    const draftFixed = build(draftBody, bottomCtx, '\u001b[39m                                                                                \u001b[38;5;246mGemini 4 Flash');
    expect(inputBox(draftFixed, 'agy')).toBe('1a');
    expect(inputBoxState(draftFixed, 'agy')).toEqual({ text: '1a', visibleText: '1a' });

    // Без ctx N% ── модель фиксированного effort без левой подсказки не принимается
    const draftFixedNoCtx = build(draftBody, bottomPlain, '\u001b[39m                                                                                \u001b[38;5;246mGemini 4 Flash');
    expect(inputBox(draftFixedNoCtx, 'agy')).toBeNull();
    expect(inputBoxState(draftFixedNoCtx, 'agy')).toBeNull();

    // 5. Негативные кейсы: диалог, navigate/confirm/cancel, copy mode, отсутствие подвала, левосторонний текст под ctx
    expect(inputBox(fixture('dialog'), 'agy')).toBeNull();
    expect(inputBoxState(fixture('dialog'), 'agy')).toBeNull();
    for (const badFooter of [
      '\u001b[38;5;246m↑/↓ navigate · enter confirm · esc cancel\u001b[39m',
      '                                                            enter confirm',
      '                                                               esc cancel',
      '                                                                 navigate',
      '                                                                   cancel',
      '                                                            cancel · high',
      'copy mode                                                   Gemini 4 Neon · high',
      'copy & follow                                               Gemini 4 Neon · high',
      'Ordinary left-aligned text below rule',
      '  Обычный русский текст под рамкой',
      '',
    ]) {
      const bad = build(draftBody, bottomCtx, badFooter);
      expect(inputBox(bad, 'agy')).toBeNull();
      expect(inputBoxState(bad, 'agy')).toBeNull();
    }
  });

  it('попап слэш-команды agy 1.6.6: /compact читается, а не-слэш ввод и реальные диалоги остаются null', () => {
    const slash = fixture('slash-compact');
    expect(agyInputBox(slash)).toMatchObject({ text: '/compact', visibleText: '/compact' });
    expect(inputBox(slash, 'agy')).toBe('/compact');
    expect(inputBoxState(slash, 'agy')).toEqual({ text: '/compact', visibleText: '/compact' });

    // Тот же попап при вводе без `/` (обычный текст или пустое поле) — null.
    expect(agyInputBox(slash.replace('\u001b[39m/compact', '\u001b[39mhello'))).toBeNull();
    expect(agyInputBox(slash.replace('\u001b[39m/compact', ''))).toBeNull();
    expect(agyInputBox(slash.replace('\u001b[39m/compact', '\u001b[38;5;246mType your message...'))).toBeNull();

    // Реальный диалог с confirm или esc cancel в подвале — null даже при вводе с `/`.
    expect(agyInputBox(slash.replace('esc to cancel', 'enter confirm'))).toBeNull();
    expect(agyInputBox(slash.replace('esc to cancel', 'esc cancel'))).toBeNull();

    // Copy mode и отсутствие статусного подвала под попапом — null.
    expect(agyInputBox(slash.replace('esc to cancel', 'copy mode'))).toBeNull();
    const withoutStatus = slash.split('\n').filter((line) => !line.includes('Gemini Helium')).join('\n');
    expect(agyInputBox(withoutStatus)).toBeNull();
  });
});

describe('inputBoxState', () => {
  const codexFixture = (name) => fs.readFileSync(new URL(`./fixtures/codex-${name}.txt`, import.meta.url), 'utf8');
  const codexFooter = codexFixture('empty-full').split('\n').slice(3).join('\n');
  const agyFixture = (name) => fs.readFileSync(new URL(`./fixtures/agy-${name}.txt`, import.meta.url), 'utf8');

  it('codex: empty, draft, collapsed paste (and with appended text), invalid screens; inputBox stays null for collapsed', () => {
    expect(inputBoxState(codexFixture('empty-full'), 'codex')).toEqual({ text: '', visibleText: '' });
    expect(inputBoxState(`${codexFixture('draft')}\n${codexFooter}`, 'codex')).toEqual({ text: '1a 2b', visibleText: '1a 2b' });

    const collapsed = `${codexFixture('long')}\n${codexFooter}`;
    expect(inputBoxState(collapsed, 'codex')).toEqual({ text: null, visibleText: '[Pasted Content 2110 chars]' });
    expect(inputBox(collapsed, 'codex')).toBeNull();

    const collapsedWithReply = collapsed.replace('[Pasted Content 2110 chars]', '[Pasted Content 2110 chars] 1a');
    expect(inputBoxState(collapsedWithReply, 'codex')).toEqual({
      text: null,
      visibleText: '[Pasted Content 2110 chars] 1a',
    });
    expect(inputBox(collapsedWithReply, 'codex')).toBeNull();

    expect(inputBoxState(codexFixture('empty-full').replace('←', 'copy & follow ←'), 'codex')).toBeNull();
    expect(inputBoxState(codexFixture('empty-full').split('\n').slice(0, 3).join('\n'), 'codex')).toBeNull();
    expect(inputBoxState(screen(null), 'codex')).toBeNull();
  });

  it('agy: empty, draft, top-only scrolled, bottom-scrolled (↓ N more lines), invalid screens; inputBox stays null for scrolled', () => {
    expect(inputBoxState(agyFixture('empty'), 'agy')).toEqual({ text: '', visibleText: '' });
    expect(inputBoxState(agyFixture('draft'), 'agy')).toEqual({ text: '1a 2b', visibleText: '1a 2b' });

    const topScrolled = agyFixture('scrolled');
    const topState = inputBoxState(topScrolled, 'agy');
    expect(topState).not.toBeNull();
    expect(topState.text).toBeNull();
    expect(topState.visibleText.endsWith('в плашку или нет')).toBe(true);
    expect(topState.visibleText).not.toContain('more lines');
    expect(inputBox(topScrolled, 'agy')).toBeNull();

    const bottomScrolled = topScrolled.replace(
      '  в плашку или нет\n\u001b[38;5;23m─',
      '  \u001b[38;5;246m↓ 3 more lines\u001b[39m\n\u001b[38;5;23m─',
    );
    expect(bottomScrolled).toContain('↓ 3 more lines');
    expect(inputBoxState(bottomScrolled, 'agy')).toEqual({ text: null, visibleText: '' });
    expect(inputBox(bottomScrolled, 'agy')).toBeNull();

    expect(inputBoxState(agyFixture('dialog'), 'agy')).toBeNull();
    expect(inputBoxState(agyFixture('empty').replace('? for shortcuts', 'copy mode'), 'agy')).toBeNull();
    expect(inputBoxState(agyFixture('draft').replace('\u001b[38;5;32m> ', '\u001b(B\u001b[0;1m\u001b[38;5;32m> '), 'agy')).toBeNull();
  });

  it('claude and unknown vendor', () => {
    expect(inputBoxState(screen(''), 'claude')).toEqual({ text: '', visibleText: '' });
    expect(inputBoxState(screen('hi'), 'claude')).toEqual({ text: 'hi', visibleText: 'hi' });
    expect(inputBoxState(screen('hi'))).toEqual({ text: 'hi', visibleText: 'hi' });
    expect(inputBoxState(screen(null), 'claude')).toBeNull();
    expect(inputBoxState(screen('hi'), 'unknown')).toBeNull();
  });
});

describe('landedOpaque', () => {
  const agyFixture = (name) => fs.readFileSync(new URL(`./fixtures/agy-${name}.txt`, import.meta.url), 'utf8');

  it('codex: точная плашка [Pasted Content N chars] по длине Unicode или UTF-16, без лишнего текста', () => {
    expect(landedOpaque('[Pasted Content 2110 chars]', 'а'.repeat(2110), 'codex')).toBe(true);
    const emoji = '😀'.repeat(500);
    expect(landedOpaque('[Pasted Content 500 chars]', emoji, 'codex')).toBe(true);
    expect(landedOpaque('[Pasted Content 1000 chars]', emoji, 'codex')).toBe(true);
    expect(landedOpaque('[Pasted Content 2109 chars]', 'а'.repeat(2110), 'codex')).toBe(false);
    expect(landedOpaque('[Pasted Content 5 chars] x', '12345', 'codex')).toBe(false);
    expect(landedOpaque('[Pasted Content 0 chars]', '', 'codex')).toBe(false);
    expect(landedOpaque('plain text', 'plain text', 'codex')).toBe(false);
  });

  it('agy: верхняя прокрутка совпадает с концом текста от 10 непробельных символов и короче всего текста', () => {
    const fullText = Array.from(
      { length: 12 },
      (_, i) => `Строка ${i + 1}: длинный текст заметки чтобы проверить сворачивает ли agy вставку в плашку или нет`,
    ).join('\n');
    const topState = inputBoxState(agyFixture('scrolled'), 'agy');
    expect(landedOpaque(topState.visibleText, fullText, 'agy')).toBe(true);
    expect(landedOpaque('', fullText, 'agy')).toBe(false);
    expect(landedOpaque('123456789', 'prefix123456789', 'agy')).toBe(false);
    expect(landedOpaque('1234567890', 'prefix1234567890', 'agy')).toBe(true);
    expect(landedOpaque('другой длинный хвост текста', fullText, 'agy')).toBe(false);
    expect(landedOpaque(topState.visibleText, topState.visibleText, 'agy')).toBe(false);
  });

  it('agy: свёрнутая плашка [Pasted text #N +M lines] (M = newlines + 1, >= 3) без лишнего текста', () => {
    const lines14 = Array.from({ length: 14 }, (_, i) => `Строка ${i + 1}`).join('\n');
    const lines3 = 'a\nb\nc';
    const lines2 = 'a\nb';
    const collapsed = agyFixture('draft').replace('1a 2b', '[Pasted text #2 +14 lines]');
    expect(inputBox(collapsed, 'agy')).toBeNull();
    expect(inputBoxState(collapsed, 'agy')).toEqual({ text: null, visibleText: '[Pasted text #2 +14 lines]' });
    // agy 1.6.5 на живом WezTerm ставит \x1b[39m между > и пробелом.
    const resetBetween = agyFixture('draft').replace('\u001b[38;5;32m> \u001b[39m1a 2b', '\u001b[38;5;32m>\u001b[39m [Pasted text #8 +15 lines]');
    expect(inputBox(resetBetween, 'agy')).toBeNull();
    expect(inputBoxState(resetBetween, 'agy')).toEqual({ text: null, visibleText: '[Pasted text #8 +15 lines]' });
    const resetEmpty = agyFixture('empty').replace('\u001b[38;5;32m> ', '\u001b[38;5;32m>\u001b[39m ');
    expect(inputBox(resetEmpty, 'agy')).toBe('');
    expect(inputBoxState(resetEmpty, 'agy')).toEqual({ text: '', visibleText: '' });
    expect(landedOpaque('[Pasted text #2 +14 lines]', lines14, 'agy')).toBe(true);
    expect(landedOpaque('[Pasted text #6 +13 lines]', lines14, 'agy')).toBe(false);
    expect(landedOpaque('[Pasted text #2 +14 lines] x', lines14, 'agy')).toBe(false);
    expect(landedOpaque('[Pasted text #1 +3 lines]', lines3, 'agy')).toBe(true);
    expect(landedOpaque('[Pasted text #1 +2 lines]', lines2, 'agy')).toBe(false);
  });

  it('claude и неизвестный агент не поддерживают landedOpaque', () => {
    expect(landedOpaque('[Pasted Content 5 chars]', '12345', 'claude')).toBe(false);
    expect(landedOpaque('1234567890', 'prefix1234567890', 'claude')).toBe(false);
    expect(landedOpaque('[Pasted Content 5 chars]', '12345', 'zzz')).toBe(false);
    expect(landedOpaque('1234567890', 'prefix1234567890', 'zzz')).toBe(false);
  });
});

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

// Экраны диалогов Claude Code 2.1.336 (замер 03.12, спека dock-context): разметка
// и отступы как на экране, тексты команд и путей заменены.
const R = '─'.repeat(60);
const D = '╌'.repeat(60);
const PERMISSION = [
  '❯ Run the bash command: touch probe.txt', '', '● Creating empty file probe.txt', '  ⎿  $ touch probe.txt', '',
  R, ' Bash command', '', ' Create empty file probe.txt', '', D, ' touch probe.txt', D, '',
  ' Do you want to proceed?', ' \u001b[38;5;153m❯\u001b[39m \u001b[38;5;246m1. \u001b[38;5;153mYes\u001b[39m',
  '   2. Yes, and always allow access to /tmp/x from this project',
  '   3. Yes, and switch to auto mode · auto mode handles these prompts for you', '   4. No', '',
  ' Esc to cancel · Tab to amend · ctrl+x r to report unwanted prompt', '',
].join('\n');
const ASK = [
  '❯ Use the AskUserQuestion tool', '', R, ' ☐ Color', '', 'Which color do you prefer?', '',
  '❯ 1. Red', '     Choose red', '  2. Green', '     Choose green', '  3. Type something.', R,
  '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel', '',
].join('\n');
const SUBMIT = [
  R, '←  ☒ Color  ☒ Size  ✔ Submit  →', '', 'Review your answers', '', ' ● Which color do you prefer?', '   → Red', '',
  '❯ 1. Submit answers', '  2. Cancel', '', '',
].join('\n');
const PLAN = [
  '  ' + R, '   Ready to code?', '   Here is Claude\'s plan:', '  ' + D,
  '   1. Create hello.txt in the working directory.', '   2. Write the text hi into it.', '  ' + D, '  ' + R,
  '   Claude has written up a plan and is ready to execute. Would you like to proceed?', '',
  '   ❯ 1. Yes, clear context (5% used) and use auto mode', '     2. Yes, and use auto mode',
  '     3. Yes, manually approve edits', '     4. Tell Claude what to change',
  '        shift+tab to approve with this feedback', '',
  '   ctrl+g to edit in Vim · ~/.claude/plans/plan.md', '',
].join('\n');

// Живой экран AskUserQuestion в WezTerm на nb (04.12, Claude Code 2.1.336):
// разметка 1:1, включая хвостовые пробелы и `ESC(B`, тексты пунктов заменены.
// Под подвалом — закрывающая линия, которой нет в tmux: из-за неё диалог не
// распознавался, и клавиши доски были пустыми.
const PAD = (line) => line.padEnd(78, ' ');
const NB_ASK = [
  '', '', PAD('✻ Sautéed for 7s · done 00:13'), '', PAD('\u001b[38;5;246m❯\u001b[39m Use the AskUserQuestion tool'),
  R.repeat(2), ' ☐ Topic ', '', '\u001b(BWhich command should run next?', '',
  PAD('\u001b[38;5;153m❯\u001b[39m 1. /alpha'), '     Show the alpha list', '  2. /beta', '     Take the first item',
  '  3. /gamma', '     Review the snoozed items', '  4. Nothing', '     End the test', PAD('  5. Type something.'),
  R.repeat(2), '  6. Chat about this', '', PAD('Enter to select · ↑/↓ to navigate · Esc to cancel'), R.repeat(2), '', '',
].join('\r\n');

describe('dialogOptions: диалог выбора Claude Code внизу экрана', () => {
  const texts = (d) => d.options.map((o) => `${o.n}. ${o.text}`);

  it('запрос разрешения', () => {
    const d = dialogOptions(PERMISSION);
    expect(d.question).toBe('Do you want to proceed?');
    expect(texts(d)).toEqual([
      '1. Yes', '2. Yes, and always allow access to /tmp/x from this project',
      '3. Yes, and switch to auto mode · auto mode handles these prompts for you', '4. No',
    ]);
  });

  it('AskUserQuestion: описания не в подписи, пункт после линии входит', () => {
    const d = dialogOptions(ASK);
    expect(d.question).toBe('Which color do you prefer?');
    expect(texts(d)).toEqual(['1. Red', '2. Green', '3. Type something.', '4. Chat about this']);
  });

  it('живой экран nb: AskUserQuestion с линией под подвалом', () => {
    const d = dialogOptions(NB_ASK);
    expect(d.question).toBe('Which command should run next?');
    expect(texts(d)).toEqual(['1. /alpha', '2. /beta', '3. /gamma', '4. Nothing', '5. Type something.', '6. Chat about this']);
    expect(d.typing).toBe(false);
    expect(d.body).toBe('☐ Topic\nWhich command should run next?');
  });

  it('разрешение с линией под подвалом (как в WezTerm) тоже диалог', () => {
    const d = dialogOptions(`${PERMISSION}${R}\n\n`);
    expect(d.question).toBe('Do you want to proceed?');
    expect(d.options).toHaveLength(4);
  });

  it('под линией — статуслайн до трёх строк; больше, вторая линия или пункт — не диалог', () => {
    expect(dialogOptions(`${PERMISSION}${R}\n ☑ 2/2 next │ 3 backlog\n 🟢 59m\n`)).not.toBe(null);
    expect(dialogOptions(`${PERMISSION}${R}\na\nb\nc\nd\n`)).toBe(null);
    expect(dialogOptions(`${PERMISSION}${R}\nx\n${R}\n`)).toBe(null);
    expect(dialogOptions(`${PERMISSION}${R}\n  5. Other\n`)).toBe(null);
  });

  it('больше двух строк подвала до линии — не диалог', () => {
    expect(dialogOptions(`${PERMISSION}one\ntwo\n${R}\n`)).toBe(null);
  });

  it('экран Submit без подвала', () => {
    expect(texts(dialogOptions(SUBMIT))).toEqual(['1. Submit answers', '2. Cancel']);
  });

  it('план: нумерованные строки плана выше не входят, строка под пунктом — описание', () => {
    const d = dialogOptions(PLAN);
    expect(d.question).toMatch(/Would you like to proceed\?$/);
    expect(texts(d)).toEqual([
      '1. Yes, clear context (5% used) and use auto mode', '2. Yes, and use auto mode',
      '3. Yes, manually approve edits', '4. Tell Claude what to change',
    ]);
  });

  it('курсор на третьем пункте — блок тот же', () => {
    const moved = ASK.replace('❯ 1. Red', '  1. Red').replace('  3. Type something.', '❯ 3. Type something.');
    expect(texts(dialogOptions(moved))).toEqual(['1. Red', '2. Green', '3. Type something.', '4. Chat about this']);
  });

  it('обычный экран с полем ввода — не диалог, даже если в истории «❯ 1. …»', () => {
    const screen = ['❯ 1. сделай это', '  2. и это', '', '● Готово.', '', R, '❯\u00a0', R, '  status', ''].join('\n');
    expect(dialogOptions(screen)).toBe(null);
  });

  it('без курсора, номера не подряд, один пункт, много строк ниже — не диалог', () => {
    expect(dialogOptions(ASK.replace('❯ 1. Red', '  1. Red'))).toBe(null);
    expect(dialogOptions(SUBMIT.replace('  2. Cancel', '  3. Cancel'))).toBe(null);
    expect(dialogOptions(SUBMIT.replace('  2. Cancel', ''))).toBe(null);
    expect(dialogOptions(`${SUBMIT}\nещё\nи ещё\nи ещё строка вывода\n`)).toBe(null);
  });

  it('typing: курсор на «Type something.» и после набора в нём; на обычном пункте — нет', () => {
    expect(dialogOptions(ASK).typing).toBe(false);
    const onFree = ASK.replace('❯ 1. Red', '  1. Red').replace('  3. Type something.', '❯ 3. Type something.');
    expect(dialogOptions(onFree).typing).toBe(true);
    // Набранная цифра заменяет подпись, место перед линией остаётся.
    expect(dialogOptions(onFree.replace('❯ 3. Type something.', '❯ 3. 1')).typing).toBe(true);
    const multi = ASK.replace('  3. Type something.', '  3. [ ] Type something\n     Submit')
      .replace('❯ 1. Red', '  1. Red').replace('  3. [ ]', '❯ 3. [ ]');
    expect(dialogOptions(multi).typing).toBe(true);
  });

  it('typing: курсор на «Tell Claude what to change» плана и после набора', () => {
    const onFree = PLAN.replace('   ❯ 1. Yes', '     1. Yes').replace('     4. Tell', '   ❯ 4. Tell');
    expect(dialogOptions(onFree).typing).toBe(true);
    expect(dialogOptions(onFree.replace('❯ 4. Tell Claude what to change', '❯ 4. 2')).typing).toBe(true);
  });

  it('typing: «No» последним в разрешении — обычный пункт (цифра выбирает, замер 03.12)', () => {
    const onNo = PERMISSION.replace(' \u001b[38;5;153m❯\u001b[39m ', '   ').replace('   4. No', ' ❯ 4. No');
    expect(dialogOptions(onNo).typing).toBe(false);
  });

  it('body — от сплошной линии над диалогом: команда разрешения различает одинаковые вопросы', () => {
    const d = dialogOptions(PERMISSION);
    expect(d.body).toBe('Bash command\nCreate empty file probe.txt\n' + '╌'.repeat(60) + '\ntouch probe.txt\n' + '╌'.repeat(60) + '\nDo you want to proceed?');
    expect(dialogOptions(PERMISSION.replaceAll('probe.txt', 'other.txt')).body).not.toBe(d.body);
    expect(dialogOptions(ASK).body).toBe('☐ Color\nWhich color do you prefer?');
  });

  it('пустой экран — null', () => {
    expect(dialogOptions('')).toBe(null);
    expect(dialogOptions(undefined)).toBe(null);
  });
});

describe('dialogOptions: multi — диалог с несколькими ответами', () => {
  // Живые экраны nb 06.12 (get-text --escapes, 2.1.x), обрезаны до диалога.
  const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

  it('AskUserQuestion с multiSelect — multi, пункты с флажком «[ ]»', () => {
    const d = dialogOptions(fixture('dialog-multiselect.txt'));
    expect(d.multi).toBe(true);
    expect(d.question).toBe('Какие цвета выбрать для теста?');
    expect(d.options[0].text).toBe('[ ] Красный');
  });

  it('обычный AskUserQuestion и разрешение — не multi', () => {
    const single = dialogOptions(fixture('dialog-single.txt'));
    expect(single.multi).toBe(false);
    expect(single.options.map((o) => o.text)).toEqual(['Яблоко', 'Груша', 'Слива', 'Type something.', 'Chat about this']);
    expect(dialogOptions(PERMISSION).multi).toBe(false);
    expect(dialogOptions(NB_ASK).multi).toBe(false);
  });

  it('обычный диалог с подписями в скобках («[A] Яблоко») — не multi: нет строки Submit', () => {
    const single = fixture('dialog-single.txt').replace('Яблоко', '[A] Яблоко').replace('Груша', '[B] Груша').replace('Слива', '[C] Слива');
    const d = dialogOptions(single);
    expect(d.options[0].text).toBe('[A] Яблоко');
    expect(d.multi).toBe(false);
  });

  it('живой AskUserQuestion с двумя вопросами: обычная первая вкладка — не multi, вторая с multiSelect — multi', () => {
    const first = dialogOptions(fixture('dialog-two-questions-tab1.txt'));
    expect(first.multi).toBe(false);
    expect(first.question).toBe('Какой фрукт выбрать для второго теста?');
    const second = dialogOptions(fixture('dialog-two-questions-tab2-multi.txt'));
    expect(second.multi).toBe(true);
    expect(second.question).toBe('Какие цвета выбрать для второго теста?');
  });

  it('прокрученный диалог в низком окне («↓ 3.», «↑ 1 more line») — не разбирается', () => {
    expect(dialogOptions(fixture('dialog-multiselect-scrolled.txt'))).toBe(null);
  });
});

describe('scrolledDialog (снимки nb: одиночный выбор 2.1.340, multiSelect 06.12)', () => {
  const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
  it('прокрученный список: пункты за ↓, вопрос и Ask · header в body', () => {
    expect(dialogOptions(fixture('dialog-single-v340-scrolled.txt'))).toBe(null);
    expect(scrolledDialog(fixture('dialog-single-v340-scrolled.txt'))).toEqual({
      scrolled: true, question: 'Какой цвет выбрать для теста?', body: 'Ask · Цвет\nКакой цвет выбрать для теста?',
      options: [{ n: 1, text: 'Красный' }, { n: 2, text: 'Зелёный' }, { n: 3, text: 'Синий' }], typing: false, multi: false,
    });
  });

  it('целый диалог без меток — null, его разбирает dialogOptions; «Type something else» — пункт со своим полем', () => {
    const tall = fixture('dialog-single-v340.txt');
    expect(scrolledDialog(tall)).toBe(null);
    expect(dialogOptions(tall).options.at(-1)).toEqual({ n: 5, text: 'Type something else' });
    const onFree = tall.replace('❯', ' ').replace('    \x1b[38;5;246m5. Type something else', '  ❯ 5. Type something else');
    expect(dialogOptions(onFree).typing).toBe(true);
  });

  it('multiSelect в низком окне — null: «4. Type something» скрыт, а «5. Chat about this» под линией рвёт номера', () => {
    expect(scrolledDialog(fixture('dialog-multiselect-scrolled.txt'))).toBe(null);
  });

  it('без подвала выбора или курсора, с полем ввода — null', () => {
    const low = fixture('dialog-single-v340-scrolled.txt');
    expect(scrolledDialog(low.replace('Enter to select', 'Enter to go'))).toBe(null);
    expect(scrolledDialog(low.replace(' · Esc to cancel', '\n  Esc to cancel'))).toMatchObject({ scrolled: true });
    expect(scrolledDialog(low.replace('❯', ' '))).toBe(null);
    expect(scrolledDialog(['  ↓ 1. Yes', '  2. No', '──────────', '❯ text', '──────────', ''].join('\n'))).toBe(null);
  });
});

describe('неизвестный агент', () => {
  it('поля нет, меток не видно, сравнение строгое', () => {
    const shown = screen('1a');
    expect(inputBoxState(shown, 'zzz')).toBeNull();
    expect(hasMark(shown, ['Done'], 'zzz')).toBe(false);
    expect(hasMark(shown, ['Done'])).toBe(true);
    expect(sameInput('a b', 'a  b', 'zzz')).toBe(false);
  });
});

describe('список, обрезанный строкой «+N more options» (снимки стенда minipc, 2.1.358)', () => {
  const fixture = (name) => fs.readFileSync(new URL(`./fixtures/dialog-single-v358-${name}.txt`, import.meta.url), 'utf8');
  const numbers = (d) => d?.options.map((o) => o.n);

  it.each([
    ['more-one', [1]],
    ['more-two', [2, 3]],
    ['more-two-unmarked', [1, 2]],
    ['more-lines', [1]],
  ])('%s: не целый диалог, а прокрученный с видимыми пунктами', (name, visible) => {
    expect(dialogOptions(fixture(name))).toBe(null);
    const d = scrolledDialog(fixture(name));
    expect(d).toMatchObject({ scrolled: true, question: 'Какой цвет выбрать для теста?', body: 'Ask · Цвет\nКакой цвет выбрать для теста?', typing: false });
    expect(numbers(d)).toEqual(visible);
  });

  it('курсор в поле своего текста (подвал «enter to submit») — null', () => {
    expect(dialogOptions(fixture('more-typing'))).toBe(null);
    expect(scrolledDialog(fixture('more-typing'))).toBe(null);
  });

  it('высокое окно с подвалом строчными — целый диалог, как раньше', () => {
    expect(numbers(dialogOptions(fixture('full')))).toEqual([1, 2, 3, 4, 5]);
    expect(scrolledDialog(fixture('full'))).toBe(null);
  });
});
