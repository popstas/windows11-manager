import { describe, it, expect } from 'vitest';
import {
  normalizeProgress, normalizeChoices, sessionDescription, lastActivityAt, seenSinceUpdate, settleStale,
  canAnswer, validVendorTurn, withVendorAgents, normalizeCodeBlocks, withDumpContext,
} from './progress-helpers.js';

describe('normalizeProgress', () => {
  it('keeps a well-formed record', () => {
    expect(normalizeProgress({
      state: 'active', updated: 100, message: 'hi', summary: '', lastSummary: 'Закоммитил',
      prompt: 'добавь тесты', costUsd: 12, contextPct: 47,
    })).toEqual({
      state: 'active', updated: 100, event: '', message: 'hi', summary: '', lastSummary: 'Закоммитил',
      prompt: 'добавь тесты', question: '', costUsd: 12, contextPct: 47, contextTokens: 0, compactPct: 0, turnAt: 0, humanAt: 0, modelFamily: '', branch: '', pr_url: '',
      quiet: false, turnFrom: '', loudAt: 0, choices: null,
      freeQuestion: false, apiError: false, fresh: false, codeBlocks: [], codeBlocksCommand: '',
    });
  });

  it('modelFamily — строкой как есть, без поля или не строкой пусто (контракт хука ccfzf)', () => {
    expect(normalizeProgress({ state: 'idle', updated: 1, modelFamily: 'sonnet' }).modelFamily).toBe('sonnet');
    expect(normalizeProgress({ state: 'idle', updated: 1, modelFamily: ' opus ' }).modelFamily).toBe('opus');
    expect(normalizeProgress({ state: 'idle', updated: 1, modelFamily: 5 }).modelFamily).toBe('');
    expect(normalizeProgress({ state: 'idle', updated: 1 }).modelFamily).toBe('');
  });

  it('quiet — только true и только у review/idle (контракт хука ccfzf)', () => {
    expect(normalizeProgress({ state: 'review', updated: 1, quiet: true }).quiet).toBe(true);
    expect(normalizeProgress({ state: 'idle', updated: 1, quiet: true }).quiet).toBe(true);
    expect(normalizeProgress({ state: 'question', updated: 1, quiet: true }).quiet).toBe(false);
    expect(normalizeProgress({ state: 'active', updated: 1, quiet: true }).quiet).toBe(false);
    expect(normalizeProgress({ state: 'review', updated: 1, quiet: 'true' }).quiet).toBe(false);
    // Старый хук без поля — как раньше.
    expect(normalizeProgress({ state: 'review', updated: 1 }).quiet).toBe(false);
  });

  it('freeQuestion, apiError, fresh — только true, без поля false (контракт хука ccfzf)', () => {
    for (const field of ['freeQuestion', 'apiError', 'fresh']) {
      expect(normalizeProgress({ state: 'review', updated: 1, [field]: true })[field]).toBe(true);
      expect(normalizeProgress({ state: 'review', updated: 1, [field]: 'true' })[field]).toBe(false);
      expect(normalizeProgress({ state: 'review', updated: 1, [field]: 1 })[field]).toBe(false);
      expect(normalizeProgress({ state: 'review', updated: 1 })[field]).toBe(false);
    }
  });

  it('loudAt — положительное число, иначе ноль (старый хук)', () => {
    expect(normalizeProgress({ state: 'review', updated: 9, loudAt: 7 }).loudAt).toBe(7);
    expect(normalizeProgress({ state: 'review', updated: 9, loudAt: '7' }).loudAt).toBe(0);
    expect(normalizeProgress({ state: 'review', updated: 9, loudAt: -1 }).loudAt).toBe(0);
    expect(normalizeProgress({ state: 'review', updated: 9 }).loudAt).toBe(0);
  });

  it('turnFrom — одно из значений контракта, иначе пусто', () => {
    for (const v of ['human', 'head', 'child', 'peer', 'notice', 'wrapper', 'subagent']) {
      expect(normalizeProgress({ state: 'review', updated: 1, turnFrom: v }).turnFrom).toBe(v);
    }
    expect(normalizeProgress({ state: 'review', updated: 1, turnFrom: 'robot' }).turnFrom).toBe('');
    expect(normalizeProgress({ state: 'review', updated: 1, turnFrom: 1 }).turnFrom).toBe('');
  });

  it('treats missing money and context as zero', () => {
    // Их пишет не хук, а перехватчик статуслайна, и стоит он не у каждой
    // сессии: ноль здесь означает «не знаем», и показывать его как «$0» нельзя.
    const bare = normalizeProgress({ state: 'active', updated: 100 });
    expect(bare.costUsd).toBe(0);
    expect(bare.contextPct).toBe(0);
    expect(normalizeProgress({ state: 'active', updated: 1, costUsd: '12' }).costUsd).toBe(0);
  });

  it('contextTokens и compactPct: целые из ccfzf, мусор и отрицательное — ноль', () => {
    const read = (extra) => normalizeProgress({ state: 'active', updated: 1, ...extra });
    expect(read({ contextTokens: 243000, compactPct: 61 })).toMatchObject({ contextTokens: 243000, compactPct: 61 });
    for (const bad of ['5', -1, null, NaN, [], {}, true]) {
      expect(read({ contextTokens: bad, compactPct: bad }), String(bad)).toMatchObject({ contextTokens: 0, compactPct: 0 });
    }
    // Доля вне 0-100 — тоже мусор: дуга не должна ехать за круг.
    expect(read({ compactPct: 101 }).compactPct).toBe(0);
    expect(read({ compactPct: 100 }).compactPct).toBe(100);
    // Старый ccfzf без полей.
    expect(read({})).toMatchObject({ contextTokens: 0, compactPct: 0 });
  });

  it('treats a missing turn mark as no turn mark', () => {
    // Ноль — «сессия старше правки в хуке», и показывающий откатывается на
    // прежний возраст, а не рисует ход длиной с эпоху Unix.
    expect(normalizeProgress({ state: 'active', updated: 100 }).turnAt).toBe(0);
    expect(normalizeProgress({ state: 'active', updated: 100, turnAt: '100' }).turnAt).toBe(0);
    expect(normalizeProgress({ state: 'active', updated: 100, turnAt: 90 }).turnAt).toBe(90);
  });

  it('treats a missing summary as no summary', () => {
    // Хук без правки на сводку — обычное дело: файл пишет чужой процесс на
    // другой машине, и он может быть старой версии.
    expect(normalizeProgress({ state: 'active', updated: 100 })?.summary).toBe('');
    expect(normalizeProgress({ state: 'active', updated: 100, summary: 42 })?.summary).toBe('');
  });

  it('treats a missing prompt as no prompt', () => {
    // То же, что у summary: старый хук поля не писал, а нестрока — мусор.
    expect(normalizeProgress({ state: 'active', updated: 100 })?.prompt).toBe('');
    expect(normalizeProgress({ state: 'active', updated: 100, prompt: 7 })?.prompt).toBe('');
  });

  it('accepts every state the hook writes', () => {
    for (const state of ['active', 'question', 'review', 'idle']) {
      expect(normalizeProgress({ state, updated: 1 })?.state).toBe(state);
    }
  });

  it('drops a state it does not know but keeps the timestamp', () => {
    // The hook has an `unknown` branch of its own, and the file is written by
    // another process: an unrecognised state must not reach the picker, yet
    // the write itself still proves the session was alive at that moment.
    expect(normalizeProgress({ state: 'unknown', updated: 42 }))
      .toEqual({
        state: null, updated: 42, event: '', message: '', summary: '', lastSummary: '',
        prompt: '', question: '', costUsd: 0, contextPct: 0, contextTokens: 0, compactPct: 0, turnAt: 0, humanAt: 0, modelFamily: '', branch: '', pr_url: '',
        quiet: false, turnFrom: '', loudAt: 0, choices: null,
        freeQuestion: false, apiError: false, fresh: false, codeBlocks: [], codeBlocksCommand: '',
      });
  });

  it('returns null when there is neither a state nor a time', () => {
    expect(normalizeProgress({ state: 'nope' })).toBeNull();
    expect(normalizeProgress({})).toBeNull();
    expect(normalizeProgress(null)).toBeNull();
    expect(normalizeProgress('active')).toBeNull();
  });

  it('ignores a non-numeric timestamp', () => {
    expect(normalizeProgress({ state: 'idle', updated: 'soon' }))
      .toEqual({
        state: 'idle', updated: 0, event: '', message: '', summary: '', lastSummary: '',
        prompt: '', question: '', costUsd: 0, contextPct: 0, contextTokens: 0, compactPct: 0, turnAt: 0, humanAt: 0, modelFamily: '', branch: '', pr_url: '',
        quiet: false, turnFrom: '', loudAt: 0, choices: null,
        freeQuestion: false, apiError: false, fresh: false, codeBlocks: [], codeBlocksCommand: '',
      });
  });

  it('ignores a non-string message', () => {
    expect(normalizeProgress({ state: 'question', updated: 5, message: { a: 1 } }).message).toBe('');
  });
});

