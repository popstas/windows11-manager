/**
 * Фоновые чтения сетевых файлов для службы (`node src/index.js mqtt`).
 *
 * Состояния, мета, дамп сессий и каталоги `children` и `heads` лежат на сетевом
 * диске. Синхронное чтение держит весь процесс: замер 2026-11-30 — 14% времени,
 * до 422 мс подряд. Поэтому в службе тики берут данные из памяти, а читает
 * диск фон. Сократить число чтений мало: при медленном диске службу остановит
 * и одно.
 *
 * Хранилище одно на процесс, включает его только служба (`startNetReads`).
 * Демон, CLI и тесты без этого вызова читают синхронно, как раньше.
 *
 * - Первое чтение каждого ключа синхронное. Иначе панель задач или звонок на
 *   один тик увидели бы сессию без состояния. «Файла нет» — тоже результат.
 * - Дальше ключ читается со своим периодом, пока его спрашивают: состояния и
 *   дамп — раз в секунду, мета — раз в 3 с, каталоги — раз в 5 с. О чём не
 *   спрашивали дольше `keepMs`, забывается. Нет спроса — нет и чтений.
 * - Файл не читается дважды одновременно. Новый проход ждёт, пока разберут
 *   очередь прошлого.
 * - Одновременных чтений не больше READ_LIMIT, считая зависшие: пул libuv
 *   (4 потока) общий с DNS и остальным `fs.promises`.
 * - Пока чтение висит, отдаётся последнее значение, и запись не забывается:
 *   иначе следующий запрос повис бы на том же файле уже синхронно.
 * - У каждого чтения свой номер, и результат старше применённого
 *   отбрасывается. Номер, а не время: чтение, начатое до `fresh` кнопок
 *   ответов и законченное после, вернуло бы на доску старый вопрос.
 */
import fs from 'node:fs';

const PASS_MS = 1000;
// В `children` и `heads` сотни файлов, а меняются они редко. Потребители и так
// берут эти списки раз в 15 с, так что новое может прийти ещё на 5 с позже.
const DIR_EVERY_MS = 5000;
const READ_LIMIT = 3;
const HUNG_MS = 5000;

// Самые редкие постоянные потребители (иконки, звонок, список детей)
// спрашивают раз в 15 с.
const MIN_KEEP_MS = 60_000;

// Возраст записи проверяется раз в период ключа, поэтому фон перечитывает её
// заранее. Без запаса срок правил (3 с, 15 с) вырос бы на целый период. Чаще
// периода ключ из-за запаса не читается.
const AHEAD_PERIODS = 1.5;

/**
 * Чтение через `r+`, мимо кеша клиента SMB: открытие с правом записи сервер
 * обслуживает заново, и приходит настоящий файл (подробно — progress.js).
 */
