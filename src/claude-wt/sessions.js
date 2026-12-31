import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  indexSessions, indexBackgroundAgents, indexShellSessions, indexDeploys, indexCacheAts, indexProjectOwners, indexTasks, indexHeads, indexLive, indexRows, indexLeaves, indexVendors, indexContexts, hasHookStamp,
  mergeIndexes, codexChildIds, orphanChildIds, dumpSessions,
} from './sessions-helpers.js';
import { stripTitleDecoration } from './title-helpers.js';
import { progressStamp, activityAt, activityProbe } from './progress.js';
import { fileOps, netReads, runSync } from './net-reads.js';
import { indexBellMailCandidates, mergeBellMailCandidates } from './bell-mail-helpers.js';

// Кэш — по пути: дампов теперь бывает два (удалённый на V: и местный при
// `features.localSource`), и общий слот на двоих вытеснял бы один другим —
// каждый тик перечитывался бы дамп в двести килобайт по сетевому диску.
const caches = new Map();
// A service can evict a dump from netReads without forgetting it existed.
const observedLocalPaths = new WeakMap();
/** Пустые индексы дампа; новый индекс дописывается сюда и в `dumpRules`. */
const emptyIndexes = () => ({
  bellMailCandidates: new Map(), bellMailReadable: false,
  index: {}, agents: {}, shells: new Set(), deploys: {}, owners: {}, tasks: {}, heads: {}, live: {}, leaves: {}, vendors: {}, contexts: {}, cacheAts: {}, liveTitles: [], rows: {},
});
const EMPTY = Object.freeze(emptyIndexes());
let lastWarnedAt = 0;
const WARN_INTERVAL_MS = 5 * 60 * 1000;

// Тот же срок годности и по той же причине, что у записей в progress.js: оба
// ключа кэша — mtime файлов на сетевом диске, а долгоживущий процесс минутами
// получает от statSync() прежние отметки, пока свежий видит новые.
//
// Замерено 2026-08-02: сессии `home` и `obsidian-agent-workspace` перезапустились
// под новыми id, свежий процесс разбирал дамп правильно, а демон 15 минут
// продолжал отдавать индекс со старыми — окна привязывались к id, которых в
// дампе давно нет, и в списке эти сессии просто исчезли.
//
// Срок здесь длиннее, чем у состояний (3 с): там файлы по три сотни байт, а
// дамп — под двести килобайт, и перечитывать его каждые три секунды из тика
// демона значит держать на сетевом диске постоянный поток ради файла, который
// меняется несколько раз в день. Пятнадцать секунд задержки не видно: сам дамп
// узнаёт о перезапущенной сессии не быстрее, а заголовок окна ещё должен
// устояться два тика.
const MAX_AGE_MS = 15000;

/**
 * Прочитать дамп, не поверив кэшу SMB на слово.
 *
 * Файл сначала открывается с правом записи и сразу закрывается. Ничего не
 * пишется: смысл в самом открытии — запрос на запись ломает read lease, и
 * редиректор выбрасывает закэшированное содержимое. Следующее чтение приходит
 * с сервера.
 *
 * Без этого дамп читается поколением назад. Он переписывается на pc-virt
 * локально (временный файл + rename), мимо шары, — Samba не ломает клиенту
 * lease, и тот продолжает отдавать старые байты. Замерено 2026-08-03:
 * `V:\.ccfzf.sessions.json` пятнадцать минут читался предыдущим поколением,
 * из-за чего сессия, открытая после прошлого дампа, не появлялась нигде — ни
 * в пикере, ни на плате. Кэш индекса ниже ключуется по mtime, а тот успевал
 * обновиться, так что устаревшие байты закреплялись за новой отметкой.
 *
 * Отличить такое чтение от честного изнутри нельзя: кэш согласован сам с
 * собой — размер из statSync совпадает с числом прочитанных байт, потому что
 * оба оттуда же. Разъезжается только mtime, и то не всегда: замерено и то, и
 * другое. Поэтому не гадаем, а сбрасываем кэш на каждое перечитывание — оно
 * и так случается не чаще раза в MAX_AGE_MS, лишнее открытие на фоне
 * двухсоткилобайтного файла не стоит ничего.
 *
 * Не открылось (шара только на чтение, файл переписывают прямо сейчас) —
 * читаем как есть: устаревший индекс лучше пустого.
 */