describe('settleStale', () => {
  // Порог тот же, что у агрегатора ccfzf (STALE_ACTIVE_AGE), иначе панель и
  // пикер разойдутся.
  it('active, молчащая дольше 1800 с, — idle; ровно 1800 с ещё active', () => {
    const p = { state: 'active', updated: 1000, event: 'tool-start' };
    expect(settleStale(p, 2800)).toBe(p);
    expect(settleStale(p, 2801)).toEqual({ ...p, state: 'idle', choices: null });
    expect(p.state).toBe('active');
  });

  it('у залипшей active вопросов нет: кнопки ответов считают её работающей', () => {
    const choices = { id: 'c1', questions: [{ n: 1, options: ['a', 'b'] }], marks: ['придуманнаястрокаответа'] };
    const p = { state: 'active', updated: 1000, choices };
    expect(canAnswer(settleStale(p, 2801))).toBe(false);
    expect(p.choices).toBe(choices);
  });

  it('question, review, idle и запись без времени не меняются', () => {
    for (const state of ['question', 'review', 'idle', null]) {
      const p = { state, updated: 1000 };
      expect(settleStale(p, 1e9)).toBe(p);
    }
    const noTime = { state: 'active', updated: 0 };
    expect(settleStale(noTime, 1e9)).toBe(noTime);
    expect(settleStale(null, 1e9)).toBe(null);
  });
});

