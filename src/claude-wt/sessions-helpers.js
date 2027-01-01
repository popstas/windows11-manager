/** Pure helper functions for the ccfzf session dump. No external I/O. */
import { stripTitleDecoration } from './title-helpers.js';
import { vendorOf } from './vendors.js';

/**
 * У записи есть собственная отметка активности, добытая ccfzf, а не той, что
 * ещё предстоит добыть пробой читателя.
 *
 * Общая калитка для `stampOf` (чем сравнивать тёзок) и для
 * `dumpNeedsHookStamps` в sessions.js (нужны ли этому дампу вообще сетевые
 * отметки хука). Одно правило — в одном месте: разъедься они, `stampOf` мог
 * бы однажды провалиться в пробу для записи, которую `dumpNeedsHookStamps`
 * уже сочла «со своей отметкой», — и `progressStamp` выпал бы из ключа кэша
 * sessions.js, хотя индекс от него уже зависит. Именно такое расхождение
 * между кэшем и его настоящей зависимостью пятнадцать минут привязывало окна
 * к id перезапустившихся сессий (см. MAX_AGE_MS в sessions.js).
 */
function hasHookStamp(s) {
  return Number.isFinite(s?.activityAt);
}

/**
 * Отметка активности сессии: своя, из дампа, либо добытая у читателя.
 *
 * Поле `activityAt` кладёт ccfzf: файлы `<id>.state.json` у него локальные, а
 * здесь они на сетевом диске, и мерить одно и то же с двух сторон незачем —
 * 354 сетевых stat на 200 сессий, 455 мс на перечитывание индекса. Ноль
 * значит «хук про эту сессию не писал», ровно то же, что возвращает сетевой
 * вызов при отсутствии файла.
 */
function stampOf(s, probe) {
  if (hasHookStamp(s)) return s.activityAt;
  return probe ? (probe(s?.id) ?? 0) : 0;
}

/**
 * Свежесть по тому, что известно про сессию вообще: отметка хука либо возраст
 * транскрипта, что новее. Общая шкала для записи с отметкой и записи без неё.
 */
function freshnessOf(s, probe) {
  return Math.max(stampOf(s, probe), s?.mtime ?? 0);
}

/**
 * Сравнение с учётом того, что говорят хуки самих агентов.
 *
 * Флаг `live` в дампе ccfzf бывает неверен: замерено 2026-08-01, когда две
 * сессии делили заголовок `shared` — работала та, у которой стояло
 * `live=false`, а `live=true` висело на старой. Хук же срабатывает на каждый
 * вызов инструмента реально работающего агента, поэтому свежая отметка от
 * него — довод сильнее любого флага в дампе.
 *
 * Три случая, и различать их обязательно:
 *
 * - у обеих есть отметка — она и решает, ради этого всё и заводилось;
 * - у обеих нет — прежнее правило (`live`, потом mtime); хук не установлен, и
 *   спорить не о чем;
 * - у одной есть, у другой нет — сравнивать ноль с чужой отметкой как число
 *   нельзя. Ноль значит «хук про эту сессию не писал», а не «активности не
 *   было с 1970 года», и запись без отметки проигрывала по одному факту её
 *   отсутствия. Замерено 2026-08-12: две живые сессии
 *   `obsidian-agent-workspace`, у рабочей `activityAt: 0` (хук ещё не
 *   срабатывал), у суточной тёзки — позавчерашняя отметка. Окно ушло к
 *   старой, у выбранной в пикере сессии окна «не было», и вместо подъёма
 *   открывалось второе окно — каждый раз заново. Сравниваем то, что есть у
 *   обеих: свежесть транскрипта.
 */
function byActivityThen(probe) {
  return (a, b) => {
    const sa = stampOf(a, probe);
    const sb = stampOf(b, probe);
    const diff = sa && sb
      ? sb - sa
      : (!sa && !sb ? 0 : freshnessOf(b, probe) - freshnessOf(a, probe));
    return diff !== 0 ? diff : compareSessions(a, b);
  };
}