function* readDump(filePath) {
  let cacheBypassed = true;
  try {
    yield {
      sync: () => fs.closeSync(fs.openSync(filePath, 'r+')),
      async: async () => (await fs.promises.open(filePath, 'r+')).close(),
    };
  } catch (e) {
    cacheBypassed = false;
    warnThrottled(`session dump cache not bustable (${filePath}): ${e.message}`);
  }
  return { dump: JSON.parse(yield fileOps.read(filePath)), cacheBypassed };
}

/** Отметка каталога состояний; при ошибке 0, как у `progressStamp`. */
const stampOp = (dir) => ({
  sync: () => progressStamp(dir),
  async: () => (dir ? fs.promises.stat(dir).then((s) => s.mtimeMs, () => 0) : 0),
});

/**
 * Проба отметок хуков для `indexSessions`. Сама индексация синхронная, поэтому
 * фон собирает отметки заранее: индекс строится вхолостую и называет нужные
 * id, пока не перестанет просить новые. Дампу с `activityAt` у каждой сессии
 * проба не нужна.
 */
const probeOp = (dir, dump) => ({
  sync: () => (id) => activityAt(dir, id),
  async: async () => {
    const stamps = new Map();
    const known = (id) => stamps.get(id) ?? 0;
    if (!dumpNeedsHookStamps(dump)) return known;
    for (;;) {
      const missing = new Set();
      indexSessions(dump, (id) => {
        if (!stamps.has(id)) missing.add(id);
        return known(id);
      });
      if (!missing.size) return known;
      for (const id of missing) stamps.set(id, await activityProbe(dir, id));
    }
  },
});

/** The daemon ticks once a second; an unthrottled warning would be its own problem. */
function warnThrottled(message) {
  const now = Date.now();
  if (now - lastWarnedAt < WARN_INTERVAL_MS) return;
  lastWarnedAt = now;
  console.error(`[claude-wt] ${message}`);
}

/**
 * Нужны ли этому дампу отметки хуков со стороны читателя.
 *
 * Не нужны, когда `hasHookStamp` верно для каждой сессии: ранжировать тёзок
 * тогда нечем, кроме самого дампа, и `progressStamp` в ключе кэша — сетевой
 * stat каталога на V: в каждом тике демона — становится платой ни за что.
 * Пустой список сессий ничего не доказывает, поэтому считается «нужны».
 *
 * Калитка нарочно зовёт ту же функцию, что и `stampOf` в sessions-helpers.js,
 * а не повторяет её условие: `indexSessions` проваливается в пробу ровно
 * тогда, когда `hasHookStamp` лжёт «нет своей отметки», и если бы здесь стояло
 * своё, отдельно живущее условие, расхождение с `stampOf` было бы возможным
 * молча — то самое расхождение кэша с его настоящей зависимостью, которое уже
 * стоило пятнадцати минут потерянных окон (см. MAX_AGE_MS выше).
 */
function dumpNeedsHookStamps(dump) {
  const sessions = dumpSessions(dump);
  return sessions.length === 0 || !sessions.every(hasHookStamp);
}

/**
 * Read the ccfzf dump and index it. The file is re-read only when its mtime
 * changes: the daemon asks for the index once a second, the dump changes a few
 * times a day.
 *
 * Failure handling differs by kind, on purpose:
 * - the path cannot be stat'ed (V: unmounted) — keep serving the last index
 *   read from that same path, and only fall back to `{}` when we have nothing
 *   cached for it. Losing every session because a network drive blinked would
 *   be worse than a slightly stale index.
 * - the file is there but unreadable (truncated or half-written JSON) — cache
 *   an empty index for that mtime, so we neither re-parse it every tick nor
 *   keep serving data the file no longer contains.
 * Either way the tracker degrades to its own title history rather than throwing.
 *
 * В службе дамп берётся из хранилища (`net-reads.js`). `wanted` просит свежее
 * прямо сейчас, а ставит его только демон, у которого хранилища нет.
 */
function loadDump(filePath, progressDir = '', nowMs = Date.now(), wanted = false, { quietMissing = false } = {}) {
  if (!filePath) return EMPTY;
  const service = netReads();
  const net = wanted ? null : service;
  let observed;
  if (quietMissing && service) {
    if (!observedLocalPaths.has(service)) observedLocalPaths.set(service, new Set());
    observed = observedLocalPaths.get(service);
  }
  if (net) {
    return net.get(`${filePath}|${progressDir}`, (cache, at, aheadMs) => (
      dumpRules(cache, { filePath, progressDir, nowMs: at, quietMissing, observed, aheadMs })));
  }
  const cache = caches.get(filePath) ?? null;
  const next = runSync(dumpRules(cache, { filePath, progressDir, nowMs, wanted, quietMissing, observed }));
  if (next !== EMPTY) caches.set(filePath, next);
  return next;
}