describe('canAnswer', () => {
  const choices = { id: 'c1', questions: [{ n: 1, options: ['a', 'b'] }], marks: ['придуманнаястрокаответа'] };

  it('только review и idle и только с вопросами', () => {
    for (const state of ['review', 'idle']) {
      expect(canAnswer({ state, choices })).toBe(true);
      expect(canAnswer({ state, choices: null })).toBe(false);
    }
    for (const state of ['active', 'question', null]) expect(canAnswer({ state, choices })).toBe(false);
    expect(canAnswer(null)).toBe(false);
    expect(canAnswer(undefined)).toBe(false);
  });
});

describe('sessionDescription', () => {
  it('prefers the fresh summary', () => {
    expect(sessionDescription({ summary: 'Готово.', lastSummary: 'Чинил тесты' })).toBe('Готово.');
  });

  it('falls back to the last one while the session works', () => {
    // Именно этот случай и был виден на плате: у работающей сессии сводки нет,
    // и строка оставалась пустой, хотя сказать ей было что.
    expect(sessionDescription({ summary: '', lastSummary: 'Готовлю бриф' })).toBe('Готовлю бриф');
    expect(sessionDescription({ summary: '   ', lastSummary: 'Готовлю бриф' })).toBe('Готовлю бриф');
  });

  it('returns an empty string when there is nothing to say', () => {
    expect(sessionDescription({ summary: '', lastSummary: '' })).toBe('');
    expect(sessionDescription(null)).toBe('');
    expect(sessionDescription({ summary: 42, lastSummary: 7 })).toBe('');
  });

  it('lets the pending question win over any summary', () => {
    // Сессия на вопросе ничем не закончила, и сводка говорит о прошлом ходе. У
    // shared там висела ссылка на PR — ответ на прошлый вопрос человека, — пока
    // на экране стоял вопрос агента.
    expect(sessionDescription({
      state: 'question',
      question: 'Что делаем дальше',
      summary: 'https://github.com/popstas/obsidian-agent-workspace/pull/3',
    })).toBe('Что делаем дальше');
  });

  it('ignores a question left over from a call that is already answered', () => {
    // Поле стирает хук на tool-done, но состояние `question` приходит и на
    // запрос разрешения — вопрос показывается только пока сессия в нём стоит.
    expect(sessionDescription({
      state: 'review', question: 'Что делаем дальше', summary: 'Готово.',
    })).toBe('Готово.');
    expect(sessionDescription({
      state: 'question', question: '   ', summary: 'Готово.',
    })).toBe('Готово.');
  });
});

describe('lastActivityAt', () => {
  it('prefers the hook over the slot even when the slot is newer', () => {
    // lastSeen тикает каждую секунду, пока окно на экране — это не действие
    // агента. Без этого предпочтения у всех живых сессий справа всегда «now».
    expect(lastActivityAt({ lastSeen: 300 }, { updated: 200 })).toBe(200);
    expect(lastActivityAt({ lastSeen: 100 }, { updated: 200 })).toBe(200);
  });

  it('falls back to the slot when there is no hook data', () => {
    expect(lastActivityAt({ lastSeen: 100 }, null)).toBe(100);
  });

  it('falls back to the hook when the slot has no timestamp', () => {
    expect(lastActivityAt({}, { updated: 100 })).toBe(100);
    expect(lastActivityAt(null, { updated: 100 })).toBe(100);
  });

  it('returns null when nothing is known, so the picker draws no age', () => {
    expect(lastActivityAt({}, null)).toBeNull();
    expect(lastActivityAt({ lastSeen: 0 }, { updated: 0 })).toBeNull();
  });
});

