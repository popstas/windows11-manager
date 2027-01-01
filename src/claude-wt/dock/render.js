/**
 * Картинка слота для физической кнопки StreamDock. Чистая, без I/O.
 *
 * SVG, а не растр: рендер картинки на сервере — это шрифт в зависимостях, а
 * `setImage` у плагина и без того кормится SVG-data-URI (`httpButton` так
 * рисует свои кнопки уже сейчас).
 */
import { basenameOfCwd } from '../project-helpers.js';

// Цвет несёт состояние целиком: кнопку видно с двух метров, а текст на ней —
// нет. Оттенки приглушены нарочно — пять горящих кнопок рядом не должны
// сливаться в одно пятно. Отдельного знака состояния на кнопке нет: цвет уже
// сказал всё, а угол дороже — он ушёл под кольцо контекста. Метка внутри
// кольца (`ringMark`: `?` вопрос, `↑` выкатка, `>` фоновая команда) — не
// состояние, цвет фона о ней не говорит.
//
// Строчными: тесты обоих рендеров узнают фон по `#[0-9a-f]{6}`.
const BG = {
  active: '#2e7d32',
  question: '#7e6d1c',
  review: '#b06a35',
  idle: '#3a3a3e',
  closed: '#26262a',
  empty: '#141416',
};

// Исключение из правила выше: этот цвет говорит о потомках, а не о самой
// сессии. Ей самой делать нечего, а кто-то из её потомков работает. Не ключ
// `BG` нарочно: по ключам `slotSvg` узнаёт, какие статусы существуют. Контраст
// с белым текстом 5.18, у `active` — 5.13.
const BG_CHILDREN = '#0b7a75';

// Второе исключение: кеш промпта сессии скоро остынет (`cacheRed`,
// cache-red-helpers.js). Перекрывает и цвет статуса, и цвет потомков. Не ключ
// `BG` по той же причине. Контраст с белым текстом 5.62.
const BG_CACHE = '#c62828';

const FONT = "'Segoe UI', Roboto, sans-serif";

// Ширина знака в долях кегля. Измерено по самой `segoeui.ttf` с целевой машины
// (advance / unitsPerEm) и разложено по полосам: в полосе стоит наибольшая из
// измеренных ширин, поэтому оценка никогда не занижена, а промах внутри полосы
// не больше 0.09 кегля.
//
// Плоские «0.55 на любой знак» стояли здесь до того и врали в полтора раза:
// `picker-latency` из одних узких букв получал кегль 14 вместо 17, а `Ш` и `щ`
// в кириллическом имени вылезли бы за кнопку.
const CHAR_EM = [
  [",.:;'|ijlI` !", 0.29],
  ['()[]{}ftr', 0.35],
  ['J\\г/"-т_*', 0.42],
  ['sз?zxхcсэLГvyуFkк', 0.5],
  ['яьEЕЁaаeеёTТлвS$0123456789З', 0.55],
  ['дYPРчhnuУZБBВЬнпбKКийoоbpрdgqXХ#ЯъRц', 0.61],
  ['ЭCСVAАЧЛ+<=>^~GфUД', 0.7],
  ['DмЪыHНПwФЦжNИЙOQО', 0.76],
  ['Ыш&ю%щmЖ', 0.87],
  ['MМWШ@ЩЮ', 1.02],
];

const EM = new Map();
for (const [chars, em] of CHAR_EM) for (const ch of chars) EM.set(ch, em);

// Незнакомый знак считается по самой населённой полосе. Латиница и кириллица
// в таблице есть целиком; сюда попадают эмодзи и прочие алфавиты, у которых
// своя ширина всё равно неизвестна.
const EM_DEFAULT = 0.61;

/** Ширина строки в пикселях при данном кегле. */
function textW(text, size) {
  let em = 0;
  for (const ch of String(text ?? '')) em += EM.get(ch) ?? EM_DEFAULT;
  return em * size;
}

const PAD = 8;
const TEXT_W = 128 - PAD * 2;