/**
 * Заголовки живых сессий дампа - до выбора одной сессии на заголовок: в индексе
 * живую может перекрыть мёртвая тёзка (свежее по хуку или из другого дампа).
 */
function liveTitlesOf(dump) {
  return dumpSessions(dump)
    .filter(s => s?.live === true && s.title && s.kind !== 'background')
    .map(s => stripTitleDecoration(s.title));
}

/** Правила чтения дампа (`net-reads.js`); что при какой ошибке — у `loadDump`. */
function* dumpRules(cache, {
  filePath, progressDir, nowMs, wanted = false, quietMissing = false, observed, aheadMs = 0,
}) {
  let stat;
  try {
    stat = yield fileOps.stat(filePath);
    observed?.add(filePath);
  } catch (e) {
    // Местного дампа нет — пикер на этой машине не запускали: норма, а не
    // поломка, и жалоба шла бы в журнал каждые пять минут.
    if (quietMissing && e.code === 'ENOENT' && !cache?.path && !observed?.has(filePath)) return { ...EMPTY, optionalAbsent: true };
    if (!(quietMissing && e.code === 'ENOENT')) warnThrottled(`session dump unreachable (${filePath}): ${e.message}`);
    return cache ? { ...cache, optionalAbsent: false, bellMailReachable: false } : EMPTY;
  }
  // Индекс зависит не только от дампа: у спорных заголовков победителя выбирают
  // отметки хуков, а они меняются независимо. Каталог состояний меняет mtime
  // на каждую запись хука (временный файл + переименование), так что его
  // отметка — достаточный признак «пора пересобрать». Но только пока дамп сам
  // не несёт activityAt на каждую сессию — тогда пересборка зависит только от
  // дампа, и сетевой stat каталога состояний в ключе кэша ничего не решает.
  // Пока не известно, какой дамп придёт, — спрашиваем. Первое чтение после
  // старта процесса платит один stat, дальше ноль.
  const needStamp = !cache || cache.usesHookStamps !== false;
  const stamp = needStamp ? yield stampOp(progressDir) : 0;
  // `wanted` — тику попалось окно, чьего заголовка в индексе нет. Ждать срока
  // годности тогда незачем: сессию за этим окном завели секунды назад, и
  // пятнадцать секунд здесь — это пятнадцать секунд, которые окно простоит
  // непривязанным. Вхолостую спрос не возникает вовсе: окна не меняются часами.
  if (!wanted && cache && cache.bellMailReachable !== false && cache.mtimeMs === stat.mtimeMs
      && cache.stamp === stamp && nowMs - cache.readAt < MAX_AGE_MS - aheadMs) {
    return cache;
  }
  try {
    const { dump, cacheBypassed } = yield* readDump(filePath);
    const bellMailReadable = cacheBypassed && Array.isArray(dump?.sessions);
    const bellMailCandidates = bellMailReadable ? indexBellMailCandidates(dumpSessions(dump)) : new Map();
    const index = indexSessions(dump, progressDir ? yield probeOp(progressDir, dump) : undefined);
    return {
      path: filePath, mtimeMs: stat.mtimeMs, stamp, readAt: nowMs,
      index, agents: indexBackgroundAgents(dump), shells: indexShellSessions(dump), deploys: indexDeploys(dump),
      owners: indexProjectOwners(dump), tasks: indexTasks(dump), heads: indexHeads(dump), live: indexLive(dump), rows: indexRows(dump), leaves: indexLeaves(dump),
      bellMailCandidates, bellMailReadable,
      vendors: indexVendors(dump), contexts: indexContexts(dump), cacheAts: indexCacheAts(dump),
      liveTitles: liveTitlesOf(dump),
      usesHookStamps: dumpNeedsHookStamps(dump),
    };
  } catch (e) {
    warnThrottled(`session dump unreadable (${filePath}): ${e.message}`);
    return {
      path: filePath, mtimeMs: stat.mtimeMs, stamp, readAt: nowMs, ...emptyIndexes(), usesHookStamps: true,
      bellMailCandidates: cache?.bellMailCandidates ?? EMPTY.bellMailCandidates,
    };
  }
}