describe('seenSinceUpdate', () => {
  it('counts a focus that came after the agent wrote its state', () => {
    expect(seenSinceUpdate({ focusedAt: 200 }, { updated: 100 })).toBe(true);
  });

  it('counts a focus in the very same second as seen', () => {
    // Both marks are in whole seconds, so an equal pair is a focus that
    // landed after the write, not before it.
    expect(seenSinceUpdate({ focusedAt: 100 }, { updated: 100 })).toBe(true);
  });

  it('does not count a focus from before the state was written', () => {
    // Looked at the window, then the agent finished: that state is unseen.
    expect(seenSinceUpdate({ focusedAt: 100 }, { updated: 200 })).toBe(false);
  });

  it('treats a window that was never focused as unseen', () => {
    expect(seenSinceUpdate({ focusedAt: 0 }, { updated: 100 })).toBe(false);
    expect(seenSinceUpdate({}, { updated: 100 })).toBe(false);
    expect(seenSinceUpdate(null, { updated: 100 })).toBe(false);
  });

  it('returns false when the agent said nothing, because there was nothing to see', () => {
    expect(seenSinceUpdate({ focusedAt: 500 }, null)).toBe(false);
    expect(seenSinceUpdate({ focusedAt: 500 }, { updated: 0 })).toBe(false);
  });
});

describe('normalizeProgress with a PR', () => {
  it('keeps a github pull request url and the branch', () => {
    const out = normalizeProgress({
      state: 'idle', updated: 5,
      branch: 'feat/x', pr_url: 'https://github.com/popstas/ccfzf/pull/3',
    });
    expect(out.branch).toBe('feat/x');
    expect(out.pr_url).toBe('https://github.com/popstas/ccfzf/pull/3');
  });

  it('drops anything that is not a github pull request url', () => {
    // Строку пишет чужой процесс на другой машине, а уходит она в аргумент
    // `start`. Ворота одни — здесь.
    for (const bad of [
      'http://github.com/a/b/pull/1',
      'https://github.com.evil.tld/a/b/pull/1',
      'https://github.com/a/b/issues/1',
      'https://github.com/a/b/pull/1 && calc.exe',
      42,
    ]) {
      expect(normalizeProgress({ state: 'idle', updated: 5, pr_url: bad }).pr_url).toBe('');
    }
  });

  it('drops a payload hidden inside the owner/repo segment, not just after the number', () => {
    // Старая форма `[^/]+` пропускала эти строки целиком: полезная нагрузка
    // сидит внутри сегмента, а не в хвосте после номера, который отсекает
    // якорь `$`. Строка без экранирования уходит в `cmd.exe /c start`.
    for (const bad of [
      'https://github.com/a&whoami/b/pull/1',
      'https://github.com/a/b|whoami/pull/1',
      'https://github.com/a"whoami/b/pull/1',
      'https://github.com/a b/whoami/pull/1',
      'https://github.com/a\nwhoami/b/pull/1',
    ]) {
      expect(normalizeProgress({ state: 'idle', updated: 5, pr_url: bad }).pr_url).toBe('');
    }
  });
});