// Кегль имени не фиксирован: `smi-parser` при вшитых 15px занимал две трети
// ширины, а кнопка — это две секунды взгляда с расстояния вытянутой руки.
// Кегль подбирается под самое имя, сверху вниз, и берётся первый, при котором
// имя влезает целиком, без многоточия.
const TITLE_MAX = 26;
const TITLE_MIN = 13;
const TITLE_LINES = 3;
const LINE_RATIO = 1.22;

// Полоса под имя: сверху её держат подпись проекта и кольцо контекста, снизу —
// только поле кнопки.
const TITLE_TOP = 28;
const TITLE_BOTTOM = 128 - PAD;

const PROJECT_SIZE = 12;

// Кольцо контекста: заполненная доля вместо числа. Процент цифрами читался
// только вблизи, а долю кольца видно оттуда же, откуда и цвет.
//
// Дуга рисуется <path>-ом с явными координатами, а не stroke-dasharray с
// rotate: рисует картинку чужая программа, и чем меньше она обязана уметь, тем
// вернее кнопка не погаснет. Цвета сплошные, без прозрачности, по тому же
// доводу.
//
// Под кольцом тёмный круг: он и дорожка, и обводка, выступает за дугу на
// пиксель. Прямо на фоне кнопки цвета пикера теряются: на review у серой дуги
// контраст 1.11, у оранжевой 1.3. На круге — от 4.6.
//
// Стоит в правом верхнем углу, на строке проекта: внизу оно отнимало высоту у
// имени, а имя на кнопке главное.
const RING_R = 9;
const RING_W = 4;
const RING_OUTER = RING_R + RING_W / 2;
const RING_CX = 128 - PAD - RING_OUTER;
const RING_CY = 16;
const RING_DISC = '#18181a';

// Ступени и цвета те же, что у контекста в ccfzf-picker: `contextLevel`,
// CONTEXT_LEVELS и CONTEXT_TOKEN_LEVELS в session-glyph.js, тёмная палитра
// theme.css (--fg-dim, --fg, --attention, --review). Менять вместе с пикером.
// Цвет считается по токенам (пороги в тысячах), а когда ccfzf их не дал — по
// проценту окна (CONTEXT_LEVELS, запасной путь).
const CONTEXT_LEVELS = Object.freeze({ bright: 15, warn: 20, hot: 30 });
const CONTEXT_TOKEN_LEVELS = Object.freeze({ bright: 150, warn: 200, hot: 300 });
const RING_FILL = { '': '#7d838c', bright: '#e6e6e6', warn: '#dfd94f', hot: '#db6d28' };

/** Самая тревожная из достигнутых ступеней или ''. Порог 0 выключает ступень. */
function contextLevel(pct, levels) {
  return ['hot', 'warn', 'bright'].find((level) => levels[level] > 0 && pct >= levels[level]) ?? '';
}

