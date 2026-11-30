import fs from 'node:fs';
import path from 'node:path';
import { normalizeProgress, settleStale } from './progress-helpers.js';
import { fileOps, netReads, runSync } from './net-reads.js';

// Кэш на файл: { mtimeMs, readAt, value }. Пикер опрашивает список раз в
// секунду, а каталог состояний лежит на сетевом диске — перечитывать
// неизменившийся файл на каждый тик значит платить сетевым вводом-выводом за
// одни и те же байты.
let cache = new Map();
let cachedDir = '';

// Одного mtime на сетевом диске мало.
//
// Замерено 2026-08-02: хук сменил состояние сессии на V: в 00:42:30, свежий
// процесс видел и новую отметку, и новое содержимое, а долгоживущий продолжал
// получать от statSync() прежнюю отметку минутами — клиент SMB отдавал ему
// закэшированные атрибуты. Сравнение mtime при этом проходит, а под ним уже
// другое: панель показывала работающего агента там, где он спрашивал разрешение.
//
// Поэтому у записи есть ещё и срок годности. Файлы по три сотни байт, и их
// столько же, сколько слотов; перечитывание случается не чаще раза в MAX_AGE_MS
// и живёт рядом с getWindows() (31 мс) в том же вызове — на его фоне это ничего
// не стоит.
const MAX_AGE_MS = 3000;

// Второй обман того же диска — устаревшее содержимое при свежем mtime.
//
// Замерено 2026-11-15 на nb: хук перевёл сессию в idle в 17:24:24, а чтение
// V:/.claude/claude-wt/<id>.state.json и через пять минут отдавало прежний
// active — причём и свежему процессу, не только долгоживущему; statSync при
// этом уже показывал новый mtime. Кнопка WezTerm на панели задач горела
// зелёным у сессии, которая давно ждала. Хук пишет файл через временный и
// rename на самом pc-virt, мимо Samba; держатель oplock на старом файле (клиент
// SMB на nb) об этом не узнаёт и продолжает отдавать по тому же пути старое
// содержимое. Открытие на запись (`r+`) тот кэш обойти не может — сервер
// открывает путь заново, и приходит настоящий файл.
//
// Узнать устаревшее можно по самому файлу: хук ставит `updated` в момент
// записи, так что у честного файла mtime и `updated` расходятся на доли
// секунды. Расхождение больше STALE_CONTENT_S — перечитать через `r+`.
const STALE_CONTENT_S = 5;

