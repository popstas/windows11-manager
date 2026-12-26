/** Pure helpers for the session picker view. No external I/O. */
import { ownCache } from './cache-red-helpers.js';
import { canAnswer, lastActivityAt, quietFlags, seenSinceUpdate, sessionDescription } from './progress-helpers.js';

/**
 * Monitor number for a window, taken from its centre point.
 *
 * The top-left corner lands on the neighbouring monitor for any window that
 * straddles a seam, and outside every monitor for one left at coordinates from
 * a display that is gone. The centre is right in both cases.
 *
 * `mons` is the getMons() array: index 0 is a placeholder, so the index of a
 * monitor is the number used in placement rules.
 */
function monitorNumberForBounds(mons, bounds) {
  if (!bounds) return null;
  const x = bounds.x + Math.floor(bounds.width / 2);
  const y = bounds.y + Math.floor(bounds.height / 2);
  for (let i = 1; i < (mons?.length ?? 0); i++) {
    const b = mons[i]?.bounds;
    if (!b) continue;
    if (x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) return i;
  }
  return null;
}

/**
 * Кто на самом деле работает в этой сессии: она сама или её фоновый агент.
 *
 * `claude agents` уводит работу в форк под демоном: интерактивный процесс
 * уходит, окно остаётся с прежним заголовком, и хуки с этого момента пишет
 * форк — под своим id. Строка родителя без этого стоит с той сводкой, на
 * которой он ушёл в фон, а работающий агент не виден нигде.
 *
 * Берётся тот, чья запись свежее. Родитель может ожить обратно (человек
 * вернулся в окно), и тогда снова говорит он.
 */
function activeAgent(id, progress, agents) {
  let best = { id, agent: progress[id] ?? null, background: false };
  for (const child of agents[id] ?? []) {
    const childAgent = progress[child.id] ?? null;
    if (!childAgent) continue;
    if ((childAgent.updated ?? 0) <= (best.agent?.updated ?? 0)) continue;
    best = { id: child.id, agent: childAgent, background: true };
  }
  return best;
}

/**
 * Все предки перечисленных сессий по карте `heads` (id → id родителя), на любую
 * глубину. Предку не нужны ни слот, ни окно — хватает записи в карте.
 *
 * Пройденные id — свои у каждой стартовой сессии и включают её саму: записи
 * о детях правят и руками, возможен цикл, и повтор останавливает подъём.
 */
function ancestorsOf(ids, heads) {
  const ancestors = new Set();
  for (const start of ids) {
    const visited = new Set([start]);
    for (let id = heads[start]; id && !visited.has(id); id = heads[id]) {
      visited.add(id);
      ancestors.add(id);
    }
  }
  return ancestors;
}

/**
 * Работает ли сессия для её предков: агент (сама или фоновый) в `active` и без
 * открытого вопроса — с ним она ждёт человека. Вызывается после `settleStale`
 * (`loadProgress`), так что молчащая дольше получаса уже `idle`. Окно проверяет
 * зовущий. С хуком ccfzf (`active_descendant`) общее только одно: `active` с
 * пустым `question`, его менять вместе. Различия — в AGENTS.md, раздел доски.
 */
function isWorking(id, progress, agents) {
  const { agent } = activeAgent(id, progress, agents);
  return agent?.state === 'active' && !agent.question;
}