/** Title -> session, for binding a window to the session running in it. */
function loadSessionIndex(filePath, progressDir = '', nowMs = Date.now(), wanted = false) {
  return loadDump(filePath, progressDir, nowMs, wanted).index;
}

/**
 * Сессии с фоновой командой при законченном ходе (`shell` в дампе) — для
 * кнопки окна на панели задач. Из того же дампа и того же кэша, что индекс:
 * отставание то же — дамп плюс MAX_AGE_MS.
 */
function loadShellSessions(filePath, progressDir = '', nowMs = Date.now()) {
  return loadDump(filePath, progressDir, nowMs).shells;
}

/** Drop the cached dumps so the next loadSessionIndex re-reads from disk. */
function invalidateSessionIndex() {
  caches.clear();
  netReads()?.clear();
}

/**
 * Местный дамп ccfzf этой машины — его пишет агрегатор пикера, запущенный
 * здесь же (`~/.ccfzf.sessions.json`, то же умолчание, что у ccfzf и у
 * macos-windows-manager).
 */
function localDumpPath(home = os.homedir()) {
  return path.join(home, '.ccfzf.sessions.json');
}

/**
 * Источники индекса сессий по конфигу claudeWt: удалённый дамп
 * (`sessionsFile`, машина sshHost) и, при `features.localSource`, местный.
 *
 * Местный читается без `progressDir`: каталог состояний хуков — на V:, местных
 * сессий в нём не бывает, и проба `activityAt` была бы сетевым stat на каждую
 * сборку впустую.
 */
function sessionDumps(cfg, home = os.homedir()) {
  const out = [];
  if (cfg?.sessionsFile) out.push({ path: cfg.sessionsFile, progressDir: cfg.progressDir ?? '', local: false });
  if (cfg?.features?.localSource) out.push({ path: localDumpPath(home), progressDir: '', local: true });
  return out;
}

function loadAll(cfg, nowMs, wanted, home) {
  return sessionDumps(cfg, home).map(src => ({
    ...src,
    dump: loadDump(src.path, src.progressDir, nowMs, wanted, { quietMissing: src.local }),
  }));
}

/**
 * Индекс «заголовок → сессия» из всех источников конфига. Удалённый перебивает
 * местный на совпадении заголовка — правило macos-windows-manager: так трекер
 * вёл себя до второго источника, и окно ssh-сессии привязывается как раньше.
 * Цена — местная тёзка окна не получит.
 */
function loadSessionIndexFor(cfg, nowMs = Date.now(), wanted = false, home = os.homedir()) {
  return mergeField(loadAll(cfg, nowMs, wanted, home), 'index');
}

/** Поле кэша дампа из всех источников: местные, поверх — удалённые. */
function mergeField(all, field) {
  return mergeIndexes(all.filter(a => a.local).map(a => a.dump[field]), all.filter(a => !a.local).map(a => a.dump[field]));
}

/**
 * Индекс заголовков и владельцы (`loadProjectOwnersFor`) за один проход по
 * источникам: каждый проход — `stat` дампа на сетевом диске, а службы иконок
 * и кнопок панели задач спрашивают оба сразу.
 */
function loadSessionIndexAndOwnersFor(cfg, nowMs = Date.now(), home = os.homedir(), withBellMail = false) {
  const all = loadAll(cfg, nowMs, false, home);
  return {
    ...(withBellMail && { bellMailCandidates: mergeBellMailCandidates(
      all.filter(source => !(source.local && source.dump.optionalAbsent)).map(source => source.dump), nowMs,
    ) }),
    index: mergeField(all, 'index'), owners: mergeField(all, 'owners'), vendors: mergeField(all, 'vendors'),
    tasks: mergeField(all, 'tasks'), contexts: mergeField(all, 'contexts'),
  };
}

/**
 * id → `{vendor, agent}` строк чужого вендора (codex) из всех источников
 * (`indexVendors`); удалённый перебивает на том же id. Из того же кэша, что
 * индекс заголовков.
 */
function loadVendorsFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  return mergeField(loadAll(cfg, nowMs, false, home), 'vendors');
}

/**
 * Id codex-детей head из всех источников (`codexChildIds`): строки codex с
 * `headId`. Дополняют каталог `children` у доски, панели задач и звонка детей.
 */
function loadCodexChildIdsFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  const all = loadAll(cfg, nowMs, false, home);
  return codexChildIds(mergeField(all, 'vendors'), mergeField(all, 'heads'));
}