/** Newest live session wins: live first, then larger mtime. */
function compareSessions(a, b) {
  const aLive = a.live ? 1 : 0;
  const bLive = b.live ? 1 : 0;
  if (aLive !== bLive) return bLive - aLive;
  return (b.mtime ?? 0) - (a.mtime ?? 0);
}

/**
 * Заворачивает пробу в память на одну сборку индекса.
 *
 * Один и тот же id внутри группы тёзок сравнивается компаратором помногу
 * раз за время `sort()`, а следом ещё раз — отдельным вызовом `compare` для
 * поля `ambiguous`. Без памятки это значило `fs.statSync` по сетевому диску
 * на каждое такое обращение: 354 запроса на 200 сессий. Память живёт ровно
 * вызов `indexSessions` и не переживает его — за пределами одной сборки
 * отметка хука уже могла обновиться, и закешированный ответ был бы устаревшим.
 */
function memoize(probe) {
  const cache = new Map();
  return id => {
    if (!cache.has(id)) cache.set(id, probe(id));
    return cache.get(id);
  };
}

/** Сессии дампа; дампа нет или в нём не массив — пусто. */
const dumpSessions = (dump) => (Array.isArray(dump?.sessions) ? dump.sessions : []);

/**
 * Build a title -> session index out of a ccfzf dump.
 * A title shared by two equally good sessions is still marked ambiguous for
 * diagnostics, but the tracker binds to `best` anyway — refusing left windows
 * stranded when the dump could not break a tie.
 *
 * Keyed by the decoration-stripped title, because that is the form the window
 * title arrives in: the dump holds "Check branch commit count" while the window
 * shows "✳ Check branch commit count". Both sides are stripped by the same
 * function, so the two always line up. `title` keeps the dump's own spelling.
 */
function indexSessions(dump, activityAt) {
  const sessions = dumpSessions(dump);
  const byTitle = new Map();
  for (const s of sessions) {
    if (!s?.id || !s?.title) continue;
    // У фонового агента нет своего окна: он форкнут от родителя и живёт под
    // демоном. Заголовок при этом наследуется, так что в индексе он был бы
    // соперником родителю за его же окно — и выигрывал бы, потому что
    // работает именно он. Окно уехало бы к сессии, которой в нём нет.
    if (s.kind === 'background') continue;
    const key = stripTitleDecoration(s.title);
    if (!key) continue;
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(s);
  }
  // Память на всю сборку: id не повторяются между группами (у каждой сессии
  // свой), так что один Map безопасно накрывает и сортировку, и проверку
  // ambiguous во всех группах разом.
  const probe = activityAt ? memoize(activityAt) : activityAt;
  const index = {};
  for (const [key, list] of byTitle) {
    // Спрашивать про активность есть смысл только когда кандидатов больше
    // одного: у единственного всё равно нет соперника. Решение — за
    // stampOf: у него отметка из дампа своя, а до пробы он опускается
    // по каждой записи отдельно, а не по группе целиком — иначе одна
    // проштампованная соседка глушила бы пробу и той записи, у которой
    // поля нет.
    const compare = list.length > 1 ? byActivityThen(probe) : compareSessions;
    const sorted = [...list].sort(compare);
    const [best, second] = sorted;
    index[key] = {
      id: best.id,
      cwd: best.cwd ?? '',
      title: best.title,
      // Открыта ли сессия: окну, поставленному намеренно, закрытая тёзка не годится (`step`).
      live: Boolean(best.live),
      ambiguous: Boolean(second) && compare(best, second) === 0,
    };
  }
  return index;
}