describe('normalizeChoices', () => {
  // Из `n` и `options` собирается текст для терминала, а `marks` решают, можно
  // ли печатать, поэтому любое нарушение обнуляет поле целиком.
  const MARK = 'придуманнаястрокаответа';
  const good = (over = {}) => ({
    id: 'abc', questions: [{ n: 1, options: ['a', 'b'] }], marks: [MARK], ...over,
  });

  it('верный объект проходит, лишние поля отбрасываются', () => {
    const raw = {
      ...good({ questions: [{ n: 2, options: ['a', 'b', 'c'], text: 'лишнее' }, { n: 99, options: ['a', 'b'] }] }),
      extra: 1,
    };
    expect(normalizeChoices(raw)).toEqual({
      id: 'abc',
      questions: [{ n: 2, options: ['a', 'b', 'c'] }, { n: 99, options: ['a', 'b'] }],
      marks: [MARK],
    });
  });

  it('границы: 60 меток, длина 20 и 40, все 26 букв', () => {
    const az = [...'abcdefghijklmnopqrstuvwxyz'];
    expect(normalizeChoices(good({
      questions: [{ n: 1, options: az }], marks: Array.from({ length: 60 }, () => 'я'.repeat(20)),
    }))?.marks).toHaveLength(60);
    expect(normalizeChoices(good({ marks: ['7'.repeat(40)] }))?.marks).toEqual(['7'.repeat(40)]);
  });

  it('трёхзначные номера проходят, предел 999', () => {
    const questions = [100, 101, 105, 999].map((n) => ({ n, options: ['a', 'b'] }));
    expect(normalizeChoices(good({ questions }))?.questions).toEqual(questions);
  });

  it.each([0, 1000, 1.5, '1', null, undefined, -1])('номер %s — весь choices null', (n) => {
    expect(normalizeChoices(good({ questions: [{ n: 5, options: ['a', 'b'] }, { n, options: ['a', 'b'] }] }))).toBe(null);
  });

  it.each([
    ['один вариант', ['a']],
    ['пропущена буква', ['a', 'c']],
    ['не с a', ['b', 'c']],
    ['управляющий символ', ['a', 'b\r']],
    ['кириллица', ['а', 'б']],
    ['заглавные', ['A', 'B']],
    ['не строки', ['a', 1]],
    ['не массив', 'ab'],
    ['длиннее алфавита', [...'abcdefghijklmnopqrstuvwxyz', '{']],
    ['нет вовсе', undefined],
  ])('варианты: %s — null', (_name, options) => {
    expect(normalizeChoices(good({ questions: [{ n: 1, options }] }))).toBe(null);
  });

  it('повтор номера, пустые вопросы, мусор вместо вопроса — null', () => {
    const q = { n: 1, options: ['a', 'b'] };
    expect(normalizeChoices(good({ questions: [q, q] }))).toBe(null);
    expect(normalizeChoices(good({ questions: [] }))).toBe(null);
    expect(normalizeChoices(good({ questions: {} }))).toBe(null);
    expect(normalizeChoices(good({ questions: [null] }))).toBe(null);
  });

  it.each([[''], [undefined], [7]])('id %s — null', (id) => {
    expect(normalizeChoices(good({ id }))).toBe(null);
  });

  it.each([
    ['пустые', []],
    ['61 штука', Array.from({ length: 61 }, () => MARK)],
    ['19 знаков', ['ж'.repeat(19)]],
    ['41 знак', ['ж'.repeat(41)]],
    ['с пробелом', ['придуманная строка ответа']],
    ['с переводом строки в конце', [`${MARK}\n`]],
    ['одна из двух плохая', [MARK, 'коротко']],
    ['не строка', [123456789012345]],
    ['не массив', MARK],
    ['нет вовсе', undefined],
  ])('метки: %s — null', (_name, marks) => {
    expect(normalizeChoices(good({ marks }))).toBe(null);
  });

  it('не объект — null', () => {
    for (const raw of [null, undefined, 'x', 1, []]) expect(normalizeChoices(raw)).toBe(null);
  });

  it('normalizeProgress: choices проверены, а кривые не портят остальную запись', () => {
    const rec = { state: 'review', updated: 5, summary: 'готово' };
    const bare = normalizeProgress(rec);
    expect(bare.choices).toBe(null);
    expect(normalizeProgress({ ...rec, choices: good() })).toEqual({ ...bare, choices: good() });
    expect(normalizeProgress({ ...rec, choices: good({ id: '' }) })).toEqual(bare);
  });
});

