import { describe, it, expect } from 'vitest';
import { slotSvg, textW, markFor, modelLetter, MARK_ASKS, MARK_DEPLOY, MARK_DEPLOY_STAND, BG, BG_CHILDREN, BG_CACHE } from './render.js';

// Захват рабочей машины: малиновая метка.
const HELD = [{ target: 'nb:windows11-manager' }];

const slot = (over = {}) => ({
  slot: 1,
  title: 'ccfzf picker',
  cwd: '/home/popstas/projects/js/ccfzf-picker',
  status: 'active',
  contextPct: 42,
  ...over,
});

/** Строки имени сессии: подпись проекта стоит на y="20" и в счёт не идёт. */
const titleLines = (svg) => [...svg.matchAll(/<text x="8" y="(\d+)"[^>]*font-size="(\d+)"[^>]*>([^<]*)</g)]
  .filter((m) => m[1] !== '20')
  .map((m) => ({ size: Number(m[2]), text: m[3] }));

describe('slotSvg', () => {
  it('размер вшит в документ: кнопка ровно 128 на 128', () => {
    // Плагин ужимает всё, что больше, канвасом; наш SVG приходит готовым и
    // мимо ресайза — размер обязан стоять в самой картинке.
    const svg = slotSvg(slot());
    // Сверяется корень: фоновый `<rect width="128" height="128">` вшит
    // литералом и совпал бы с любой проверкой по всему документу.
    expect(svg).toMatch(/^<svg [^>]*\bwidth="128" height="128"/);
    expect(svg).toContain('viewBox="0 0 128 128"');
  });

  it('фон красится состоянием — по цвету на каждое', () => {
    const bg = (status) => slotSvg(slot({ status })).match(/<rect[^>]*fill="(#[0-9a-f]{6})"/)[1];
    expect(bg('active')).toBe('#2e7d32');
    expect(bg('question')).toBe('#7e6d1c');
    expect(bg('review')).toBe('#b06a35');
    expect(bg('idle')).toBe('#3a3a3e');
    expect(bg('closed')).toBe('#26262a');
    expect(bg('empty')).toBe('#141416');
  });

  it('работающие потомки меняют только серый фон', () => {
    const bg = (over) => slotSvg(slot(over)).match(/<rect[^>]*fill="(#[0-9a-f]{6})"/)[1];
    expect(bg({ status: 'idle', childrenActive: true })).toBe('#0b7a75');
    expect(bg({ status: 'idle', childrenActive: false })).toBe('#3a3a3e');
    for (const status of ['active', 'question', 'review', 'closed', 'empty']) {
      expect(bg({ status, childrenActive: true }), status).toBe(bg({ status }));
    }
  });

  it('работающие потомки меняют фон, а не остальную картинку', () => {
    const idle = { status: 'idle', contextPct: 42, shell: true };
    const busy = slotSvg(slot({ ...idle, childrenActive: true }));
    expect(busy).toContain('#0b7a75');
    expect(busy.replace('#0b7a75', '#3a3a3e')).toBe(slotSvg(slot(idle)));
  });

  it('статуса children нет: такой слот рисуется как пустой', () => {
    expect(slotSvg(slot({ status: 'children', childrenActive: true }))).toBe(slotSvg(slot({ status: 'empty' })));
  });

  it('на кнопке всё, ради чего в неё смотрят: проект, имя, кольцо контекста', () => {
    const svg = slotSvg(slot());
    expect(svg).toContain('ccfzf-picker');
    expect(titleLines(svg).map((l) => l.text).join(' ')).toBe('ccfzf picker');
    expect(svg).toContain('<path d="M 109 7 A 9 9');
  });

  it('знака состояния на кнопке нет: состояние несёт цвет фона', () => {
    // Знак съедал угол, который теперь занят кольцом, а сказать сверх цвета ему
    // было нечего: цвет виден с двух метров, знак кегля 16 — нет.
    for (const status of ['active', 'question', 'review', 'idle', 'closed']) {
      const svg = slotSvg(slot({ status, title: 'x' }));
      expect(svg).not.toContain('text-anchor="end"');
      expect(titleLines(svg).map((l) => l.text)).toEqual(['x']);
    }
  });

  it('амперсанд в имени экранируется, а не ломает документ', () => {
    // Имя приходит от человека и от агента. Один сырой `&` — и StreamDock не
    // разберёт картинку вовсе: кнопка погаснет молча.
    const svg = slotSvg(slot({ title: 'a & b <c>' }));
    expect(svg).toContain('&amp;');
    expect(svg).not.toMatch(/[^&]& /);
    expect(svg).toContain('&lt;c&gt;');
  });

  it('ширина знака взята у настоящей Segoe UI, а не усреднена', () => {
    // Полосы таблицы измерены по segoeui.ttf с целевой машины (advance /
    // unitsPerEm). Проверяются края разброса: узкая `i`, широкая `M` и
    // кириллическая `Щ` — плоское среднее переврало бы каждую в полтора раза.
    expect(textW('i', 100)).toBeCloseTo(29);
    expect(textW('M', 100)).toBeCloseTo(102);
    expect(textW('Щ', 100)).toBeCloseTo(102);
    expect(textW('o', 100)).toBeCloseTo(61);
    // Незнакомый знак не обваливает счёт в ноль: у него своя доля.
    expect(textW('\u2603', 100)).toBeGreaterThan(0);
  });

  it('кегль имени подбирается под ширину: короткое имя крупнее длинного', () => {
    // Ради этого правила всё и затевалось: при вшитом кегле `smi-parser`
    // занимал две трети ширины кнопки, а её читают с расстояния руки.
    const size = (title) => titleLines(slotSvg(slot({ title })))[0].size;
    expect(size('smi')).toBeGreaterThan(size('smi-dashboards'));
    expect(size('smi-dashboards')).toBeGreaterThan(size('smi-dashboards-and-more'));
    expect(size('smi-dashboards')).toBeGreaterThan(15); // прежний вшитый кегль
  });

  it('кегль берётся наибольший из влезающих, а не первый попавшийся', () => {
    // Иначе правило выродилось бы в «чуть крупнее прежнего»: подбор обязан
    // упираться либо в ширину кнопки, либо в потолок кегля.
    for (const title of ['fs-agent', 'dashboards', 'Monitoring', 'мышь']) {
      const line = titleLines(slotSvg(slot({ title })))[0];
      expect(line.text).toBe(title);
      expect(textW(title, line.size + 1) > 112 || line.size === 26).toBe(true);
    }
  });

  it('имя через дефис уходит на вторую строку ради крупного кегля', () => {
    // Имена сессий пишутся через дефис, пробелов в них нет. Одной строкой
    // `picker-latency` получает 17px, двумя — 26. Разделитель остаётся в конце
    // строки: по нему видно, что имя продолжается.
    expect(titleLines(slotSvg(slot({ title: 'picker-latency' })))).toEqual([
      { size: 26, text: 'picker-' },
      { size: 26, text: 'latency' },
    ]);
  });

  it('имя, которое и одной строкой крупное, не переносится', () => {
    expect(titleLines(slotSvg(slot({ title: 'fs-agent' })))).toEqual([{ size: 26, text: 'fs-agent' }]);
  });

  it('длинные имена сессий видны целиком, без многоточия и потерянных знаков', () => {
    // Раньше имя через дефис было одним словом: переносить его было негде, и
    // каждое из этих имён обрезалось кеглем 13.
    for (const title of [
      'billing-reports-handover',
      'analytics-half-year',
      'some_user-tg-2026-11-30',
      'verify-api-upload-limits',
      'feat/dock-hide-options',
    ]) {
      const lines = titleLines(slotSvg(slot({ title })));
      expect(lines.map((l) => l.text).join('')).toBe(title);
      for (const line of lines.slice(0, -1)) expect(line.text).toMatch(/[-_/]$/);
      expect(lines[0].size).toBeGreaterThanOrEqual(20);
      for (const line of lines) expect(textW(line.text, line.size)).toBeLessThanOrEqual(112);
    }
  });

  it('третья строка появляется, только когда с ней кегль крупнее', () => {
    // Двумя строками это имя получает 15px, тремя — 25.
    expect(titleLines(slotSvg(slot({ title: 'billing-reports-handover' })))).toEqual([
      { size: 25, text: 'billing-' },
      { size: 25, text: 'reports-' },
      { size: 25, text: 'handover' },
    ]);
    // Здесь кегль держит самое длинное слово, третья строка его не увеличит.
    expect(titleLines(slotSvg(slot({ title: 'analytics-half-year' }))).map((l) => l.text))
      .toEqual(['analytics-', 'half-year']);
  });

  it('имя начинается сразу под проектом, сколько бы строк в нём ни было', () => {
    // По центру полосы над коротким именем оставалась пустая строка.
    for (const [title, count] of [['home', 1], ['picker-latency', 2], ['billing-reports-handover', 3]]) {
      const svg = slotSvg(slot({ title }));
      const rows = [...svg.matchAll(/<text x="8" y="(?!20")(\d+)"[^>]*font-size="(\d+)"/g)]
        .map((m) => ({ y: Number(m[1]), size: Number(m[2]) }));
      expect(rows.length).toBe(count);
      // Заглавная у Segoe UI — 0.7 кегля, хвосты букв — до четверти.
      const top = rows[0].y - rows[0].size * 0.7;
      expect(top).toBeGreaterThanOrEqual(28);
      expect(top).toBeLessThanOrEqual(32);
      expect(rows.at(-1).y + rows.at(-1).size * 0.25).toBeLessThanOrEqual(120);
    }
  });

  it('разделитель в начале имени от самого имени не отрывается', () => {
    // Иначе первой строкой стоял бы один дефис, а имя всё равно осталось бы
    // прежней длины.
    const lines = titleLines(slotSvg(slot({ title: '--dangerously' })));
    expect(lines.map((l) => l.text).join('')).toBe('--dangerously');
    expect(lines[0].text).not.toBe('--');
  });

  it('имя, которое не делится по разделителям, рвётся внутри слова, а не обрезается', () => {
    for (const title of ['суперпупердлинноеимясессии', 'internationalization-configuration']) {
      const lines = titleLines(slotSvg(slot({ title })));
      expect(lines.length).toBeGreaterThan(1);
      expect(lines.map((l) => l.text).join('')).toBe(title);
      for (const line of lines) expect(textW(line.text, line.size)).toBeLessThanOrEqual(112);
    }
  });

  it('разрыв внутри слова не делит эмодзи пополам', () => {
    const title = '🚀'.repeat(20);
    const lines = titleLines(slotSvg(slot({ title })));
    for (const line of lines) expect(line.text.isWellFormed()).toBe(true);
  });

  it('хвост -head на кнопке не показывается: место дороже', () => {
    const text = (title) => titleLines(slotSvg(slot({ title }))).map((l) => l.text).join('');
    expect(text('fs-agent-head')).toBe('fs-agent');
    expect(text('streamdock-port-head')).toBe('streamdock-port');
    // Только хвост: в середине имени это часть названия, а имя из одного
    // `-head` стало бы пустой кнопкой.
    expect(text('fix-head-badge')).toBe('fix-head-badge');
    expect(text('ahead')).toBe('ahead');
    expect(text('head')).toBe('head');
    expect(text('-head')).toBe('-head');
  });

  it('имя, которому мало и трёх строк, обрезается, а не вылезает за кнопку', () => {
    const lines = titleLines(slotSvg(slot({ title: 'очень длинное имя сессии которое никуда не влезает целиком' })));
    expect(lines.length).toBe(3);
    // 128 минус поля по 8 с каждой стороны: то самое место, за которое строке
    // выходить нельзя.
    for (const line of lines) expect(textW(line.text, line.size)).toBeLessThanOrEqual(112);
    expect(lines[2].text).toContain('...'); // три точки, а не «…»: только ASCII
  });

  it('кольцо стоит в правом верхнем углу и не задевает ни проект, ни имя', () => {
    const svg = slotSvg(slot({ cwd: '/srv/очень-длинное-имя-проекта', title: 'billing-reports-handover' }));
    // Край — у тёмного круга: он на пиксель шире дуги.
    const [cx, cy, outer] = svg.match(/<circle cx="(\d+)" cy="(\d+)" r="(\d+)" fill="#18181a"/)
      .slice(1).map(Number);
    expect(cx + outer - 1).toBe(120); // у дуги то же поле в 8, что у текста
    expect(cy - outer).toBeGreaterThanOrEqual(4);
    expect(outer).toBeLessThan(17); // прежний размер

    const [, size, project] = svg.match(/y="20"[^>]*font-size="(\d+)"[^>]*>([^<]*)</);
    expect(project).toMatch(/\.\.\.$/);
    expect(8 + textW(project, Number(size))).toBeLessThanOrEqual(cx - outer - 4);

    // Верх первой строки имени: заглавная у Segoe UI — 0.7 кегля.
    const [, y, titleSize] = svg.match(/<text x="8" y="(?!20")(\d+)"[^>]*font-size="(\d+)"/);
    expect(Number(y) - Number(titleSize) * 0.7).toBeGreaterThanOrEqual(cy + outer);
  });

  it('пустой слот несёт свой номер: видно, что кнопка настроена, а сессии нет', () => {
    const svg = slotSvg({ slot: 4, status: 'empty', title: '', cwd: '', contextPct: 0 });
    expect(svg).toContain('#141416');
    expect(svg).toContain('>4<');
  });

  it('контекст — доля кольца: ноль, половина, полный круг', () => {
    // Дорожка рисуется всегда: пустое место на её месте читалось бы как
    // сломанная кнопка. Перехват статуслайна стоит не у всех.
    const track = '<circle cx="109" cy="16" r="12" fill="#18181a"/>';
    const zero = slotSvg(slot({ contextPct: 0 }));
    expect(zero).toContain(track);
    expect(zero).not.toContain('<path');

    // Флаг большой дуги переключается ровно на половине.
    expect(slotSvg(slot({ contextPct: 50 }))).toContain('A 9 9 0 0 1 109 25');
    expect(slotSvg(slot({ contextPct: 60 }))).toMatch(/A 9 9 0 1 1/);

    // Полный круг дугой вырождается в точку, поэтому рисуется кругом.
    const full = slotSvg(slot({ contextPct: 100 }));
    expect(full).not.toContain('<path');
    expect(full).toContain('<circle cx="109" cy="16" r="9" fill="none" stroke="#db6d28" stroke-width="4"/>');
  });

  it('дуга по compactPct, а без него по contextPct', () => {
    // Слот с долей до автокомпакта рисует ту же дугу, что старый слот с тем же процентом.
    expect(slotSvg(slot({ contextPct: 25, compactPct: 61 }))).toMatch(/<path[^>]*A 9 9 0 1 1[^>]*\/>/);
    const arc = (over) => slotSvg(slot(over)).match(/<path d="([^"]+)"/)[1];
    expect(arc({ contextPct: 25, compactPct: 61 })).toBe(arc({ contextPct: 61 }));
    expect(arc({ contextPct: 61, compactPct: 0 })).toBe(arc({ contextPct: 61 }));
    expect(arc({ contextPct: 61, compactPct: undefined })).toBe(arc({ contextPct: 61 }));
    // Кольцо не пустое от одних токенов: без долей оно остаётся дорожкой.
    expect(slotSvg(slot({ contextPct: 0, compactPct: 0, contextTokens: 243000 }))).not.toContain('<path');
  });

  describe('цвет кольца — ступени и цвета пикера', () => {
    const color = (contextPct, contextLevels) => (
      slotSvg(slot({ contextPct }), { contextLevels }).match(/ stroke="(#[0-9a-f]{6})"/)[1]);
    const [GRAY, WHITE, YELLOW, ORANGE] = ['#7d838c', '#e6e6e6', '#dfd94f', '#db6d28'];

    it('умолчания в процентах 15/20/30, порог входит в ступень', () => {
      expect([1, 14, 15, 19, 20, 29, 30, 100].map((pct) => color(pct)))
        .toEqual([GRAY, GRAY, WHITE, WHITE, YELLOW, YELLOW, ORANGE, ORANGE]);
    });

    it('есть токены — цвет по ним, а не по проценту; пороги 150/200/300k', () => {
      const byTokens = (contextTokens, over = {}, levels) => (
        slotSvg(slot({ contextPct: 5, contextTokens, ...over }), levels)
          .match(/ stroke="(#[0-9a-f]{6})"/)[1]);
      expect([100, 149999, 150000, 199999, 200000, 299999, 300000, 900000].map((t) => byTokens(t)))
        .toEqual([GRAY, GRAY, WHITE, WHITE, YELLOW, YELLOW, ORANGE, ORANGE]);
      // Проценты при токенах не мешают: 90% от окна на 100k токенов — серое.
      expect(byTokens(100000, { contextPct: 90 })).toBe(GRAY);
      // Свои пороги в тысячах; ноль выключает ступень.
      expect(byTokens(120000, {}, { contextTokenLevels: { bright: 50, warn: 100, hot: 0 } })).toBe(YELLOW);
      expect(byTokens(900000, {}, { contextTokenLevels: { bright: 50, warn: 100, hot: 0 } })).toBe(YELLOW);
    });

    it('токенов нет (старый ccfzf, мусор) — цвет по contextPct и contextLevels', () => {
      for (const contextTokens of [undefined, 0, -5, null, '9', NaN]) {
        const c = slotSvg(slot({ contextPct: 20, contextTokens })).match(/ stroke="(#[0-9a-f]{6})"/)[1];
        expect(c, String(contextTokens)).toBe(YELLOW);
      }
    });

    it('свои пороги, ноль выключает ступень', () => {
      expect([49, 50, 60, 70].map((pct) => color(pct, { bright: 50, warn: 60, hot: 70 })))
        .toEqual([GRAY, WHITE, YELLOW, ORANGE]);
      expect([10, 35, 90].map((pct) => color(pct, { bright: 0, warn: 30, hot: 0 })))
        .toEqual([GRAY, YELLOW, YELLOW]);
    });
  });

  describe('метка в кольце', () => {
    const mark = (over) => slotSvg(slot(over))
      .match(/<circle cx="109" cy="16" r="6" fill="(#[0-9a-f]{6})"\/><text x="109" y="([\d.]+)" ([^>]*)>([^<]*)<\/text>/);

    it('вопросы — «?», выкатка — «↑», фоновая команда — «>»', () => {
      expect(mark({})).toBe(null);
      expect(mark({ asks: true })[4]).toBe('?');
      expect(MARK_DEPLOY.text).toBe('↑');
      expect(mark({ deploy: HELD })[4]).toBe('↑'); // UTF-8 как есть, без сущности
      expect(mark({ shell: true })[4]).toBe('&gt;'); // сырой `>` в картинку не попадает
    });

    it('только стенды — янтарный круг, есть другая машина — малиновый', () => {
      const color = (...targets) => mark({ deploy: targets.map((target) => ({ target })) })[1];
      expect(color('minipc:ccfzf-picker')).toBe('#a16207');
      expect(color('minipc:ccfzf-picker', 'popstas-pc:windows11-manager')).toBe('#a16207');
      for (const other of ['nb:ccfzf-picker', 'mac:ccfzf-picker', 'server:ccfzf', 'minipc2:x']) {
        expect(color(other)).toBe('#c2185b');
        expect(color('minipc:ccfzf-picker', other)).toBe('#c2185b');
      }
      expect(markFor({ deploy: [{ target: 'minipc:x' }] })).toBe(MARK_DEPLOY_STAND);
      expect(mark({ deploy: [] })).toBe(null);
    });

    it('метка одна: вопрос важнее выкатки, выкатка важнее фоновой команды', () => {
      expect(slotSvg(slot({ asks: true, shell: true }))).toBe(slotSvg(slot({ asks: true })));
      expect(slotSvg(slot({ asks: true, deploy: HELD }))).toBe(slotSvg(slot({ asks: true })));
      expect(slotSvg(slot({ deploy: HELD, shell: true }))).toBe(slotSvg(slot({ deploy: HELD })));
      expect(slotSvg(slot({ asks: true, deploy: HELD, shell: true }))).toBe(slotSvg(slot({ asks: true })));
      expect(markFor({ asks: true, deploy: HELD, shell: true })).toBe(MARK_ASKS);
      expect(markFor({ deploy: HELD, shell: true })).toBe(MARK_DEPLOY);
      expect(markFor({})).toBe(null);
    });

    it('«↑» обведён белым, чтобы ножка была как штрих «?»; у «?» и «>» обводки нет', () => {
      expect(mark({ deploy: HELD })[3])
        .toContain('stroke="#ffffff" stroke-width="1.2" stroke-linejoin="round" paint-order="stroke"');
      for (const over of [{ asks: true }, { shell: true }]) expect(mark(over)[3]).not.toContain('stroke');
      // Ножка Segoe UI Bold — 1.04 при кегле 16, дальняя точка — 5.44; обводка
      // добавляет по половине ширины с каждой стороны, круг — 6 (0.04 за краем не
      // видно), дуга начинается с 7.
      expect(1.04 + MARK_DEPLOY.stroke).toBeGreaterThan(2);
      expect(5.44 + MARK_DEPLOY.stroke / 2).toBeLessThan(6.1);
    });

    it('без захвата выкатки ни малинового круга, ни «↑»', () => {
      for (const over of [{}, { asks: true }, { shell: true }]) {
        const svg = slotSvg(slot(over));
        expect(svg).not.toContain('#c2185b');
        expect(svg).not.toContain('↑');
      }
    });

    it('белая на круге внутри кольца: вопросы — на оранжевом, выкатка — на малиновом, фоновая команда — на голубом', () => {
      for (const [over, color] of [[{ asks: true }, '#c2570c'], [{ deploy: HELD }, '#c2185b'], [{ shell: true }, '#0e7f9c']]) {
        expect(mark(over)[1]).toBe(color);
        expect(mark(over)[3]).toContain('fill="#ffffff"');
      }
    });

    it('жирным того же шрифта, по центру кольца и не касается его', () => {
      // Габариты знаков в долях кегля — из segoeuib.ttf (жирный): низ, верх и половина ширины.
      const GLYPHS = [
        [{ asks: true }, 16, -0.0112, 0.7119, 0.1995],
        [{ deploy: HELD }, 16, -0.0059, 0.6709, 0.1628],
        [{ shell: true }, 16, 0.0371, 0.541, 0.2285],
      ];
      for (const [over, fontSize, bottom, top, halfW] of GLYPHS) {
        const [, , y, attrs] = mark(over);
        expect(attrs).toContain('text-anchor="middle"');
        expect(attrs).toContain(`font-family="'Segoe UI', Roboto, sans-serif"`);
        expect(attrs).toContain(`font-size="${fontSize}" font-weight="bold"`);
        const size = Number(attrs.match(/font-size="(\d+)"/)[1]);
        expect(Math.abs(Number(y) - ((top + bottom) / 2) * size - 16)).toBeLessThan(0.1);
        // Внутренний радиус кольца — 7; берётся угол габарита, он дальше самого знака.
        expect(Math.hypot(halfW * size, ((top - bottom) / 2) * size)).toBeLessThan(6.7);
      }
    });

    it('на любом фоне и при любом кольце добавляет только себя', () => {
      for (const status of ['active', 'question', 'review', 'idle', 'closed']) {
        for (const contextPct of [0, 50, 100]) {
          for (const over of [{ asks: true }, { deploy: HELD }, { shell: true }]) {
            const base = { status, contextPct };
            expect(slotSvg(slot({ ...base, ...over })).replace(mark({ ...base, ...over })[0], ''))
              .toBe(slotSvg(slot(base)));
          }
        }
      }
    });

    it('у пустого слота метки нет', () => {
      expect(mark({ status: 'empty', asks: true, deploy: HELD, shell: true })).toBe(null);
    });
  });
});