/**
 * Родитель -> id его фоновых агентов, новейший первым.
 *
 * `claude agents` уводит сессию в фон: интерактивный процесс уходит, работа
 * продолжается в форке под демоном, а окно остаётся с заголовком родителя. Без
 * этой связи работающий агент не виден нигде — своего окна у него нет, а строка
 * родителя стоит с той сводкой, на которой он ушёл в фон.
 *
 * Родитель без окна (сессия закрыта, а агент работает) тоже сюда попадает:
 * решает, показывать ли такую строку, тот, у кого есть слоты.
 */
function indexBackgroundAgents(dump) {
  const sessions = dumpSessions(dump);
  const byParent = new Map();
  for (const s of sessions) {
    if (!s?.id || s.kind !== 'background' || !s.parent) continue;
    if (!byParent.has(s.parent)) byParent.set(s.parent, []);
    byParent.get(s.parent).push(s);
  }
  const index = {};
  for (const [parent, list] of byParent) {
    index[parent] = [...list]
      .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
      .map(s => ({ id: s.id, title: s.title ?? '', live: Boolean(s.live) }));
  }
  return index;
}

/**
 * Id сессий, у которых ход закончен, а фоновая команда агента ещё идёт.
 *
 * Признак ставит ccfzf (`shell` в дампе): это то, что Claude Code сам пишет в
 * свой реестр процесса статусом `shell` вместо `idle`. Только строгое `true` и
 * только у живой сессии: ccfzf прошлой версии поля не пишет вовсе, и такой
 * дамп обязан читаться как прежде — без единой такой сессии.
 */
function indexShellSessions(dump) {
  const sessions = dumpSessions(dump);
  return new Set(sessions.filter(s => s?.id && s.live === true && s.shell === true).map(s => s.id));
}

/**
 * id → захваты целей выкатки (`deploy` дампа ccfzf, `claude-wt deploy`, ADR 0002):
 * массив `[{target, branch, pr, since}]`, по `target`. Захватов нет — ключа нет.
 * Поле ccfzf даёт только живому держателю; здесь тоже только живой сессии и
 * только записям со строковым `target`. Дамп без поля (ccfzf старше) — пусто.
 * Сам `~/.ccfzf/deploy/` менеджер не читает, как и с `headId`.
 */
function indexDeploys(dump) {
  const sessions = dumpSessions(dump);
  const deploys = {};
  for (const s of sessions) {
    if (!s?.id || s.live !== true || !Array.isArray(s.deploy)) continue;
    const list = s.deploy
      .filter(d => d && typeof d.target === 'string' && d.target)
      .map(d => ({ target: d.target, branch: d.branch ?? null, pr: d.pr ?? null, since: d.since ?? null }))
      .sort((a, b) => a.target.localeCompare(b.target));
    if (list.length) deploys[s.id] = list;
  }
  return deploys;
}

/**
 * id → `cacheAt` дампа ccfzf (epoch-секунды): метка, от которой остывает кеш
 * промпта. Пишется только живым сессиям Claude; здесь — тоже только живой и
 * только положительное число. Дамп без поля (ccfzf старше) — пусто, и никто
 * не краснеет (`cache-red-helpers.js`).
 */
function indexCacheAts(dump) {
  const cacheAts = {};
  for (const s of dumpSessions(dump)) {
    if (!s?.id || s.live !== true || !Number.isFinite(s.cacheAt) || s.cacheAt <= 0) continue;
    cacheAts[s.id] = s.cacheAt;
  }
  return cacheAts;
}

/**
 * id → projectCwd: каталог проекта-владельца у сессий, чей владелец — не их
 * собственный каталог. Поле пишет ccfzf (worktree рядом с основным репо,
 * подкаталог, подмодуль); по нему менеджер ищет иконку, значки и профиль
 * терминала. Ключ — id, а не заголовок: заголовочный индекс держит одну
 * лучшую из тёзок и пропускает фоновых, а подъём по id просит любую. Дамп
 * без поля (ccfzf до worktree) даёт пусто — всё ищется по cwd, как раньше.
 */