describe('withVendorAgents', () => {
  const NOW = 1_800_000_000;
  const vendors = {
    x1: { vendor: 'codex', agent: { state: 'review', summary: 'Готово', turnAt: NOW - 100, contextPct: 31, updated: NOW - 10 } },
    x2: { vendor: 'codex', agent: { state: 'active', summary: '', turnAt: NOW - 50, contextPct: 5, updated: NOW - 5 } },
    x3: { vendor: 'codex', agent: null },
  };

  it('Codex hook keeps turn identity and dump context without losing questions', () => {
    const hook = normalizeProgress({ state: 'review', source: 'codex-choices', turnId: 'new', updated: NOW, turnAt: NOW, freeQuestion: true });
    const got = withVendorAgents({ x1: hook }, ['x1'], vendors, NOW).x1;
    expect(got).toMatchObject({ source: 'codex-choices', turnId: 'new', state: 'review', contextPct: 31, freeQuestion: true });
  });

  it('Codex hook берёт токены и долю до компакта из дампа, как contextPct', () => {
    const hook = normalizeProgress({ state: 'review', source: 'codex-choices', turnId: 'new', updated: NOW, turnAt: NOW });
    const dump = { x1: { vendor: 'codex', agent: { state: 'review', updated: NOW - 10, contextPct: 31, contextTokens: 174400, compactPct: 50 } } };
    expect(withVendorAgents({ x1: hook }, ['x1'], dump, NOW).x1).toMatchObject({ contextPct: 31, contextTokens: 174400, compactPct: 50 });
    // Дамп старого ccfzf без полей: нули, а не undefined.
    const old = { x1: { vendor: 'codex', agent: { state: 'review', updated: NOW - 10, contextPct: 31 } } };
    expect(withVendorAgents({ x1: hook }, ['x1'], old, NOW).x1).toMatchObject({ contextTokens: 0, compactPct: 0 });
  });

  it('a newer active dump supersedes a stale Codex review and its buttons', () => {
    const hook = normalizeProgress({ state: 'review', source: 'codex-choices', turnId: 'old', updated: NOW - 10, freeQuestion: true });
    const got = withVendorAgents({ x2: hook }, ['x2'], vendors, NOW).x2;
    expect(got).toMatchObject({ state: 'active', contextPct: 5, choices: null, freeQuestion: false });
    expect(got.turnId).not.toBe('old');
  });

  it('an active turn in the same second supersedes review using fractional turnAt', () => {
    const hook = normalizeProgress({ state: 'review', source: 'codex-choices', turnId: 'old', updated: NOW + 0.2 });
    const dump = { x1: { vendor: 'codex', agent: { state: 'active', updated: NOW, turnAt: NOW + 0.8, contextPct: 32 } } };
    expect(withVendorAgents({ x1: hook }, ['x1'], dump, NOW + 1).x1).toMatchObject({ state: 'active', contextPct: 32 });
  });

  it('a newer idle dump (turn_aborted) supersedes a stale codex-choices active hook and keeps humanAt', () => {
    const hook = normalizeProgress({ state: 'active', source: 'codex-choices', updated: NOW - 20, turnAt: NOW - 20, humanAt: NOW - 20 });
    const dump = { x1: { vendor: 'codex', agent: { state: 'idle', summary: '', updated: NOW - 5, contextPct: 18 } } };
    expect(withVendorAgents({ x1: hook }, ['x1'], dump, NOW).x1).toMatchObject({
      state: 'idle',
      humanAt: NOW - 20,
      updated: NOW - 5,
      contextPct: 18,
    });
  });

  it('a newer dump without a recognized state keeps the active codex-choices hook', () => {
    const hook = normalizeProgress({ state: 'active', source: 'codex-choices', updated: NOW - 20, turnAt: NOW - 20 });
    for (const state of [undefined, 'compacting']) {
      const dump = { x1: { vendor: 'codex', agent: { state, updated: NOW - 5, contextPct: 18 } } };
      expect(withVendorAgents({ x1: hook }, ['x1'], dump, NOW).x1).toMatchObject({ state: 'active', contextPct: 18 });
    }
  });

  it('an older idle dump does not supersede a newer codex-choices active hook', () => {
    const hook = normalizeProgress({ state: 'active', source: 'codex-choices', updated: NOW - 5, turnAt: NOW - 5, humanAt: NOW - 5 });
    const dump = { x1: { vendor: 'codex', agent: { state: 'idle', summary: '', updated: NOW - 20, contextPct: 18 } } };
    expect(withVendorAgents({ x1: hook }, ['x1'], dump, NOW).x1).toMatchObject({
      state: 'active',
      humanAt: NOW - 5,
      contextPct: 18,
    });
  });

  it('same-second turn_aborted supersedes codex-choices active hook via fractional mtime and keeps humanAt', () => {
    const hook = normalizeProgress({ state: 'active', source: 'codex-choices', updated: NOW + 0.2, turnAt: NOW + 0.2, humanAt: NOW + 0.2 });
    const dump = { x1: { vendor: 'codex', mtime: NOW + 0.8, agent: { state: 'idle', summary: '', updated: NOW, turnAt: NOW + 0.2, contextPct: 18 } } };
    expect(withVendorAgents({ x1: hook }, ['x1'], dump, NOW + 1).x1).toMatchObject({
      state: 'idle',
      humanAt: NOW + 0.2,
      updated: NOW,
      contextPct: 18,
    });
  });

  it('codex без state.json берёт agent из дампа — как запись хука с тем же состоянием', () => {
    const got = withVendorAgents({}, ['x1'], vendors, NOW);
    expect(got.x1).toEqual(normalizeProgress({
      state: 'review', summary: 'Готово', turnAt: NOW - 100, contextPct: 31, updated: NOW - 10,
    }));
    expect(sessionDescription(got.x1)).toBe('Готово');
  });

  it('state.json есть — дамп не перебивает', () => {
    const hook = normalizeProgress({ state: 'question', updated: NOW, question: 'Да?' });
    expect(withVendorAgents({ x1: hook }, ['x1'], vendors, NOW).x1).toBe(hook);
  });

  it('только запрошенные id; без agent — записи нет; исходный объект не меняется', () => {
    const progress = {};
    const got = withVendorAgents(progress, ['x1', 'x3', 'nope'], vendors, NOW);
    expect(Object.keys(got)).toEqual(['x1']);
    expect(progress).toEqual({});
  });

  it('залипшая active гаснет так же, как у записи хука (settleStale)', () => {
    const old = { x2: { agent: { ...vendors.x2.agent, updated: NOW - 4000 } } };
    expect(withVendorAgents({}, ['x2'], old, NOW).x2.state).toBe('idle');
  });

  it('незнакомое состояние без времени — записи нет', () => {
    expect(withVendorAgents({}, ['q'], { q: { agent: { state: 'thinking' } } }, NOW)).toEqual({});
  });

  it('строки Claude (нет в vendors) не трогаются', () => {
    const claude = { c1: normalizeProgress({ state: 'active', updated: NOW }) };
    expect(withVendorAgents(claude, ['c1', 'c2'], vendors, NOW)).toEqual(claude);
  });

  it('для agy файл хука (.state.json, source: agy) главнее дампа, без хука — запись из дампа', () => {
    const agyVendors = { a1: { vendor: 'agy', agent: { state: 'review', summary: 'из дампа', turnAt: 100, contextPct: 20, updated: NOW } } };
    const hook = { state: 'active', summary: '', source: 'agy', updated: NOW + 2, contextPct: 25 };
    expect(withVendorAgents({ a1: hook }, ['a1'], agyVendors, NOW).a1).toBe(hook);
    expect(withVendorAgents({}, ['a1'], agyVendors, NOW).a1).toMatchObject({ state: 'review', summary: 'из дампа', contextPct: 20 });
  });
});