function buildSessionList({
  slots, openMap, mons, progress = {}, meta = {}, agents = {}, shells = new Set(), deploys = {}, heads = {}, leaves = {},
  owners = {}, vendors = {}, minimized = new Set(), cacheAts = {}, cacheSpent = new Map(),
}) {
  const working = Object.keys(slots ?? {}).filter((id) => openMap.has(id) && isWorking(id, progress, agents));
  const waiting = ancestorsOf(working, heads);
  return Object.entries(slots ?? {}).map(([id, slot]) => {
    const bounds = slot.bounds ?? null;
    const monitor = monitorNumberForBounds(mons, bounds);
    const active = activeAgent(id, progress, agents);
    const agent = active.agent;
    const sessionMeta = meta[id] ?? null;
    return {
      id,
      title: slot.titles?.[0] ?? '',
      cwd: slot.cwd ?? '',
      bounds,
      desktop: slot.desktop ?? null,
      monitor,
      monitorBounds: monitor === null ? null : (mons[monitor]?.bounds ?? null),
      open: openMap.has(id),
      windowId: openMap.get(id) ?? null,
      // Окно свёрнуто прямо сейчас — по живым bounds окна (`openSessionMap`),
      // не по `bounds` выше: в слоте у свёрнутого окна стоит прежний
      // прямоугольник. Дашборд гасит такую сессию (dashboard/dimmed.js).
      minimized: openMap.has(id) && minimized.has(id),
      // Что делает агент внутри окна: active | question | review | idle, либо
      // null, когда хук состояний не установлен или ещё не сработал.
      agentState: agent?.state ?? null,
      // Событие хука, из которого состояние получилось (tool-start, attention,
      // stop…). Состояние — это вывод, событие — исходник; в подсказке видно,
      // почему кружок такой.
      agentEvent: agent?.event ?? '',
      // Текст уведомления. Осмыслен только у attention: «Claude needs your
      // permission» против «Claude is waiting for your input» — единственное,
      // что отличает жёлтый кружок от серого.
      agentMessage: agent?.message ?? '',
      // Первая строка последнего ответа агента: «Закоммитил — ea527f0, рабочее
      // дерево чистое». Отвечает на вопрос «чем эта сессия закончила», на
      // который ни состояние, ни заголовок окна не отвечают.
      agentSummary: agent?.summary ?? '',
      // То же самое, но не стёртое у работающей сессии: «на чём остановилась в
      // прошлый раз» — вопрос отдельный от «что говорит сейчас».
      agentLastSummary: agent?.lastSummary ?? '',
      // Одна строка «что сессия говорит о себе»: сводка, а у работающей —
      // последняя известная. Собрана здесь, чтобы пикер, Home Assistant и плата
      // показывали одно и то же; каждый, кто склеивал это у себя, рано или
      // поздно расходился с соседом.
      agentDescription: sessionDescription(agent),
      // Последний запрос человека. Пикер кладёт его строкой над сводкой ответа:
      // «что спросили» и «чем ответили» — разные вещи, и глазом их проще
      // разделить, чем читать подряд в одной подсказке.
      agentPrompt: agent?.prompt ?? '',
      // Целые доллары и целые проценты контекста. Ноль — данных нет: перехват
      // статуслайна стоит не у всех сессий, и отличать «не знаем» от «ничего не
      // потратила» приходится по нулю, других признаков тут нет.
      agentCostUsd: agent?.costUsd ?? 0,
      agentContextPct: agent?.contextPct ?? 0,
      // Токены и доля до автокомпакта: цвет и дуга колец считаются по ним, без
      // них (старый ccfzf) — по agentContextPct. Ноль — «не знаем».
      agentContextTokens: agent?.contextTokens ?? 0,
      agentCompactPct: agent?.compactPct ?? 0,
      // Когда сессию сжали и с тех пор не продолжили (`compactAt` дампа), 0 —
      // метки нет. По нему дашборд гасит карточку (dashboard/dimmed.js).
      agentCompactAt: agent?.compactAt ?? 0,
      // Ветка и PR. Имя `pr_url` держится одинаковым во всей цепочке — от
      // файла хука до пункта меню, — чтобы поле искалось по одному слову.
      branch: agent?.branch ?? '',
      pr_url: agent?.pr_url ?? '',
      // Когда сессия стартовала (SessionStart → meta.json). Ноль — хук метаданных
      // не писал: сортировка oldest/newest кладёт такие строки в конец.
      agentStarted: sessionMeta?.started ?? 0,
      // Когда начался текущий ход (последний промпт). Отдельно от agentStarted:
      // тот про всю сессию — «46m», а спрашивают обычно про другое, «сколько уже
      // крутится эта команда». Ноль — сессия старше правки в хуке.
      agentTurnAt: agent?.turnAt ?? 0,
      // Работает не сама сессия, а её фоновый агент (`claude agents`): все
      // поля agent* выше — его. Строка при этом остаётся строкой родителя,
      // потому что окно и слот — родительские, а у агента их нет вовсе.
      agentBackground: active.background,
      // Id того, чьи это поля. Совпадает с id строки, пока работает сама
      // сессия; у фонового агента свой — по нему и искать его транскрипт.
      agentSessionId: active.id,
      // Epoch-секунды. Пикер показывает возраст относительно now, поэтому
      // отдаём метку времени, а не отформатированную строку: форматирование
      // на секунду устаревает быстрее, чем долетает.
      lastActivity: lastActivityAt(slot, agent),
      // Когда окно этой сессии последний раз выходило на передний план (epoch
      // sec). Нужен project hotkeys'у, чтобы выбрать «последнюю» среди нескольких
      // открытых сессий одного cwd; пикер сам по себе поле не показывает.
      focusedAt: slot.focusedAt ?? 0,
      // Окно выходило на передний план уже после того, как агент записал своё
      // состояние, — то есть человек это состояние видел. Сравнение считается
      // здесь: обе метки известны только тут, а пикеру нужен готовый ответ.
      agentSeen: seenSinceUpdate(slot, agent),
      // Тихий ход отдельно от agentSeen: тот читает и панель openHASP, а
      // учитывает тихий ход пока только доска (dock/slots.js).
      ...quietFlags(slot, agent),
      // Для меток на кнопке доски. Вопросы — из записи самой сессии, а не
      // `agent`: тот может быть фоновым агентом, а кнопки ответов читают её.
      // Только признак: самим вопросам за пределами кнопок делать нечего.
      agentAsks: openMap.has(id) && canAnswer(progress[id]),
      // Ход закончен, а фоновая команда идёт (`shell` в дампе ccfzf).
      agentShell: shells.has(id),
      // Цели выкатки, которые держит сессия (`deploy` дампа ccfzf):
      // `[{target, branch, pr, since}]`, пусто — не держит. Метка на доске и
      // дашборде (dock/slots.js, dashboard/render.js).
      agentDeploy: deploys?.[id] ?? [],
      // Работает хоть один потомок в дереве head-сессий. Сырой признак: что
      // важнее — своё состояние или потомки — решает доска (dock/slots.js).
      agentChildrenActive: waiting.has(id),
      // Родитель в дереве head-сессий (`heads`), null — корень или дерева нет.
      // Нужен дашборду (dashboard/tree.js), чтобы вложить блоки детей.
      headId: heads?.[id] ?? null,
      // Нет детей и не head (`leaf` дампа ccfzf). Сырой признак: кому рисовать
      // букву модели, решает `modelLetter` (dock/render.js). Дамп без поля —
      // false, буквы нет.
      leaf: leaves?.[id] === true,
      // Семейство модели (`modelFamily` из state.json): `opus`, `sonnet`… Пусто
      // — неизвестна.
      agentModelFamily: agent?.modelFamily ?? '',
      // Каталог проекта-владельца (`projectCwd` дампа), только у worktree, чей
      // cwd от него отличается. Дашборд подписывает им проект, как иконки окон.
      projectCwd: owners?.[id] ?? null,
      // Открыт вопрос агента (AskUserQuestion). Отдельно от состояния: оно при
      // этом бывает и `active`, а через 30 минут — `idle` (settleStale). Только
      // признак, без текста вопроса.
      agentQuestionOpen: Boolean(agent?.question),
      // Вендор агента (`vendor` дампа ccfzf), только у чужого — codex. У строки
      // Claude ключа нет, и её форма остаётся прежней; Home Assistant пишет
      // `claude` сам (ha/session-slots.js).
      ...(vendors?.[id]?.vendor ? { vendor: vendors[id].vendor } : {}),
      // Метка кеша промпта (`cacheAt` дампа) и состояние самой сессии для
      // признака нового хода: по ним доска и дашборд красят карточку
      // (cache-red-helpers.js). Метки нет или она отжита — нет и ключей.
      ...ownCache(id, cacheAts?.[id], progress[id], cacheSpent),
    };
  });
}