function indexProjectOwners(dump) {
  const sessions = dumpSessions(dump);
  const owners = {};
  for (const s of sessions) {
    if (!s?.id || typeof s.projectCwd !== 'string' || !s.projectCwd || s.projectCwd === s.cwd) continue;
    owners[s.id] = s.projectCwd;
  }
  return owners;
}

/**
 * Id сессий с задачей вольта (`task` дампа: строка задачи, под которой сессию
 * записал sess2task). По нему доска прячет `/sess2task` (решение Стаса 03.12).
 * Задача считается, если значение непустое; дамп без поля (ccfzf старше) —
 * пусто, и `/sess2task` виден всегда.
 */
function indexTasks(dump) {
  const sessions = dumpSessions(dump);
  const tasks = {};
  for (const s of sessions) {
    if (!s?.id) continue;
    const task = s.task;
    const has = typeof task === 'string' ? task.trim() !== ''
      : Boolean(task && typeof task === 'object' ? task.text : task);
    if (has) tasks[s.id] = true;
  }
  return tasks;
}

/**
 * id → id родителя (`headId` дампа): кто чей потомок в дереве head-сессий.
 * Хранит дерево ccfzf, здесь только индекс. Ссылка на саму себя — не родитель.
 * Дамп без поля (старый ccfzf) даёт пусто.
 */
function indexHeads(dump) {
  const sessions = dumpSessions(dump);
  const heads = {};
  for (const s of sessions) {
    if (!s?.id || typeof s.headId !== 'string' || !s.headId || s.headId === s.id) continue;
    heads[s.id] = s.headId;
  }
  return heads;
}

/**
 * id → `{cwd, title, vendor}` строк дампа, и закрытых: по ним решают, можно ли
 * поднять сессию ответом из Answer и по `reopen`. `lost: true` — окно осталось,
 * а агента нет (ставит ccfzf; ложь не пишется). Фоновые агенты не в счёт.
 */
function indexRows(dump) {
  const rows = {};
  for (const s of dumpSessions(dump)) {
    if (s?.id && s.kind !== 'background') {
      rows[s.id] = { cwd: s.cwd ?? '', title: s.title ?? '', vendor: s.vendor ?? '', ...(s.lost === true && { lost: true }) };
    }
  }
  return rows;
}

/**
 * id → жива ли строка дампа. Строка без `live` считается живой, а дамп совсем
 * без поля даёт пусто: «не знаем», а не «все мертвы».
 */
function indexLive(dump) {
  const sessions = dumpSessions(dump);
  const live = {};
  if (!sessions.some(s => typeof s?.live === 'boolean')) return live;
  for (const s of sessions) if (s?.id) live[s.id] = s.live !== false;
  return live;
}

/**
 * id → `leaf` дампа: true — у сессии нет детей и она не помечена head
 * (ccfzf считает по всему дереву). Булев хранится и `false`: удалённый
 * источник перебивает местный (`mergeIndexes`). Дамп без поля (старый ccfzf)
 * даёт пусто — «не знаем», а не «лист».
 */
function indexLeaves(dump) {
  const sessions = dumpSessions(dump);
  const leaves = {};
  for (const s of sessions) {
    if (!s?.id || typeof s.leaf !== 'boolean') continue;
    leaves[s.id] = s.leaf;
  }
  return leaves;
}

/**
 * id → `{vendor, agent}` у строк дампа агентов, чьё состояние берётся из дампа
 * (`dumpMerge` не `'context'`: codex, agy и неизвестный агент).
 *
 * У codex нет хуков и файла `<id>.state.json`: его состояние ccfzf считает из
 * хвоста rollout и кладёт в дамп компактным `agent: {state, summary, turnAt,
 * contextPct}`. Сырой `agent` здесь не нормализуется — это дело
 * `withVendorAgents` с его `normalizeProgress`. `updated` —
 * отметка активности строки (`activityAt`, иначе mtime rollout): на ней
 * держится «просмотрено», как у записи хука.
 *
 * Строки Claude сюда не попадают никогда, даже с `agent`: для них источник
 * состояния — файл хука, и дамп его не перебивает (из их `agent` берётся
 * только контекст, `indexContexts`). У строк Claude поля `vendor` в дампе нет
 * вовсе или оно пустое.
 */