// Метка внутри кольца: свободен круг радиусом 7, диск метки — 6: пиксель тёмной
// дорожки между ним и дугой, иначе оранжевый `?` сливается с оранжевым кольцом
// hot. `mid` — середина знака по
// высоте над базовой линией, в долях кегля, из segoeuib.ttf: знак жирный. У `?`
// и `>` она разная, поэтому общая базовая линия сместила бы один из них. При
// кегле 16 самая дальняя точка `?` — в 5.9 от центра кольца, у `>` — в 5.4; при
// 17 `?` вылез бы за диск.
//
// Знак белый, цветом залит круг внутри кольца: белые `?` и `>` на фоне кнопки
// издалека путались. Вариант Стас выбрал на самой доске (01.12). Оттенки темнее,
// чем у пикера (--warn, --shell): на тех контраст белого 2.5 и 2.1, здесь 4.5.
const MARK_SIZE = 16;
const MARK_ASKS = { text: '?', mid: 0.35, color: '#c2570c' };
const MARK_SHELL = { text: '>', mid: 0.289, color: '#0e7f9c' };
// Сессия держит цель выкатки (`claude-wt deploy`, ccfzf ADR 0002). Символ и
// цвет — вопрос вкуса Стаса, меняются здесь одной строкой; дашборд берёт эту же
// константу. Малиновый (Material Pink 700): белый на нём 5.9:1, и он не
// путается с оранжевым `?`, фоном review и оранжевым кольцом hot. Символ — `↑`
// (U+2191, решение Стаса 05.12; глиф есть в segoeui/segoeuib на nb), в SVG
// уходит как есть, UTF-8. `size` — кегль знака: у `↑` при 16 самая дальняя
// точка в 5.4 от центра, как у `>`. Новому символу `mid` и `size` считать
// заново по segoeuib.ttf: широкая `D` при 16 доходила до 7.7 и лезла на дугу
// (круг тогда был 7), ей нужен был кегль 12. `stroke` — белая обводка знака при этом
// кегле: ножка `↑` в Segoe тонкая даже в Bold (1.0 против ~2.3 у штриха `?`),
// обводка 1.2 доводит её до 2.2, а дальняя точка уходит до 6.0 — это край
// диска, до дуги остаётся пиксель. Дашборд масштабирует её по своему кеглю.
const MARK_DEPLOY = { text: '↑', mid: 0.333, size: 16, stroke: 1.2, color: '#c2185b' };
// Все цели сессии — тестовые стенды (машина, часть цели до `:`): тот же знак на
// янтарном, белый на нём 4.9:1, от оранжевого `?` отличается тоном. Есть хоть
// одна другая цель, незнакомая тоже, — малиновый: занята рабочая машина
// (решение Стаса 01.01.2027). Тот же список машин — в ccfzf-picker.
const MARK_DEPLOY_STAND = { ...MARK_DEPLOY, color: '#a16207' };
const STAND_MACHINES = ['minipc', 'popstas-pc'];

// Буква модели у ребёнка head без своих детей (решение Стаса 05.12): `O` —
// Opus, `S` — Sonnet. Подсказка, а не сигнал: видно её вблизи, издалека её
// глушит прозрачность. На доске — правый нижний угол, там реже всего лежит
// имя (оно выровнено влево); базовая линия у самого низа кнопки.
const MODEL_SIZE = 15;
const MODEL_OPACITY = 0.55;
const MODEL_X = 128 - PAD;
const MODEL_Y = 121;
// Зазор между буквой и последней строкой имени, по горизонтали и вертикали.
const MODEL_GAP = 3;
// Доли кегля Segoe UI: высота заглавной над базовой линией и глубина
// выносных элементов под ней (`g`, `y`, `р`).
const CAP_EM = 0.7;
const DESCENT_EM = 0.22;

// Подпись проекта кончается, не доходя до кольца. Отдельно от TEXT_W: тот общий
// с клавишами ответов, и у них кольца нет.
const RING_GAP = 6;
const PROJECT_W = RING_CX - RING_OUTER - RING_GAP - PAD;

const round2 = (n) => Math.round(n * 100) / 100;

function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Три точки, а не «…» (U+2026): картинку рисует чужая программа, о шрифтах
// которой мы ничего не знаем, и ставка на не-ASCII знак стоит ровно столько же,
// сколько любая другая.
const ELLIPSIS = '...';

function fit(text, maxW, size) {
  const s = String(text ?? '').trim();
  if (textW(s, size) <= maxW) return s;
  // Хвост входит в отмеренную ширину, а не приписывается сверх неё: иначе
  // строка вылезала бы за кнопку ровно на его длину.
  let cut = s.length;
  while (cut > 0 && textW(`${s.slice(0, cut)}${ELLIPSIS}`, size) > maxW) cut -= 1;
  return `${s.slice(0, cut)}${ELLIPSIS}`;
}

/**
 * Имя для кнопки. Хвост `-head` есть у каждой head-сессии и ничего не различает,
 * а места на кнопке мало. Само имя сессии не меняется: правило живёт здесь, а не
 * в общих с openHASP подписях. Имя из одного `-head` остаётся как есть.
 */
function shortTitle(title) {
  return String(title ?? '').trim().replace(/(.)-head$/, '$1');
}