describe('Codex turn consistency', () => {
  it('cannot answer choices published under another turnId', () => {
    const raw = { state: 'review', source: 'codex-choices', turnId: 'new', choices: {
      id: 'old', questions: [{ n: 1, options: ['a', 'b'] }], marks: ['Придуманныйответпровыборцветакнопки'],
    } };
    expect(canAnswer(normalizeProgress(raw))).toBe(false);
    expect(canAnswer(normalizeProgress({ ...raw, turnId: 'old' }))).toBe(true);
    expect(canAnswer(normalizeProgress({ ...raw, turnId: undefined }))).toBe(false);
  });
});

describe('agy turn consistency', () => {
  const choices = {
    id: 't1',
    questions: [{ n: 1, options: ['a', 'b'] }],
    marks: ['Придуманныйответпровыборцветакнопки'],
  };

  it('normalizeProgress сохраняет source: agy и turnId', () => {
    const got = normalizeProgress({ state: 'review', source: 'agy', turnId: 't1', updated: 100 });
    expect(got).toMatchObject({ source: 'agy', turnId: 't1', state: 'review' });
    expect(normalizeProgress({ state: 'idle', source: 'agy', updated: 100 })).toMatchObject({ source: 'agy', turnId: '' });
  });

  it('canAnswer для agy требует совпадения turnId и choices.id', () => {
    expect(canAnswer(normalizeProgress({ state: 'review', source: 'agy', turnId: 't1', choices }))).toBe(true);
    expect(canAnswer(normalizeProgress({ state: 'review', source: 'agy', turnId: 'other', choices }))).toBe(false);
    expect(canAnswer(normalizeProgress({ state: 'review', source: 'agy', turnId: '', choices }))).toBe(false);
  });

  it('validVendorTurn проверяет согласованность vendor/source и turnId для agy и codex', () => {
    expect(validVendorTurn({ vendor: 'agy', source: 'agy', turnId: 't1', choices })).toBe(true);
    expect(validVendorTurn({ vendor: 'agy', source: 'agy', turnId: '', choices: null })).toBe(true);
    expect(validVendorTurn({ vendor: 'agy', source: 'agy', turnId: 'other', choices })).toBe(false);
    expect(validVendorTurn({ vendor: 'agy', source: 'agy', turnId: '', choices })).toBe(false);
    expect(validVendorTurn({ vendor: 'agy', source: undefined, turnId: '' })).toBe(false);
    expect(validVendorTurn({ vendor: undefined, source: 'agy', turnId: 't1' })).toBe(false);
    expect(validVendorTurn({ vendor: 'codex', source: 'agy', turnId: 't1' })).toBe(false);
    expect(validVendorTurn({ vendor: 'codex', source: 'codex-choices', turnId: 'c1', choices: null })).toBe(true);
    expect(validVendorTurn({ vendor: undefined, source: undefined, choices: null })).toBe(true);
    expect(validVendorTurn({ vendor: 'zzz', source: undefined })).toBe(true);
    expect(validVendorTurn({ vendor: 'zzz', source: 'agy', turnId: 't1' })).toBe(false);
    expect(validVendorTurn({ vendor: undefined, source: 'codex-choices', turnId: 'c1' })).toBe(false);
    expect(validVendorTurn({ vendor: '', source: undefined })).toBe(true);
  });
});