/**
 * Id осиротевших детей из всех источников (`orphanChildIds`): родитель не жив,
 * и в тихих режимах такой ребёнок горит и звенит как обычная сессия.
 */
function loadOrphanChildIdsFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  const all = loadAll(cfg, nowMs, false, home);
  return orphanChildIds(mergeField(all, 'live'), mergeField(all, 'heads'));
}

/**
 * Строка дампов по id (`indexRows`) с `live` (`indexLive`: `undefined` — не знаем);
 * нет сессии — `null`. Недоступный дамп не в счёт: по старому `live: false`
 * поднимать нечего, сессия могла уже запуститься. `fresh` — перечитать мимо кеша
 * (перед самим запуском); дамп, не открывшийся на `r+`, тогда тоже не в счёт —
 * клиент SMB мог отдать старое содержимое.
 */
function loadDumpSessionFor(cfg, id, { fresh = false, nowMs = Date.now(), home = os.homedir() } = {}) {
  const all = loadAll(cfg, nowMs, fresh, home)
    .filter(a => a.dump.bellMailReachable !== false && (!fresh || a.dump.bellMailReadable));
  const row = mergeField(all, 'rows')[id];
  return row ? { ...row, live: mergeField(all, 'live')[id] } : null;
}

/** Индекс заголовков и строки за один проход: тик демона не платит за второй `stat`. */
function loadSessionIndexAndRowsFor(cfg, nowMs = Date.now(), wanted = false, home = os.homedir()) {
  const all = loadAll(cfg, nowMs, wanted, home);
  return { index: mergeField(all, 'index'), rows: mergeField(all, 'rows') };
}

/** id → строка дампов (`indexRows`) всех источников. */
function loadSessionRowsFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  return mergeField(loadAll(cfg, nowMs, false, home), 'rows');
}

/** Заголовки живых сессий всех источников - имена, занятые для новой. */
function loadLiveTitlesFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  return new Set(loadAll(cfg, nowMs, false, home).flatMap(a => a.dump.liveTitles ?? []));
}

/**
 * Всё, что нужно списку сессий (`claudeWtSessions`): индекс заголовков, фоновые
 * агенты, сессии с фоновой командой, захваты выкатки, дерево head-сессий, проекты-владельцы
 * worktree, метки кеша промпта и вендоры (codex) с их состоянием из дампа. Тоже за один проход.
 */
function loadSessionSourcesFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  const all = loadAll(cfg, nowMs, false, home);
  return {
    index: mergeField(all, 'index'), agents: mergeField(all, 'agents'), shells: mergeShells(all),
    deploys: mergeField(all, 'deploys'),
    heads: mergeField(all, 'heads'), leaves: mergeField(all, 'leaves'), owners: mergeField(all, 'owners'),
    vendors: mergeField(all, 'vendors'), contexts: mergeField(all, 'contexts'), cacheAts: mergeField(all, 'cacheAts'),
    live: mergeField(all, 'live'),
  };
}

/** Фоновые агенты из всех источников; удалённый перебивает на том же родителе. */
function loadBackgroundAgentsFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  return mergeField(loadAll(cfg, nowMs, false, home), 'agents');
}

function mergeShells(all) {
  return new Set(all.flatMap(a => [...a.dump.shells]));
}

/** Сессии с фоновой командой из всех источников. */
function loadShellSessionsFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  return mergeShells(loadAll(cfg, nowMs, false, home));
}

/**
 * id сессии → каталог проекта-владельца (`projectCwd` дампа) из всех
 * источников; удалённый перебивает на том же id. Из того же кэша, что индекс
 * заголовков, — лишнего чтения дампа нет.
 */
function loadProjectOwnersFor(cfg, nowMs = Date.now(), home = os.homedir()) {
  return mergeField(loadAll(cfg, nowMs, false, home), 'owners');
}

export {
  loadSessionIndex, loadShellSessions, invalidateSessionIndex, loadDumpSessionFor,
  localDumpPath, sessionDumps, loadSessionIndexFor, loadSessionIndexAndRowsFor, loadSessionRowsFor, loadBackgroundAgentsFor, loadShellSessionsFor,
  loadProjectOwnersFor, loadLiveTitlesFor, loadSessionIndexAndOwnersFor, loadSessionSourcesFor, loadVendorsFor, loadCodexChildIdsFor, loadOrphanChildIdsFor,
};