/**
 * Можно ли перенести строку в этом месте: по пробелу или после `-`, `_`, `/` —
 * имена сессий и веток пишутся через них, без пробелов. Разделитель остаётся на
 * своей строке, а в начале слова (`--force`) от него не отрывается.
 */
function canBreak(text, at) {
  return text[at] === ' ' || (/[^-_/ ][-_/]+$/.test(text.slice(0, at)) && !/[-_/]/.test(text[at]));
}

/**
 * Длина куска, который встаёт на одну строку. При `hard` рвётся где угодно,
 * иначе только там, где можно перенести; негде — ноль.
 */
function lineEnd(text, size, hard) {
  if (textW(text, size) <= TEXT_W) return text.length;
  let end = 0;
  // По знакам, а не по единицам UTF-16: половина эмодзи сломала бы картинку.
  for (const ch of text) {
    if (textW(text.slice(0, end + ch.length), size) > TEXT_W) break;
    end += ch.length;
  }
  if (hard) return end;
  while (end > 0 && !canBreak(text, end)) end -= 1;
  return end;
}

/** Строки имени и остаток, которому места не хватило. */
function wrap(text, size, maxLines, hard) {
  const lines = [];
  let rest = text;
  while (rest && lines.length < maxLines) {
    const end = lineEnd(rest, size, hard);
    if (!end) break;
    lines.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return { lines, rest };
}

/**
 * Кегль имени и разбивка на строки разом (`height` — высота полосы, `max` —
 * верхний кегль; умолчания — имя слота, клавиши ответов берут свои): перебор сверху вниз, потому что одно
 * зависит от другого — от кегля считается длина строки, от неё выходит число
 * строк, а от него — влезает ли блок в полосу по высоте.
 *
 * Берётся самый крупный кегль, при котором имя видно целиком. Слово внутри
 * рвётся, только если с обычными переносами имя не влезло ни при каком кегле.
 */
function layoutTitle(text, { height = TITLE_BOTTOM - TITLE_TOP, max = TITLE_MAX } = {}) {
  const whole = String(text ?? '').trim().replace(/\s+/g, ' ');
  for (const hard of [false, true]) {
    for (let size = max; size >= TITLE_MIN; size -= 1) {
      const { lines, rest } = wrap(whole, size, TITLE_LINES, hard);
      // Обрезанное имя читается как полное — такой кегль не годится, каким бы
      // крупным он ни был.
      if (rest) continue;
      if (lines.length * size * LINE_RATIO > height) continue;
      return { size, lines };
    }
  }
  // Целиком не влезло никак: самый мелкий кегль, последняя строка с многоточием.
  const soft = wrap(whole, TITLE_MIN, TITLE_LINES - 1, false);
  const { lines, rest } = soft.lines.length ? soft : wrap(whole, TITLE_MIN, TITLE_LINES - 1, true);
  return { size: TITLE_MIN, lines: [...lines, fit(rest, TEXT_W, TITLE_MIN)] };
}

/**
 * Дуга и цвет кольца по полям слота (`contextPct`, `contextTokens`, `compactPct`),
 * общее для доски и дашборда. Дуга — доля до автокомпакта, а без неё доля окна.
 * Цвет — по токенам, а без них по `contextPct`. Мусор в полях — ноль.
 */
function contextRing(ctx, { contextLevels = CONTEXT_LEVELS, contextTokenLevels = CONTEXT_TOKEN_LEVELS } = {}) {
  const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const clamp = (v) => Math.min(100, num(v));
  const tokens = num(ctx?.contextTokens);
  const pct = clamp(ctx?.compactPct) || clamp(ctx?.contextPct);
  const level = tokens > 0
    ? contextLevel(tokens / 1000, contextTokenLevels)
    : contextLevel(clamp(ctx?.contextPct), contextLevels);
  return { pct, fill: RING_FILL[level] };
}

function ring(ctx, levels) {
  const { pct: p, fill } = contextRing(ctx, levels);
  const geom = `cx="${RING_CX}" cy="${RING_CY}" r="${RING_R}" fill="none"`;
  const stroke = `stroke="${fill}" stroke-width="${RING_W}"`;
  // Круг рисуется всегда: пустое место на его месте читалось бы как сломанная
  // кнопка, а круг без дуги — как нетронутое окно.
  const track = `<circle cx="${RING_CX}" cy="${RING_CY}" r="${RING_OUTER + 1}" fill="${RING_DISC}"/>`;
  if (p <= 0) return track;
  // Полный круг дугой не рисуется вовсе: у дуги на 360° начало совпадает с
  // концом, и она вырождается в точку.
  if (p >= 100) return `${track}<circle ${geom} ${stroke}/>`;
  const angle = (p / 100) * 2 * Math.PI;
  const x = round2(RING_CX + RING_R * Math.sin(angle));
  const y = round2(RING_CY - RING_R * Math.cos(angle));
  const large = p > 50 ? 1 : 0;
  const d = `M ${RING_CX} ${RING_CY - RING_R} A ${RING_R} ${RING_R} 0 ${large} 1 ${x} ${y}`;
  return `${track}<path d="${d}" fill="none" ${stroke}/>`;
}

/** Метка одна (`markFor`). */
function ringMark(slot) {
  const mark = markFor(slot);
  if (!mark) return '';
  const size = mark.size ?? MARK_SIZE;
  const y = round2(RING_CY + mark.mid * size);
  const disc = `<circle cx="${RING_CX}" cy="${RING_CY}" r="${RING_R - RING_W / 2 - 1}" fill="${mark.color}"/>`;
  return `${disc}<text x="${RING_CX}" y="${y}" text-anchor="middle" font-family="${FONT}" font-size="${size}" font-weight="bold" fill="#ffffff"${markStroke(mark.stroke)}>${esc(mark.text)}</text>`;
}

/** Белая обводка знака метки (`stroke` у `MARK_DEPLOY`); нет ширины — нет и атрибутов. */
function markStroke(width) {
  return width ? ` stroke="#ffffff" stroke-width="${width}" stroke-linejoin="round" paint-order="stroke"` : '';
}

/** Метка по захватам сессии (`agentDeploy`); захватов нет — null. */
function deployMarkOf(holds) {
  if (!Array.isArray(holds) || !holds.length) return null;
  const stand = holds.every((h) => STAND_MACHINES.includes(h.target.split(':')[0]));
  return stand ? MARK_DEPLOY_STAND : MARK_DEPLOY;
}

/**
 * Какая метка в кольце, если поводов несколько: вопрос важнее выкатки, выкатка
 * важнее фоновой команды. Общая для доски и дашборда.
 */
function markFor({ asks, deploy, shell } = {}) {
  return (asks && MARK_ASKS) || deployMarkOf(deploy) || (shell && MARK_SHELL) || null;
}

/**
 * Буква модели или '' (решение head 05.12, 1a): только у ребёнка head
 * (`headId`), у которого своих детей нет (`leaf` дампа ccfzf). Семейство
 * (`agentModelFamily`) неизвестно — буквы нет. Общая для доски и дашборда.
 */
function modelLetter({ headId, leaf, agentModelFamily } = {}) {
  if (!headId || leaf !== true || typeof agentModelFamily !== 'string') return '';
  const first = [...agentModelFamily.trim()][0];
  return first ? first.toUpperCase() : '';
}

/** Базовые линии строк имени при данном кегле: имя начинается сразу под проектом. */
function titleBaselines(size, count) {
  const lh = Math.round(size * LINE_RATIO);
  // 0.8 кегля — от верха полосы до базы буквы, это заглавная Segoe UI (0.7) и
  // небольшой зазор.
  const y0 = Math.round(TITLE_TOP + size * 0.8);
  return Array.from({ length: count }, (_, i) => y0 + i * lh);
}

/**
 * Имя, которое не заходит на букву модели в правом нижнем углу. Разметка
 * прежняя; если какая-то строка дотянулась и вправо до буквы, и вниз до неё,
 * кегль имени уменьшается на единицу, пока они не разойдутся. На `TITLE_MIN`
 * три строки кончаются около y=70 — выше буквы, так что цикл конечен.
 */
function layoutBeside(text, letter) {
  let title = layoutTitle(text);
  if (!letter) return title;
  const left = MODEL_X - textW(letter, MODEL_SIZE) - MODEL_GAP;
  const top = MODEL_Y - CAP_EM * MODEL_SIZE - MODEL_GAP;
  const hits = ({ size, lines }) => titleBaselines(size, lines.length)
    .some((y, i) => y + DESCENT_EM * size > top && PAD + textW(lines[i], size) > left);
  while (hits(title) && title.size > TITLE_MIN) title = layoutTitle(text, { max: title.size - 1 });
  return title;
}

function modelMark(letter) {
  if (!letter) return '';
  return `<text x="${MODEL_X}" y="${MODEL_Y}" text-anchor="end" font-family="${FONT}" font-size="${MODEL_SIZE}" fill="#ffffff" fill-opacity="${MODEL_OPACITY}">${esc(letter)}</text>`;
}

function open(size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">`;
}

function slotSvg(slot, { size = 128, contextLevels = CONTEXT_LEVELS, contextTokenLevels = CONTEXT_TOKEN_LEVELS } = {}) {
  const status = BG[slot?.status] ? slot.status : 'empty';
  let fill = status === 'idle' && slot.childrenActive === true ? BG_CHILDREN : BG[status];
  if (status !== 'empty' && slot.cacheRed === true) fill = BG_CACHE;
  const bg = `<rect width="128" height="128" fill="${fill}"/>`;

  if (status === 'empty') {
    const n = Number(slot?.slot) || '';
    return [
      open(size),
      bg,
      `<text x="64" y="76" text-anchor="middle" font-family="${FONT}" font-size="30" fill="#3a3a3e">${esc(n)}</text>`,
      '</svg>',
    ].join('');
  }

  const project = fit(basenameOfCwd(slot?.cwd), PROJECT_W, PROJECT_SIZE);
  // `model` — буква модели (`modelLetter`), кладёт её `withMarks` (dock/slots.js).
  const letter = typeof slot?.model === 'string' ? slot.model : '';
  // Имя начинается сразу под проектом: по центру полосы над коротким именем
  // оставалась пустая строка.
  const title = layoutBeside(shortTitle(slot?.title), letter);
  const baselines = titleBaselines(title.size, title.lines.length);

  return [
    open(size),
    bg,
    `<text x="${PAD}" y="20" font-family="${FONT}" font-size="${PROJECT_SIZE}" fill="#ffffff" fill-opacity="0.75">${esc(project)}</text>`,
    ...title.lines.map((line, i) => (
      `<text x="${PAD}" y="${baselines[i]}" font-family="${FONT}" font-size="${title.size}" fill="#ffffff">${esc(line)}</text>`
    )),
    ring(slot, { contextLevels, contextTokenLevels }),
    ringMark(slot),
    modelMark(letter),
    // Сессия, открытая в Answer (`withMarks`, dock/slots.js).
    slot.answerOpen === true ? '<rect x="3" y="3" width="122" height="122" fill="none" stroke="#ffffff" stroke-width="6"/>' : '',
    '</svg>',
  ].join('');
}

// Остальное — для клавиш ответов (render-answers.js): шрифт, поля и разметка общие.
// Цвета, пороги кольца, метки и `shortTitle` — для HTTP-дашборда
// (dashboard/render.js): он красит блоки теми же цветами, что и доска.
export {
  slotSvg, CONTEXT_LEVELS, CONTEXT_TOKEN_LEVELS, contextRing, textW, esc, open, FONT, TEXT_W, wrap, fit, layoutTitle, LINE_RATIO, TITLE_TOP, PAD,
  BG, BG_CHILDREN, BG_CACHE, RING_FILL, RING_DISC, MARK_ASKS, MARK_DEPLOY, MARK_DEPLOY_STAND, MARK_SHELL, MARK_SIZE, markFor, markStroke, contextLevel, shortTitle,
  modelLetter, MODEL_OPACITY, titleBaselines, round2,
};