describe('normalizeCodeBlocks', () => {
  it('блоки по порядку; truncated только как флаг', () => {
    expect(normalizeCodeBlocks([{ lang: 'js', text: 'a()' }, { lang: '', text: 'b', truncated: true }]))
      .toEqual([{ lang: 'js', text: 'a()', truncated: false }, { lang: '', text: 'b', truncated: true }]);
    expect(normalizeCodeBlocks([{ text: 'x' }])).toEqual([{ lang: '', text: 'x', truncated: false }]);
  });

  it('не массив или кривой элемент — блоков нет', () => {
    for (const bad of [undefined, null, 'x', {}, 1]) expect(normalizeCodeBlocks(bad)).toEqual([]);
    for (const el of [null, 'x', [], { text: '' }, { text: 1 }, { text: 'a', lang: 1 }, { text: 'a', truncated: 'yes' }]) {
      expect(normalizeCodeBlocks([{ text: 'ok' }, el]), JSON.stringify(el)).toEqual([]);
    }
    expect(normalizeCodeBlocks(Array.from({ length: 11 }, () => ({ text: 'a' })))).toEqual([]);
    expect(normalizeCodeBlocks([{ text: 'a'.repeat(256 * 1024 + 1) }])).toEqual([]);
  });

  it('codeBlocksCommand: строка как есть, иначе пусто', () => {
    expect(normalizeProgress({ state: 'review', updated: 1, codeBlocksCommand: ' /sdd-compact ' }).codeBlocksCommand)
      .toBe('/sdd-compact');
    expect(normalizeProgress({ state: 'review', updated: 1, codeBlocksCommand: 5 }).codeBlocksCommand).toBe('');
  });

  it('normalizeProgress проводит поле', () => {
    expect(normalizeProgress({ state: 'review', updated: 1, codeBlocks: [{ lang: 'md', text: 'x' }] }).codeBlocks)
      .toEqual([{ lang: 'md', text: 'x', truncated: false }]);
  });
});

describe('withDumpContext — контекст Claude из дампа поверх state.json', () => {
  const hook = () => normalizeProgress({
    state: 'idle', updated: 100, loudAt: 90, summary: 'Готово', contextPct: 25, contextTokens: 245270, compactPct: 61,
  });

  it('число больше нуля перекрывает файл хука, остальное — из файла', () => {
    const out = withDumpContext({ s: hook() }, ['s'], {
      s: { contextPct: 8, contextTokens: 84520, compactPct: 21, compactAt: 200 },
    });
    expect(out.s).toEqual({ ...hook(), contextPct: 8, contextTokens: 84520, compactPct: 21, compactAt: 200 });
  });

  it('ноль или нет поля — не перекрывает, по каждому полю отдельно', () => {
    const out = withDumpContext({ s: hook(), t: hook() }, ['s', 't'], {
      s: { contextPct: 0, contextTokens: 0, compactPct: 0, compactAt: 0 },
      t: { contextPct: 12 },
    });
    expect(out.s).toEqual(hook());
    expect(out.t).toEqual({ ...hook(), contextPct: 12 });
  });

  it('мусор из дампа не перекрывает, дробные токены обрезаются', () => {
    const out = withDumpContext({ s: hook() }, ['s'], {
      s: { contextPct: 'нет', contextTokens: 84520.7, compactPct: 140, compactAt: 'вчера' },
    });
    expect(out.s).toEqual({ ...hook(), contextTokens: 84520 });
  });

  it('без записи хука запись не заводится, исходные объекты не меняются', () => {
    const progress = { s: hook() };
    const out = withDumpContext(progress, ['s', 'x'], { s: { contextPct: 8 }, x: { contextPct: 9 } });
    expect(out).not.toHaveProperty('x');
    expect(progress.s.contextPct).toBe(25);
  });
});
