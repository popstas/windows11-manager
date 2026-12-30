/**
 * Прятание кнопок погашенных сессий с панели задач:
 * `claude-taskbar-hide {sessions}` — набор от пикера (раз в 5 минут),
 * `claude-window-taskbar {id, taskbar: 'hide'|'show'|'background'|null}` — явная
 * отметка из claude-wt CLI (`background` ещё и сворачивает окно), `claude-taskbar-show-all {}` — вернуть все кнопки (пункт
 * трея), `claude-taskbar-release {startedAt}` — вернуть все кнопки, сохранив
 * отметки, и больше не прятать (трей, перед kill-ом службы). Доступны по http
 * (`/claude-wt/...`) и по MQTT `<base>/<команда>` — кроме release: он только
 * по http (`HTTP_ONLY_COMMANDS` в service.js).
 *
 * `startedAt` у release — мс старта процесса CLI. Служба, поднявшаяся позже,
 * его отклоняет: трей мог не дождаться release, человек — поднять службу
 * заново, и запоздалый POST выключил бы прятание у свежей службы.
 */
import { parseIdPayload } from './claude-commands.js';
import { isSessionUuid } from '../claude-wt/session-name-helpers.js';

function taskbarHideCommands({ store, service, bellMail, log }) {
  let lastCount = null;

  async function stopMail() {
    try {
      await bellMail?.stop({ explicit: true });
    } catch (error) {
      const message = `bell-mail: taskbar-release: ${error.message}`;
      log(message, 'error');
      return { ok: false, httpStatus: 500, error: message };
    }
  }

  return {
    // В журнал — только при смене числа: пикер повторяет набор каждые пять минут.
    async 'claude-taskbar-hide'(payload) {
      const count = service.setSet(payload) ?? 0;
      if (count !== lastCount) {
        lastCount = count;
        log(`claude-wt taskbar hide: ${count} session(s)`);
      }
      return service.isReleased?.() ? { ok: true, count, released: true } : { ok: true, count };
    },
    async 'claude-window-taskbar'(payload) {
      const body = parseIdPayload(payload);
      const { id, taskbar } = body;
      if (!id || !isSessionUuid(id)) return { ok: false, reason: 'bad id' };
      if (![null, 'hide', 'show', 'background'].includes(taskbar)) {
        return { ok: false, reason: 'need hide, show, background or null' };
      }
      try {
        // auto может прийти между регистрацией и первым тиком с новым дампом.
        if (taskbar === null && store.ids?.().some(key => store.get(key)?.pendingAgent)) service.tick();
        store.set(id, taskbar);
      } catch (e) {
        log(`claude-wt window taskbar ${id}: не записано: ${e.message}`, 'error');
        return { ok: false, reason: e.message };
      }
      service.tick();
      // После тика: окно сессии служба узнаёт на нём.
      if (taskbar === 'background') service.minimize(id);
      const status = service.statusOf(id);
      log(`claude-wt window taskbar ${id}: ${taskbar ?? 'снята'} (${status.applied ? 'applied' : status.reason})`);
      return { ok: true, id, taskbar, ...status };
    },
    async 'claude-taskbar-show-all'() {
      const shown = service.showAll();
      log(`claude-wt taskbar show all: ${shown} button(s)`);
      return { ok: true, shown };
    },
    async 'claude-taskbar-release'(payload) {
      const { startedAt } = parseIdPayload(payload);
      if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return { ok: false, reason: 'need startedAt' };
      if (service.startedAt > startedAt) return { ok: false, reason: 'stale release: service started after the request' };
      // Сразу выключить writer. Кнопки возвращаются, пока очередь дописывает
      // текущую операцию, а HTTP ответ ждёт окончания очистки.
      const cleanup = stopMail();
      const shown = service.release();
      return (await cleanup) ?? { ok: true, shown };
    },
  };
}

/**
 * Отметки скрытого запуска для `terminal-prompt` и `session-new`. null — у
 * процесса нет хранилища отметок (команды собраны без службы прятания).
 */
function backgroundMarks(taskbarHide) {
  if (!taskbarHide) return null;
  const { store, service } = taskbarHide;
  return {
    isBackground: id => store.get(id)?.mode === 'background',
    markBackground(sessionId, name, { inbox, since, pendingAgent } = {}) {
      store.set(sessionId, 'background');
      // `name` есть только у отметки запуска: по нему служба ждёт первого состояния.
      // `inbox` — окно, закрывшееся до старта, снимает отметку молча (дубль `once`).
      // `since` — `updated` прежнего state.json возобновляемой сессии: старт только новее.
      store.patch(sessionId, { name, since, ...(pendingAgent && { pendingAgent }), ...(inbox ? { inbox: true } : {}) });
      return {
        attach(hwnd) {
          store.patch(sessionId, { hwnd });
          service.tick();
        },
        drop: () => store.set(sessionId, null),
      };
    },
  };
}

export { taskbarHideCommands, backgroundMarks };