function readBypassingCache(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

const bypassCache = (file) => ({
  sync: () => readBypassingCache(file),
  async: async () => {
    const handle = await fs.promises.open(file, 'r+');
    try {
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  },
});

const stateFile = (dir, id) => path.join(dir, `${id}.state.json`);

/**
 * Правила чтения одного файла (`net-reads.js`): прежняя запись `hit`, если она
 * ещё годна, иначе прочитанная заново. `null` — файла нет. Правила срока и
 * устаревшего содержимого — выше. `aheadMs` — на сколько раньше срока
 * перечитывать.
 */
function* entryRules(hit, dir, id, nowMs, aheadMs = 0) {
  const file = stateFile(dir, id);
  let stat;
  try {
    stat = yield fileOps.stat(file);
  } catch {
    // Файла нет — у сессии просто не установлен хук, это не ошибка.
    return null;
  }
  if (hit && hit.mtimeMs === stat.mtimeMs && nowMs - hit.readAt < MAX_AGE_MS - aheadMs) return hit;
  let value = null;
  try {
    value = normalizeProgress(JSON.parse(yield fileOps.read(file)));
    if (value && stat.mtimeMs / 1000 - value.updated > STALE_CONTENT_S) {
      try {
        const fresh = normalizeProgress(JSON.parse(yield bypassCache(file)));
        if (fresh && fresh.updated > value.updated) {
          // Редкое событие и единственное живое доказательство, что кэш
          // клиента SMB снова соврал, — в журнал.
          console.warn(`[claude-wt] ${id}.state.json: прочитано устаревшее `
            + `(${value.state}, updated ${value.updated}), через r+ — ${fresh.state}, updated ${fresh.updated}`);
          value = fresh;
        }
      } catch { /* нет права на запись или файл пишется — что прочли, то и есть */ }
    }
  } catch {
    // Хук пишет через временный файл и rename, так что рваного JSON быть не
    // должно; если он всё же случился — запомнить пустоту для этого mtime
    // дешевле, чем разбирать те же байты каждую секунду.
    value = null;
  }
  return { mtimeMs: stat.mtimeMs, readAt: nowMs, value };
}

const netRules = (dir, id) => (hit, nowMs, aheadMs) => entryRules(hit, dir, id, nowMs, aheadMs);

/**
 * Состояния агента для перечисленных сессий. Залипшая `active` отдаётся как
 * `idle` (`settleStale`): правило стоит на выходе, а не в кеше, поэтому запись
 * стареет и без нового чтения файла.
 *
 * Читаются только файлы известных сессий, а не весь каталог: файлов там
 * накапливается по одному на каждую сессию за неделю, а интересны всегда те
 * несколько, что есть в слотах. Заодно это отсекает мусор и чужие имена.
 *
 * Вызывать **только** из view-слоя (когда открыт пикер) и никогда из тика
 * демона: тик ходит раз в секунду, каталог лежит на V:, и периодические
 * обращения к сети — ровно тот источник паразитной нагрузки, за который в
 * этом проекте уже заплачено (см. claude-wt polling budget в AGENTS.md).
 *
 * В службе записи берутся из хранилища (`net-reads.js`), там они исходные:
 * по ним же решают кнопки ответов. `oneOff` — разовый вызов по сотням сессий:
 * он читает мимо хранилища, чтобы не завести их ежесекундный опрос.
 */
function loadProgress(dir, sessionIds, nowMs = Date.now(), { oneOff = false } = {}) {
  if (!dir || !sessionIds?.length) return {};
  const net = oneOff ? null : netReads();
  if (net) {
    const found = {};
    for (const id of sessionIds) {
      const entry = net.get(stateFile(dir, id), netRules(dir, id));
      if (entry?.value) found[id] = settleStale(entry.value, nowMs / 1000);
    }
    return found;
  }
  // Смена каталога в конфиге обесценивает всё, что накоплено по старому пути.
  if (cachedDir !== dir) {
    cache = new Map();
    cachedDir = dir;
  }
  const out = {};
  const alive = new Set();
  for (const id of sessionIds) {
    alive.add(id);
    const entry = runSync(entryRules(cache.get(id), dir, id, nowMs));
    if (!entry) {
      cache.delete(id);
      continue;
    }
    cache.set(id, entry);
    if (entry.value) out[id] = settleStale(entry.value, nowMs / 1000);
  }
  // Сессии, о которых больше не спрашивают, из кэша уходят: иначе он растёт
  // на каждую когда-либо виденную сессию за всё время работы процесса.
  for (const id of [...cache.keys()]) if (!alive.has(id)) cache.delete(id);
  return out;
}

/**
 * Чтение одной сессии со своим кешем на один файл.
 *
 * `loadProgress` с одним id выбросил бы из общего кеша остальные сессии, и
 * другие части службы чаще читали бы `V:`. Здесь кеш свой, правила чтения те
 * же. Но залипшая `active` остаётся `active`: по этой записи кнопки ответов
 * решают, печатать ли в терминал, и молчащий агент может ещё работать.
 *
 * `fresh` — для решения «печатать ли»: всегда `r+` мимо кеша клиента SMB. Не
 * открылось или не разобралось — `null` без обычного чтения: по старым данным
 * печатать нельзя. Прочитанное остаётся и в кеше — следующий опрос доски
 * покажет то же, по чему принято решение.
 *
 * В службе вместо своего кеша — общее хранилище (`net-reads.js`): чужие id из
 * него никого не вытесняют. `fresh` и там синхронный. Его результат новее
 * любого начатого раньше фонового чтения (`put`), а после неудачи им нельзя
 * верить (`distrust`).
 */
function createProgressReader() {
  let key = '';
  let entry = null;

  function readFresh(dir, id) {
    const file = stateFile(dir, id);
    const net = netReads();
    entry = null;
    try {
      const value = normalizeProgress(JSON.parse(readBypassingCache(file)));
      entry = { mtimeMs: fs.statSync(file).mtimeMs, readAt: Date.now(), value };
      net?.put(file, netRules(dir, id), entry);
      return value;
    } catch {
      net?.distrust(file);
      return null;
    }
  }

  return {
    read(dir, sessionId, { fresh = false } = {}) {
      if (!dir || !sessionId) return null;
      const next = path.join(dir, sessionId);
      if (next !== key) {
        key = next;
        entry = null;
      }
      if (fresh) return readFresh(dir, sessionId);
      const net = netReads();
      entry = net
        ? net.get(stateFile(dir, sessionId), netRules(dir, sessionId))
        : runSync(entryRules(entry, dir, sessionId, Date.now()));
      return entry?.value ?? null;
    },
  };
}

/**
 * Отметка каталога состояний — по ней решают, не пора ли пересобрать индекс
 * сессий.
 *
 * Хук пишет через временный файл и переименование, а это меняет mtime самого
 * каталога. Один stat в тик — столько же, сколько уже стоит проверка дампа.
 */
function progressStamp(dir) {
  if (!dir) return 0;
  try {
    return fs.statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Когда сессия последний раз подавала признаки жизни по данным хука, в
 * epoch-секундах. Ноль — про эту сессию хук ничего не писал.
 *
 * Берётся mtime файла, а не поле внутри: содержимое читать незачем, а stat на
 * сетевом диске в разы дешевле. Вызывается только для сессий, чей заголовок
 * делят несколько кандидатов, — то есть обычно ни разу за тик.
 */
function activityAt(dir, id) {
  if (!dir || !id) return 0;
  try {
    return Math.floor(fs.statSync(stateFile(dir, id)).mtimeMs / 1000);
  } catch {
    return 0;
  }
}

/** То же без блокировки — для фоновой сборки индекса. */
async function activityProbe(dir, id) {
  if (!dir || !id) return 0;
  try {
    return Math.floor((await fs.promises.stat(stateFile(dir, id))).mtimeMs / 1000);
  } catch {
    return 0;
  }
}

export * from './progress-helpers.js';
export { loadProgress, createProgressReader, progressStamp, activityAt, activityProbe };
