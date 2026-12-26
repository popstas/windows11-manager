/**
 * Наблюдатель входящих (Telegram, почта, …) в процессе службы.
 *
 * Новый `*.md` в корне папки inbox'а — новое окно терминала с сессией
 * (`openInboxSession`). Inbox'ы — список `claudeWt.inboxes` (telegram — элемент
 * `name: telegram`, `resolveInboxes`); оставшийся блок `claudeWt.telegramInbox`
 * не читается, на него одно предупреждение в журнале. У каждого своя папка, свой файл состояния и своя строка
 * в журнале (`[inbox:<name>]`), а очередь открытия общая: окна по-прежнему
 * открываются по одному, кто бы их ни прислал. Чистая часть — в
 * `../claude-wt/telegram-inbox-helpers.js`.
 *
 * Почему опрос, а не `fs.watch`: файл всё равно надо дождаться (размер и mtime
 * перестали меняться), то есть таймер нужен и с событиями; а опрос одного
 * локального каталога раз в три секунды — один `readdir` и по `stat` на файл.
 * Окна в цикле не перечисляются вовсе, бюджет опроса из AGENTS.md не задет.
 *
 * Конфиг перечитывается на каждом проходе (`getClaudeWtConfig()` сверяет mtime
 * файла), поэтому включение на машине не требует перезапуска трея.
 *
 * Каждый файл открывается один раз: имя пишется в файл состояния inbox'а
 * (`<name>-inbox.json` рядом с `claudeWt.statePath`, не в vault) **до**
 * запуска терминала. Упади служба
 * посреди запуска — окно, может быть, не откроется, но и пачкой при каждом
 * перезапуске не откроется тоже. На старте лежащие в корне файлы, которых нет в
 * состоянии, считаются новыми: скрипт на той стороне сразу уносит файл в
 * `processed/`, так что лежащий файл никто ещё не забрал. Открываются они по
 * одному, с паузой `gapMs` после того, как окно предыдущего нашлось. Окна по
 * умолчанию в фоне (`background`): со `skill` — свёрнуты и без кнопки на панели
 * задач, со `script` — видны, но фокус не берут.
 *
 * Пауза (`pause()` / `resume()`) — на время звонка. Живёт только в памяти
 * службы и не переживает перезапуск: после него наблюдатель снова работает.
 * На паузе проход не читает ни конфиг, ни каталоги, а очередь не открывает
 * новых окон (окно, которое уже открывается, доводится до конца). Файлы,
 * пришедшие на паузе, в состояние не попадают: с `resume()` они открываются
 * как обычные новые, ничего не теряется.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  inboxRemoteFile,
  inboxSessionNameFor,
  inboxSkillFor,
  inboxTemplateFor,
  keepRetriedOf,
  keepSessionsOf,
  legacyTelegramInboxWarning,
  parseInboxState,
  planInboxRetry,
  RETRY_MAX_AGE_MS,
  planInboxTick,
  pruneProcessed,
  resolveInboxes,
  serializeInboxState,
  uniqueSessionName,
} from '../claude-wt/telegram-inbox-helpers.js';
import { clockLabel, MAX_PAUSE_MINUTES } from '../claude-wt/inbox-pause-helpers.js';
import { renameWithRetry } from '../rename-retry.js';

const tagOf = name => `[inbox:${name}]`;

// Отложенный повтор (окно не проверилось, отметка не записалась) пробуют снова не раньше.
const RETRY_HOLD_MS = 60 * 1000;

const defaultFs = {
  listDir(dir) {
    const out = [];
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!d.isFile()) {
        out.push({ name: d.name, isFile: false });
        continue;
      }
      // Временный файл syncthing переименовывается между readdir и stat —
      // такой просто пропускаем: на следующем проходе он уже под своим именем.
      try {
        const st = fs.statSync(path.join(dir, d.name));
        out.push({ name: d.name, isFile: true, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        // исчез — не беда
      }
    }
    return out;
  },
  readText(file) {
    return fs.readFileSync(file, 'utf8');
  },
  fileExists(file) {
    return fs.existsSync(file);
  },
  readState(file) {
    try {
      return parseInboxState(fs.readFileSync(file, 'utf8'));
    } catch {
      return { processed: {}, sessions: {} };
    }
  },
  writeState(file, state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, serializeInboxState(state));
    renameWithRetry(tmp, file);
  },
};

/**
 * Завести наблюдатель всех inbox'ов. Возвращает
 * `{ stop(), tick(), idle(), pause(), resume(), pauseState() }`
 * всегда — без включённых inbox'ов он просто ничего не делает на проходе.
 *
 * Список перечитывается на каждом проходе: inbox, появившийся в конфиге,
 * начинает работать без перезапуска, пропавший — замолкает. Память каждого
 * (`seen`, файл состояния, что уже сказано в журнал) живёт в своей записи по
 * имени.
 *
 * `tick()` наружу — для тестов: проход целиком, без таймера.
 */