function readBypassingCache(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Операции, из которых собраны правила чтения. Правила — генератор: он отдаёт
 * операцию через `yield` и получает её результат или ошибку. Поэтому у
 * синхронного и фонового чтения правила одни и разойтись не могут.
 */
const fileOps = {
  stat: (file) => ({
    sync: () => fs.statSync(file),
    async: () => fs.promises.stat(file),
  }),
  read: (file) => ({
    sync: () => fs.readFileSync(file, 'utf8'),
    async: () => fs.promises.readFile(file, 'utf8'),
  }),
  list: (dir) => ({
    sync: () => fs.readdirSync(dir),
    async: () => fs.promises.readdir(dir),
  }),
  readBypassingCache: (file) => ({
    sync: () => readBypassingCache(file),
    async: async () => {
      const handle = await fs.promises.open(file, 'r+');
      try {
        return await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
    },
  }),
};

function runSync(rules) {
  let step = rules.next();
  while (!step.done) {
    let result;
    try {
      result = step.value.sync();
    } catch (e) {
      step = rules.throw(e);
      continue;
    }
    step = rules.next(result);
  }
  return step.value;
}

async function runAsync(rules) {
  let step = rules.next();
  while (!step.done) {
    let result;
    try {
      result = await step.value.async();
    } catch (e) {
      step = rules.throw(e);
      continue;
    }
    step = rules.next(result);
  }
  return step.value;
}

/** Срок памяти: втрое больше периода самого редкого потребителя. */
function keepMsFor(config) {
  const periods = [config?.homeassistant?.interval, config?.streamdock?.interval]
    .map((sec) => Number(sec) * 3000)
    .filter(Number.isFinite);
  return Math.max(MIN_KEEP_MS, ...periods);
}

function createStore({ log, keepMs, limit, hungMs, now }) {
  // Ключ → { key, rules, everyMs, wait, value, askedAt, started, applied,
  // distrusted, busy }. `wait` — сколько проходов осталось до чтения. Счёт
  // в проходах, а не в мс: проход на миллисекунды раньше срока откладывал бы
  // чтение на целый проход.
  const entries = new Map();
  const queue = [];
  // Идущие чтения: { name, since, reported }.
  const active = new Set();
  const reported = new Set();
  let stopped = false;

  const expired = (entry) => now() - entry.askedAt > keepMs;

  function apply(entry, number, value) {
    if (number <= entry.applied) return;
    entry.applied = number;
    entry.value = value;
    entry.distrusted = false;
  }

  function pump() {
    while (!stopped && active.size < limit && queue.length) start(queue.shift());
  }

  async function start({ name, run }) {
    const reading = { name, since: now(), reported: false };
    active.add(reading);
    try {
      await run();
    } catch (e) {
      const text = `сеть: ${name} не прочитано — ${e.message}`;
      if (!reported.has(text)) log(text, 'warn');
      reported.add(text);
    } finally {
      active.delete(reading);
      pump();
    }
  }

  async function refresh(entry) {
    try {
      if (expired(entry)) return;
      // С начала чтения, а не с постановки в очередь: после долгого ожидания
      // в ней следующее чтение пошло бы чаще периода.
      entry.wait = passesOf(entry.everyMs);
      const number = ++entry.started;
      const value = await runAsync(entry.rules(
        entry.distrusted ? null : entry.value, now(), entry.everyMs * AHEAD_PERIODS,
      ));
      if (!stopped) apply(entry, number, value);
    } finally {
      entry.busy = false;
    }
  }

  const passesOf = (everyMs) => Math.round(everyMs / PASS_MS);

  function add(key, rules, everyMs) {
    const entry = {
      key, rules, everyMs, wait: passesOf(everyMs), value: null, askedAt: now(),
      started: 0, applied: 0, distrusted: false, busy: false,
    };
    entries.set(key, entry);
    return entry;
  }

  return {
    /**
     * Значение ключа из памяти; незнакомый ключ читается сразу и синхронно.
     * `rules(прежняя запись или null, время, запас)` — правила чтения,
     * `everyMs` — период фона. Правила и период запоминаются с первого запроса.
     */
    get(key, rules, everyMs = PASS_MS) {
      let entry = entries.get(key);
      if (!entry) {
        const value = runSync(rules(null, now(), 0));
        entry = add(key, rules, everyMs);
        entry.value = value;
      }
      entry.askedAt = now();
      return entry.value;
    },

    /** Запись, прочитанная мимо хранилища: она новее всех начатых чтений. */
    put(key, rules, value, everyMs = PASS_MS) {
      const entry = entries.get(key) ?? add(key, rules, everyMs);
      apply(entry, ++entry.started, value);
      entry.askedAt = now();
    },

    /**
     * Прочитать мимо хранилища не вышло. Значение остаётся, но начатые раньше
     * чтения отбрасываются, а следующее не опирается на прежнюю запись.
     */
    distrust(key) {
      const entry = entries.get(key);
      if (!entry) return;
      entry.applied = ++entry.started;
      entry.distrusted = true;
    },

    /** Разовое чтение в том же лимите: Promise с его результатом. */
    once(name, run) {
      return new Promise((resolve, reject) => {
        queue.push({
          name,
          run: async () => {
            try {
              resolve(await run());
            } catch (e) {
              reject(e);
            }
          },
        });
        pump();
      });
    },

    /** Забыть всё: следующий запрос прочитает ключ заново и синхронно. */
    clear() {
      entries.clear();
    },

    pass() {
      for (const reading of active) {
        if (reading.reported || now() - reading.since < hungMs) continue;
        reading.reported = true;
        log(`сеть: чтение ${reading.name} зависло, отдаётся последнее значение`, 'warn');
      }
      for (const [key, entry] of entries) if (!entry.busy && expired(entry)) entries.delete(key);
      for (const entry of entries.values()) entry.wait -= 1;
      if (queue.length) return;
      for (const entry of entries.values()) {
        if (entry.busy || entry.wait > 0) continue;
        entry.busy = true;
        queue.push({ name: entry.key, run: () => refresh(entry) });
      }
      pump();
    },

    stop() {
      stopped = true;
      queue.length = 0;
      entries.clear();
    },
  };
}

let current = null;

/** Хранилище службы или `null`, если фон не включён: тогда читать синхронно. */
const netReads = () => current;

function* listRules(dir) {
  try {
    return { names: yield fileOps.list(dir) };
  } catch (error) {
    return { error };
  }
}

/**
 * Имена файлов сетевого каталога. При сбое бросает ошибку, а что с ней делать,
 * решает потребитель: доска держит прежний список детей, у звонка и иконок он
 * пустой. Поэтому в памяти лежит и ошибка.
 */
function listDir(dir) {
  const { names, error } = current
    ? current.get(`каталог ${dir}`, () => listRules(dir), DIR_EVERY_MS)
    : runSync(listRules(dir));
  if (error) throw error;
  return names;
}

/** Включить фоновые чтения. Зовёт только служба, до запуска своих тиков. */
function startNetReads({
  log, keepMs = MIN_KEEP_MS, limit = READ_LIMIT, hungMs = HUNG_MS, now = Date.now,
  setIntervalFn = setInterval, clearIntervalFn = clearInterval,
}) {
  const store = createStore({ log, keepMs, limit, hungMs, now });
  const timer = setIntervalFn(store.pass, PASS_MS);
  timer?.unref?.();
  current = store;
  return {
    stop() {
      clearIntervalFn(timer);
      store.stop();
      if (current === store) current = null;
    },
  };
}

export { startNetReads, netReads, keepMsFor, listDir, fileOps, runSync, runAsync, readBypassingCache };