describe('modelLetter', () => {
  const kid = { headId: 'h', leaf: true, agentModelFamily: 'sonnet' };

  it('ребёнок head без своих детей с modelFamily — первая буква заглавной', () => {
    expect(modelLetter(kid)).toBe('S');
    expect(modelLetter({ ...kid, agentModelFamily: 'opus' })).toBe('O');
    expect(modelLetter({ ...kid, agentModelFamily: 'haiku' })).toBe('H');
    expect(modelLetter({ ...kid, agentModelFamily: 'fable' })).toBe('F');
    // Незнакомое слово — его первая буква.
    expect(modelLetter({ ...kid, agentModelFamily: 'mythos' })).toBe('M');
  });

  it('head (есть дети), самостоятельная сессия, без modelFamily, старый дамп — пусто', () => {
    expect(modelLetter({ ...kid, leaf: false })).toBe('');
    expect(modelLetter({ ...kid, headId: null })).toBe('');
    expect(modelLetter({ ...kid, agentModelFamily: '' })).toBe('');
    expect(modelLetter({ ...kid, agentModelFamily: undefined })).toBe('');
    expect(modelLetter({ headId: 'h', agentModelFamily: 'opus' })).toBe('');
    expect(modelLetter(undefined)).toBe('');
  });
});

describe('slotSvg: буква модели', () => {
  // Нижний край строки имени: база + выносные (0.22 кегля). Буква: правее
  // MODEL_X - ширина - 3, ниже 121 - заглавная 0.7*15 - 3.
  const overlaps = (svg, letter) => {
    const left = 120 - textW(letter, 15) - 3;
    const top = 121 - 0.7 * 15 - 3;
    return [...svg.matchAll(/<text x="8" y="(\d+)"[^>]*font-size="(\d+)"[^>]*>([^<]*)</g)]
      .filter((m) => m[1] !== '20')
      .some(([, y, size, text]) => Number(y) + 0.22 * Number(size) > top && 8 + textW(text, Number(size)) > left);
  };

  it('буква в правом нижнем углу, полупрозрачная, тем же шрифтом', () => {
    const svg = slotSvg(slot({ model: 'O' }));
    expect(svg).toContain(`<text x="120" y="121" text-anchor="end" font-family="'Segoe UI', Roboto, sans-serif" font-size="15" fill="#ffffff" fill-opacity="0.55">O</text>`);
  });

  it('без буквы картинка байт-в-байт прежняя', () => {
    expect(slotSvg(slot({ model: '' }))).toBe(slotSvg(slot()));
    expect(slotSvg(slot({ title: 'MMMM MMMM MMMM', model: '' }))).toBe(slotSvg(slot({ title: 'MMMM MMMM MMMM' })));
  });

  it('буква экранируется', () => {
    expect(slotSvg(slot({ model: '<' }))).toContain('>&lt;</text>');
  });

  it('длинная последняя строка у угла — кегль имени на ступень меньше, наезда нет', () => {
    const title = 'MMMM MMMM MMMM';
    const plain = slotSvg(slot({ title }));
    const marked = slotSvg(slot({ title, model: 'S' }));
    expect(overlaps(plain, 'S')).toBe(true);
    expect(overlaps(marked, 'S')).toBe(false);
    expect(titleLines(marked).map((l) => l.text)).toEqual(['MMMM', 'MMMM', 'MMMM']);
    expect(titleLines(marked)[0].size).toBeLessThan(titleLines(plain)[0].size);
  });

  it('имя до угла не дотянулось — кегль прежний', () => {
    for (const title of ['kid', 'wwwww wwwww wwwww', 'windows11-manager-exec-model']) {
      expect(titleLines(slotSvg(slot({ title, model: 'S' }))), title).toEqual(titleLines(slotSvg(slot({ title }))));
    }
  });
});

describe('остывающий кеш', () => {
  it('красит всю кнопку поверх question, review, idle и цвета потомков', () => {
    for (const status of ['question', 'review', 'idle']) {
      expect(slotSvg(slot({ status, cacheRed: true })), status).toContain(`fill="${BG_CACHE}"`);
    }
    const waiting = slotSvg(slot({ status: 'idle', childrenActive: true, cacheRed: true }));
    expect(waiting).toContain(`fill="${BG_CACHE}"`);
    expect(waiting).not.toContain(BG_CHILDREN);
  });

  it('без признака цвет прежний, пустая кнопка не краснеет', () => {
    expect(slotSvg(slot({ status: 'idle' }))).not.toContain(BG_CACHE);
    expect(slotSvg({ slot: 2, status: 'empty', cacheRed: true })).not.toContain(BG_CACHE);
  });

  it('цвет свой и строчный hex', () => {
    expect(BG_CACHE).toMatch(/^#[0-9a-f]{6}$/);
    expect([...Object.values(BG), BG_CHILDREN, MARK_DEPLOY.color]).not.toContain(BG_CACHE);
  });
});