/**
 * Чьё состояние агента читать с диска: слоты и их фоновые агенты.
 *
 * `openIds` сужает набор до открытых сессий. Слоты не чистятся — в них живут
 * позиция и стол окна для восстановления, — и копятся сотнями, а каждый id
 * здесь — это stat и чтение по сети на V:. Тому, кто покажет только открытые
 * (экспорт в HA), закрытые читать незачем.
 */
function agentIds({ slotIds, agents, openIds = null }) {
  const own = openIds ? slotIds.filter(id => openIds.has(id)) : slotIds;
  return [...new Set(own.concat(own.flatMap(id => (agents?.[id] ?? []).map(child => child.id))))];
}

/**
 * Один список на доску, ответы пикера и дашборд: их запросы с одинаковыми
 * параметрами в пределах секунды получают уже собранный. `oneOff` (нажатие,
 * `fresh`) читает мимо и сбрасывает собранное: старый список после свежего не
 * вернётся. Отказ не запоминается. Результат общий — не править.
 */
function shareSessions(read, { ttlMs = 1000, now = Date.now } = {}) {
  const kept = new Map();
  return (opts = {}) => {
    if (opts.oneOff) {
      kept.clear();
      return read(opts);
    }
    const key = JSON.stringify(opts);
    const hit = kept.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.res;
    const res = read(opts);
    if (res?.ok) kept.set(key, { at: now(), res });
    return res;
  };
}

export { monitorNumberForBounds, activeAgent, ancestorsOf, buildSessionList, agentIds, shareSessions };