function indexVendors(dump) {
  const sessions = dumpSessions(dump);
  const out = {};
  for (const s of sessions) {
    if (!s?.id || vendorOf(s.vendor).dumpMerge === 'context') continue;
    const agent = s.agent && typeof s.agent === 'object' ? s.agent : null;
    const updated = Number.isFinite(s.activityAt) && s.activityAt > 0
      ? s.activityAt
      : (Number.isFinite(s.mtime) ? Math.floor(s.mtime) : 0);
    const mtime = Number.isFinite(s.mtime) && s.mtime > updated ? s.mtime : 0;
    out[s.id] = {
      vendor: s.vendor, agent: agent ? { ...agent, updated } : null,
      ...(mtime ? { mtime } : {}),
      ...(typeof s.spawnId === 'string' && s.spawnId && { spawnId: s.spawnId }),
    };
  }
  return out;
}

/**
 * id → `{contextPct, contextTokens, compactPct, compactAt}` из `agent` строк
 * Claude. В файле дампа (`ccfzf --dump`, не `--state`) он есть у живых и
 * частичный: ни `state`, ни `updated`, нулевые ключи опущены. Всё остальное у
 * них по-прежнему из файла хука; числа проверяет `withDumpContext`. Строки
 * чужого вендора сюда не попадают (`indexVendors`).
 */
function indexContexts(dump) {
  const out = {};
  for (const s of dumpSessions(dump)) {
    if (!s?.id || vendorOf(s.vendor).dumpMerge !== 'context' || !s.agent || typeof s.agent !== 'object') continue;
    const { contextPct, contextTokens, compactPct, compactAt } = s.agent;
    out[s.id] = { contextPct, contextTokens, compactPct, compactAt };
  }
  return out;
}

/**
 * Id codex-детей head: строки дампа чужого вендора (`vendors`) с родителем в
 * `heads` (`headId` дампа). Файл ребёнка в каталоге `children` назван id
 * запуска (spawn-id), а у строки codex и её окна id — `agentId`, поэтому по
 * именам файлов codex-ребёнок не опознаётся. Строки Claude сюда не попадают:
 * их набор детей — по-прежнему каталог и местный реестр.
 */
function codexChildIds(vendors, heads) {
  const out = new Set();
  for (const id of Object.keys(vendors ?? {})) if (heads?.[id]) out.add(id);
  return out;
}

/**
 * Дети, чей прямой родитель (`headId`) не жив: его строки в дампе нет или в ней
 * `live: false`. Цепочку предков не смотрим. Без данных о `live` — пусто.
 */
function orphanChildIds(live, heads) {
  if (!Object.keys(live ?? {}).length) return new Set();
  return new Set(Object.keys(heads ?? {}).filter(id => live[heads[id]] !== true));
}

/**
 * Слить индексы двух источников: сначала местные, поверх — удалённые, то есть
 * на совпадающем ключе выигрывает удалённый (см. `loadSessionIndexFor`).
 */
function mergeIndexes(local = [], remote = []) {
  return Object.assign({}, ...local, ...remote);
}

export {
  dumpSessions, compareSessions, byActivityThen, stampOf, hasHookStamp, indexSessions, indexBackgroundAgents,
  indexShellSessions, indexDeploys, indexCacheAts, indexProjectOwners, indexTasks, indexHeads, indexLive, indexRows, indexLeaves, indexVendors, indexContexts, codexChildIds, orphanChildIds, mergeIndexes,
};
