// src/claude-wt/dock/resume-answer.js
/**
 * Ответ закрытой сессии (Claude, Codex, Antigravity) из Answer (ADR 0006): поднять её свёрнутой, текст —
 * первым сообщением (`resumeClaudeSession`), и ждать, пока хук сдвинет `humanAt`.
 * Кадр и нажатие — в session-answers.js.
 *
 * Отметки идущих запусков — в памяти службы: пока запуск идёт (до 60 с), второго
 * окна нет; `opening` — та же защита, что у `claude-session-open`, в обе стороны. Обе величины `humanAt` — с часов pc-virt, свои не сравниваются.
 * `state.json` опрашивается только пока идёт запуск.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createProgressReader } from '../progress.js';
import { promptFromRequest, PROMPT_MAX_BYTES } from '../project-helpers.js';
import { isLocalCwd } from '../restore-helpers.js';
import { vendorOf } from '../vendors.js';

const CONFIRM_MS = 25_000;
const POLL_MS = 500;
const LAUNCH_HOLD_MS = 60_000;

const STARTING = 'сессия запускается';
const DELIVERED = 'ответ отправлен';
const MAYBE_ALIVE = 'сессия, возможно, ещё работает, а окна нет: сессия не поднята';
const TOO_LONG = `ответ длиннее ${PROMPT_MAX_BYTES} байт`;
const NO_STATE = 'состояние сессии не прочитано';
const NOT_STARTED = 'сессия не запущена';
const UNCONFIRMED = `сессия не подтвердила ответ за ${CONFIRM_MS / 1000} с: посмотрите на её окно`;

/** Файла состояния нет вовсе (хук чистит сессии старше 7 дней), а не диск молчит. */
function stateAbsent(dir, id) {
  try {
    fs.statSync(path.join(dir, `${id}.state.json`));
    return false;
  } catch (e) {
    return e.code === 'ENOENT' && fs.existsSync(dir);
  }
}

function createResumeAnswer({
  winMan, markBackground, now = Date.now, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }),
  readProgress = ((reader) => (dir, id, opts) => reader.read(dir, id, opts))(createProgressReader()),
  absent = stateAbsent, opening = new Map(),
}) {
  // sessionId → { at, before, sent, keys }
  const launches = new Map();
  const dir = () => winMan.getClaudeWtConfig().progressDir;
  const read = (id) => readProgress(dir(), id, { fresh: true });
  const running = (id) => {
    if (now() - launches.get(id)?.at >= LAUNCH_HOLD_MS) launches.delete(id);
    return launches.get(id);
  };

  const release = (keys) => keys.forEach((key) => opening.delete(key));

  /**
   * Строка дампа, если сессию можно поднять: агент поддерживает resumableAnswer, не местная,
   * процесс точно не жив — или `lost` (окно осталось, а агента нет).
   */
  function target(id, opts) {
    const s = winMan.claudeWtDumpSession?.(id, opts);
    return s && (s.live === false || s.lost) && vendorOf(s.vendor).resumableAnswer && !isLocalCwd(s.cwd) ? s : null;
  }

  /** Почему кадр сессии пока `none`: запуск идёт или удался, а окна ещё нет; `null` — не поэтому. */
  function status(id, open) {
    const launch = running(id);
    if (!launch) return null;
    launch.sent ||= (read(id)?.humanAt ?? 0) > launch.before;
    // У `lost` «окно есть» — ещё про мёртвое: пока дамп его так зовёт, второй Send поднял бы копию.
    if (launch.sent && open && !(launch.lost && target(id)?.lost)) {
      launches.delete(id);
      release(launch.keys);
      return null;
    }
    return launch.sent ? DELIVERED : STARTING;
  }

  /**
   * `since` — `humanAt` кадра: сдвинулся — на сообщение уже ответили (`stale`).
   * @returns {Promise<{result: 'sent'|'unclear'|'refused'|'stale', reason?: string, resumed?: boolean}>}
   */
  async function send(id, text, { since = 0 } = {}) {
    const refuse = (reason) => ({ result: 'refused', reason });
    if (running(id)) return refuse(STARTING);
    // Мимо кеша: кадр мог быть снят до того, как процесс запустился.
    const session = target(id, { fresh: true });
    if (!session) return refuse(MAYBE_ALIVE);
    // session-open зовёт сессию и по имени (tasks.md), поэтому ключей два.
    const keys = [id, session.title].filter(Boolean);
    // Имя, занятое нашим же запуском другой сессии, — тёзка, а не повтор.
    const namesake = [...launches.values()].some((l) => now() - l.at < LAUNCH_HOLD_MS && l.keys.includes(session.title));
    if ((namesake ? [id] : keys).some((key) => opening.get(key) > now())) return refuse(STARTING);
    const { promptB64 } = promptFromRequest(text);
    if (!promptB64) return refuse(TOO_LONG);
    const state = read(id);
    // Без прежнего `humanAt` старое значение сошло бы за подтверждение.
    if (!state && !absent(dir(), id)) return refuse(NO_STATE);
    const before = state?.humanAt ?? 0;
    if (before > since) return { result: 'stale' };
    // От `running` до отметки нет `await`: второе нажатие её уже видит.
    const launch = { at: now(), before, sent: false, keys, lost: session.lost === true };
    launches.set(id, launch);
    for (const key of keys) opening.set(key, launch.at + LAUNCH_HOLD_MS);
    let res;
    try {
      if (session.lost) {
        // Не закрылось — сессия поднимается рядом. Запуск скрытый: места окна ему не нужно.
        const closed = await winMan.closeDeadWindow({ id, title: session.title });
        if (!closed.closed) console.warn(`[claude-wt] ${id}: dead window is left: ${closed.reason}`);
      }
      res = await winMan.resumeClaudeSession({
        id, cwd: session.cwd, name: session.title || id, promptB64, background: true,
        // У сессии уже есть state.json: стартом отметка сочтёт только новее этого.
        markBackground: markBackground && ((sid, name) => markBackground(sid, name, { since: state?.updated })),
      });
    } catch (e) {
      res = { ok: false, reason: e.message };
    }
    if (!res?.ok) {
      launches.delete(id);
      release(keys);
      return refuse(`${NOT_STARTED}: ${res?.reason}`);
    }
    const until = now() + CONFIRM_MS;
    while (now() < until) {
      await sleep(POLL_MS);
      // `launch.sent` мог уже выставить `status` из соседнего кадра.
      if (launch.sent || (read(id)?.humanAt ?? 0) > before) {
        launch.sent = true;
        return { result: 'sent', resumed: true };
      }
    }
    return { result: 'unclear', reason: UNCONFIRMED };
  }

  return { target, status, send };
}

export { createResumeAnswer, stateAbsent };