function startInboxes({ winMan, log, deps = {} }) {
  const {
    io = defaultFs,
    now = Date.now,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    schedule = (fn, ms) => setTimeout(fn, ms),
    cancel = clearTimeout,
    autostart = true,
    onPause = () => {},
    markBackground,
  } = deps;

  let stopped = false;
  let timer = null;
  const records = new Map();
  const queue = [];
  let draining = null;
  let lastErrors = '';
  let legacyWarned = false;
  // Пауза: null — нет, Infinity — до resume(), иначе epoch ms конца.
  let pausedUntil = null;

  const recordOf = (name) => {
    let r = records.get(name);
    if (!r) {
      r = {
        name,
        tag: tagOf(name),
        seen: new Map(),
        reported: new Set(),
        busy: new Set(),
        // Повтор, отложенный до срока (epoch ms): имя файла → когда можно снова.
        hold: new Map(),
        state: null,
        statePath: '',
        lastProblem: null,
        lastListError: null,
        wasEnabled: false,
      };
      records.set(name, r);
    }
    return r;
  };

  /** Записать состояние; `false` — не записалось (причина в журнале). */
  const persist = (r) => {
    try {
      io.writeState(r.statePath, r.state);
      return true;
    } catch (e) {
      log(`${r.tag} cannot write ${r.statePath}: ${e.message}`, 'error');
      return false;
    }
  };

  // Окно ищется по заголовку, а заголовок — имя сессии: имена, выданные
  // любым inbox'ом, заняты для всех.
  const usedSessionNames = () => {
    const used = new Set();
    for (const r of records.values()) {
      for (const n of Object.values(r.state?.sessions ?? {})) used.add(n);
    }
    return used;
  };

  /**
   * Открыть окно на файл. `retry` — повтор потерянного окна: то же имя сессии,
   * что выдали в первый раз (его окно мы и проверили на «живое»), а память
   * о файле не трогаем — повтор не новый файл.
   */
  async function openOne(r, name, cfg, { retry = false } = {}) {
    // Текст читается, только если шаблону нужен `{task}`: файл локальный и
    // уже устоялся (settleMs), но лишний read на каждую пересылку незачем.
    let text = null;
    if (inboxTemplateFor(cfg, name).includes('{task}')) {
      try {
        text = io.readText(path.join(cfg.dir, name));
      } catch (e) {
        log(`${r.tag} ${name}: cannot read for {task}: ${e.message}`, 'warn');
      }
    }
    // Каноническое имя (без -2/-3) считается и при повторе: `once` ищет по нему
    // живую сессию, а выданное имя повтор берёт прежнее.
    const named = inboxSessionNameFor(name, cfg, text);
    if (!retry && named.warning) log(`${r.tag} ${name}: ${named.warning}`, 'warn');
    const wanted = named.name;
    const sessionName = retry ? r.state.sessions[name] : uniqueSessionName(wanted, usedSessionNames());
    const file = inboxRemoteFile(cfg.fileDir, name);
    if (!retry) {
      r.state.processed = { ...r.state.processed, [name]: now() };
      r.state.sessions = { ...r.state.sessions, [name]: sessionName };
      persist(r);
    }
    // Файл пролежит в корне, пока скрипт на той стороне не унесёт его в
    // processed/, — «пропущен: уже открыт» про только что открытый не пишем.
    r.reported.add(name);
    log(`${r.tag} ${retry ? 'retry' : 'open'} ${name} as ${sessionName} (${file})`);
    const params = {
      file, name: sessionName, cwd: cfg.cwd, script: cfg.script, terminal: cfg.terminal,
      background: cfg.background,
    };
    // Без скрипта — spec для `claude-wt inbox open`: скилл выбран здесь, по
    // отправителю, а не на той стороне.
    if (!cfg.script) {
      Object.assign(params, {
        inbox: r.name,
        skill: inboxSkillFor(cfg, name),
        canonicalName: wanted,
        once: cfg.once,
        processedDir: cfg.processedDir,
        duplicatesDir: cfg.duplicatesDir,
        log: cfg.log,
        // Скрытому запуску нужна отметка службы прятания кнопок.
        markBackground,
        // Повтор: команда не откроет файл, которого уже нет в корне pc-virt.
        ...(retry ? { retry: true } : {}),
      });
    }
    let res;
    try {
      res = await winMan.openInboxSession(params);
    } catch (e) {
      res = { ok: false, reason: e.message };
    }
    if (!res?.ok) {
      log(`${r.tag} failed to open ${name}: ${res?.reason ?? 'unknown error'} (${retry ? 'retry was the last one' : 'marked as opened, retried once in 10 min if the file stays'})`, 'error');
    } else if (!res.focused) {
      log(`${r.tag} ${sessionName}: window did not show up in time`, 'warn');
    }
  }

  /**
   * Повтор потерянного окна, у самой очереди: за время ожидания в ней файл
   * мог уйти из корня или состариться, а окно — появиться. Отметка «повтор
   * был» пишется здесь, прямо перед запуском: упади служба раньше — повтор
   * не потерян, не запишись состояние — запуска нет (иначе после рестарта
   * он повторился бы снова).
   */
  async function retryOne(r, name, cfg) {
    const sessionName = r.state.sessions[name];
    const at = r.state.processed[name];
    // Конфиг успел поменять файл состояния — это уже чужая память.
    if (r.statePath !== cfg.statePath
      || !io.fileExists(path.join(cfg.dir, name)) || !(now() - at <= RETRY_MAX_AGE_MS)) {
      log(`${r.tag} ${name}: left the inbox or is too old while queued, no retry`);
      return;
    }
    // Не удалось узнать, жива ли сессия, или записать отметку, — повтор не
    // потрачен: через минуту тот же файл снова встанет в очередь.
    const defer = () => r.hold.set(name, now() + RETRY_HOLD_MS);
    let live = null;
    try {
      if (typeof winMan.isInboxSessionLive === 'function') live = winMan.isInboxSessionLive(sessionName);
    } catch (e) {
      log(`${r.tag} ${name}: cannot check session ${sessionName}: ${e.message}`, 'warn');
    }
    if (live === null) {
      defer();
      return;
    }
    if (live) {
      // Живая сессия — повтора не будет, и на диск это не пишется: файл
      // состояния остаётся таким, каким его писала прошлая версия. Проверяется
      // файл один раз за жизнь службы (запись уходит вместе с файлом из корня).
      r.hold.set(name, Infinity);
      log(`${r.tag} ${name}: still in the inbox, but session ${sessionName} is alive, no retry`);
      return;
    }
    const before = r.state.retried;
    r.state.retried = { ...before, [name]: now() };
    if (!persist(r)) {
      r.state.retried = before;
      log(`${r.tag} ${name}: retry skipped, the mark could not be saved`, 'error');
      defer();
      return;
    }
    await openOne(r, name, cfg, { retry: true });
  }

  async function drain() {
    // Пауза проверяется и перед очередным файлом, и после gapMs: уже
    // открывающееся окно доводится до конца, остальные ждут resume().
    while (queue.length && !stopped && pausedUntil === null) {
      const { r, name, cfg, retry } = queue.shift();
      if (retry) await retryOne(r, name, cfg);
      else await openOne(r, name, cfg);
      r.busy.delete(name);
      if (queue.length && !stopped) await sleep(cfg.gapMs);
    }
    draining = null;
  }

  // Не на паузе и не пусто: иначе drain() вернулся бы синхронно, до присваивания.
  const kick = () => {
    if (draining || !queue.length || stopped || pausedUntil !== null) return;
    draining = drain().catch((e) => {
      draining = null;
      log(`[inbox] queue failed: ${e.message}`, 'error');
    });
  };

  const disable = (r) => {
    if (r.wasEnabled) log(`${r.tag} disabled`);
    r.wasEnabled = false;
  };

  /** Проход одного inbox'а; ответ — через сколько его хочется опросить снова. */
  function tickOne(r, cfg, problem) {
    if (!cfg.enabled) {
      disable(r);
      return cfg.pollMs;
    }
    if (problem) {
      if (problem !== r.lastProblem) log(`${r.tag} not started: ${problem}`, 'warn');
      r.lastProblem = problem;
      r.wasEnabled = false;
      return cfg.pollMs;
    }
    r.lastProblem = null;
    if (!r.wasEnabled) log(`${r.tag} watching ${cfg.dir} every ${cfg.pollMs}ms, state: ${cfg.statePath}`);
    r.wasEnabled = true;

    if (!r.state || r.statePath !== cfg.statePath) {
      r.statePath = cfg.statePath;
      r.state = io.readState(r.statePath);
    }

    let entries;
    try {
      entries = io.listDir(cfg.dir);
      r.lastListError = null;
    } catch (e) {
      if (e.message !== r.lastListError) log(`${r.tag} cannot read ${cfg.dir}: ${e.message}`, 'warn');
      r.lastListError = e.message;
      return cfg.pollMs;
    }

    const t = now();
    const plan = planInboxTick({
      entries, now: t, seen: r.seen, processed: r.state.processed, busy: r.busy, reported: r.reported, settleMs: cfg.settleMs,
    });
    r.seen = plan.seen;
    r.reported = plan.reported;
    for (const { name, reason } of plan.skipped) log(`${r.tag} skip ${name}: ${reason}`);

    const pruned = pruneProcessed(r.state.processed, plan.present, t);
    if (Object.keys(pruned).length !== Object.keys(r.state.processed).length) {
      r.state.processed = pruned;
      // Выданное имя забывается вместе с файлом: дальше повтор ему не грозит.
      r.state.sessions = keepSessionsOf(r.state.sessions, pruned);
      r.state.retried = keepRetriedOf(r.state.retried, pruned);
      persist(r);
    }

    // Отложенное и «сессия жива» помнится, пока файл лежит в корне.
    for (const held of r.hold.keys()) if (!plan.present.has(held)) r.hold.delete(held);

    // Окно потерялось: файл всё ещё в корне через 10 минут. Один раз на файл —
    // отметка пишется до очереди, как и отметка об открытии.
    const due = planInboxRetry({
      processed: r.state.processed, sessions: r.state.sessions, retried: r.state.retried,
      present: plan.present, now: t,
      busy: new Set([...r.busy, ...[...r.hold].filter(([, until]) => until > t).map(([n]) => n)]),
    });
    if (due.length) {
      for (const name of due) {
        log(`${r.tag} ${name}: still in the inbox, opened ${Math.round((t - r.state.processed[name]) / 60000)} min ago, retrying once`, 'warn');
        r.busy.add(name);
        queue.push({ r, name, cfg, retry: true });
      }
      kick();
    }

    if (plan.ready.length) {
      const waiting = queue.length + plan.ready.length;
      if (waiting > 1) log(`${r.tag} ${waiting} files queued, opening one by one`, 'warn');
      for (const name of plan.ready) {
        r.busy.add(name);
        queue.push({ r, name, cfg });
      }
      kick();
    }
    return cfg.pollMs;
  }

  const pauseState = () => ({
    paused: pausedUntil !== null,
    until: Number.isFinite(pausedUntil) ? pausedUntil : null,
  });

  // Подписчик не должен ломать паузу: его падение только в журнал.
  const notify = () => {
    try {
      onPause(pauseState());
    } catch (e) {
      log(`[inbox] onPause failed: ${e.message}`, 'error');
    }
  };

  // Снять паузу (по resume() или по сроку): журнал, очередь дальше, onPause.
  function lift() {
    pausedUntil = null;
    log(`[inbox] resumed, ${queue.length} files queued`);
    kick();
    notify();
  }

  function pause(minutes = null) {
    if (minutes != null && !(Number.isFinite(minutes) && minutes > 0 && minutes <= MAX_PAUSE_MINUTES)) {
      throw new TypeError(`pause: minutes must be a positive number up to ${MAX_PAUSE_MINUTES}, got ${minutes}`);
    }
    // Целое: трей читает until как i64, дробное он не разберёт.
    pausedUntil = minutes == null ? Infinity : Math.round(now() + minutes * 60000);
    log(minutes == null
      ? '[inbox] paused until resumed'
      : `[inbox] paused for ${minutes} min (until ${clockLabel(pausedUntil)})`);
    notify();
    return pauseState();
  }

  function resume() {
    if (pausedUntil === null) return pauseState();
    lift();
    // Проход — на следующем обороте цикла, а не в запросе: сбой чтения конфига
    // или каталога уйдёт в try/catch цикла, а не в ответ на resume.
    if (!stopped) {
      if (timer) cancel(timer);
      timer = schedule(loop, 0);
    }
    return pauseState();
  }

  function tick() {
    // Срок сверяется с часами на каждом проходе: проспанная пауза кончается
    // на ближайшем, а не «через оставшиеся минуты».
    if (pausedUntil !== null && now() >= pausedUntil) {
      log('[inbox] pause expired');
      lift();
    }
    if (pausedUntil !== null) return 3000;

    let claude;
    try {
      claude = winMan.getClaudeWtConfig();
    } catch {
      // Конфиг не прочитался — память inbox'ов не трогаем, ждём следующего прохода.
      return 3000;
    }
    // Один раз, пока блок лежит в конфиге: вернётся, если его убрали и вписали снова.
    const legacyWarning = legacyTelegramInboxWarning(claude);
    if (legacyWarning && !legacyWarned) log(`[inbox] ${legacyWarning}`, 'warn');
    legacyWarned = Boolean(legacyWarning);
    const { inboxes, errors } = resolveInboxes(claude);
    const errorsKey = errors.join('\n');
    if (errorsKey !== lastErrors) for (const e of errors) log(`[inbox] ${e}`, 'error');
    lastErrors = errorsKey;

    // Общий таймер — по самому частому inbox'у: лишний readdir редкому не
    // вредит, файл всё равно открывается по settleMs, а не по числу проходов.
    let next = Infinity;
    const active = new Set();
    // Без шаблона `launchInboxSpec` (или без `{specB64}` в нём) окно не откроется, а файл уже был бы
    // записан открытым: inbox со skill не стартует, пока шаблона нет.
    const specArgs = claude?.launchInboxSpec?.args;
    const specTemplate = Array.isArray(specArgs) && specArgs.some(a => String(a).includes('{specB64}'));
    for (const { name, cfg, problem: configProblem } of inboxes) {
      active.add(name);
      const r = recordOf(name);
      const problem = configProblem ?? (!cfg.script && !specTemplate ? 'claudeWt.launchInboxSpec.args is empty or has no {specB64}' : null);
      try {
        next = Math.min(next, tickOne(r, cfg, problem));
      } catch (e) {
        log(`${r.tag} tick failed: ${e.message}`, 'error');
        next = Math.min(next, cfg.pollMs);
      }
    }
    // Inbox пропал из конфига (или отсеян как повтор) — замолкает, как
    // выключенный. Запись с памятью остаётся: файлы, уже стоящие в очереди,
    // откроются и запишутся в его состояние, а вернись он — продолжит с ней.
    for (const r of records.values()) {
      if (!active.has(r.name)) disable(r);
    }
    return Number.isFinite(next) ? next : 3000;
  }

  const loop = () => {
    if (stopped) return;
    let next = 3000;
    try {
      next = tick();
    } catch (e) {
      log(`[inbox] tick failed: ${e.message}`, 'error');
    }
    if (!stopped) timer = schedule(loop, next);
  };

  if (autostart) timer = schedule(loop, 0);

  return {
    tick,
    pause,
    resume,
    pauseState,
    idle: () => draining ?? Promise.resolve(),
    stop() {
      stopped = true;
      if (timer) cancel(timer);
    },
  };
}

export { startInboxes, defaultFs };
