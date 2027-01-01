/**
 * Очередь просьб агентов о входе на сайт (ADR 0008, docs/rules/login-requests.md):
 * `claude-wt login` → менеджер → окно ccfzf-picker. Паролей здесь нет: кто
 * просит, какой сервис, зачем и чем кончилось.
 *
 * Живёт в памяти службы. Таймеров нет: сроки проверяются на каждом обращении, а
 * ждущий CLI спрашивает раз в 2 с, пикер шлёт список сервисов раз в минуту.
 * Причина (`reason`) идёт только пикеру — в журнал она не пишется.
 */
import { randomUUID } from 'node:crypto';

/** Итоги по контракту: другое от пикера не принимается. */
const RESULTS = new Set(['signed_in', 'denied', 'timeout', 'unknown_service', 'no_tab', 'several_tabs',
  'wrong_origin', 'form_not_found', 'rejected', 'phone_pending', 'vault_locked', 'busy', 'error']);
const TTL_MS = 30 * 60_000;
/** Показанный и ждущие вместе: шестая просьба — `busy`. */
const MAX_PENDING = 5;
const MAX_SERVICES = 100;
/** Итогов в памяти: порт открыт в сеть, шквал просьб не должен копиться 30 минут. */
const MAX_DONE = 1000;
/** Сколько ждать канала пикера: стартующий открывает его не сразу. */
const PICKER_WAIT_MS = 10_000;

const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
/** Имя сервиса без пробелов и переводов строк: оно идёт в журнал. */
const serviceName = (value) => text(value, 100) && /^\S+$/.test(value);

/**
 * `sendToPicker(message)` → `{ok}` | `{ok: false, reason}` (dock/picker-pipe.js).
 * Методы отдают тело ответа; `{error}` — это 400.
 */
function createLoginRequests({ sendToPicker, now = Date.now, newId = randomUUID, log = () => {} }) {
  /** Ждущие по порядку; первый — тот, что показан пикеру. */
  const queue = [];
  /** request → {result, at}: итог, пока его не заберёт CLI. */
  const done = new Map();
  let services = [];
  let pipe = Promise.resolve();

  // Сообщения уходят по одному: отмена не должна обогнать просьбу, иначе пикер
  // покажет окно уже отменённого запроса. `wanted` спрашивается перед самой
  // отправкой: пока сообщение ждало очереди, просьбу могли закрыть.
  function tell(message, wanted = () => true) {
    const sent = pipe.then(() => (wanted() ? sendToPicker(message) : { ok: true }))
      .catch((e) => ({ ok: false, reason: e.message }));
    pipe = sent;
    return sent;
  }

  function close(request, service, result) {
    done.set(request, { result, at: now() });
    if (done.size > MAX_DONE) done.delete(done.keys().next().value);
    log(`login: ${service} — ${result}`);
  }

  /** Показать пикеру первого в очереди. */
  function pump() {
    const head = queue[0];
    if (!head || head.shown) return;
    if (head.since !== undefined && now() - head.since >= PICKER_WAIT_MS) {
      log(`login: ${head.service} — пикер не запущен`, 'warn');
      finish(head, 'error');
      return;
    }
    head.shown = true;
    const { request, who, service, reason } = head;
    const still = () => {
      if (queue[0] !== head) return false;
      head.sent = true;
      return true;
    };
    void tell({ login: { request, who, service, reason } }, still).then((res) => {
      // Пока пикер отвечал, просьбу уже могли закрыть: отмена за ней в очереди канала.
      if (res?.ok || queue[0] !== head) return;
      if (res?.absent) {
        // Не доставлено: отзывать нечего, повтор — на следующем обращении.
        head.shown = head.sent = false;
        head.since ??= now();
        return;
      }
      log(`login: ${service} — пикер не принял: ${res?.reason}`, 'warn');
      finish(head, 'error');
    });
  }

  /** Закрыть окно пикера, если просьба до него дошла (или уходит прямо сейчас). */
  function withdraw(entry) {
    if (entry.shown) void tell({ loginCancel: entry.request }, () => entry.sent);
  }

  /** Убрать из очереди с итогом. `cancel` — отозвать у пикера. */
  function finish(entry, result, { cancel = true } = {}) {
    const at = queue.indexOf(entry);
    // `pump` мог закрыть просьбу раньше, чем до неё дошёл `sweep`.
    if (at < 0) return;
    queue.splice(at, 1);
    close(entry.request, entry.service, result);
    if (cancel) withdraw(entry);
    pump();
  }

  function sweep() {
    const t = now();
    // С конца: показанный закрывается последним, и просроченные ждущие пикеру не уйдут.
    for (const entry of [...queue].reverse()) if (t - entry.at >= TTL_MS) finish(entry, 'timeout');
    // Итоги лежат по времени закрытия: дальше первого свежего смотреть нечего.
    for (const [request, { at }] of done) {
      if (t - at < TTL_MS) break;
      done.delete(request);
    }
    pump();
  }

  return {
    /** `{id, who, service, reason}` → `{request}`. */
    add(body) {
      const { id, who, service, reason } = body ?? {};
      if (!text(id, 200) || !text(who, 200) || !serviceName(service) || !text(reason, 200)) return { error: 'bad request' };
      sweep();
      const request = newId();
      const entry = { request, id, who, service, reason, at: now(), shown: false, sent: false };
      // Тот же сервис от той же сессии заменяет прежний и занимает его место.
      const at = queue.findIndex((e) => e.id === id && e.service === service);
      if (at >= 0) {
        const [old] = queue.splice(at, 1, entry);
        close(old.request, service, 'error');
        withdraw(old);
      } else if (queue.length >= MAX_PENDING) {
        close(request, service, 'busy');
        return { request };
      } else {
        queue.push(entry);
      }
      log(`login: ${service} — в очереди (${queue.length})`);
      pump();
      return { request };
    },

    /** `{id, cancel: request}`: CLI перестал ждать. Незнакомый или чужой — молча. */
    cancel(body) {
      sweep();
      const entry = queue.find((e) => e.request === body?.cancel && e.id === body?.id);
      if (entry) finish(entry, 'timeout');
      return {};
    },

    state(request) {
      sweep();
      if (queue.some((e) => e.request === request)) return { state: 'pending' };
      // Незнакомый: службу перезапустили или срок давно вышел — это отказ.
      return { state: 'done', result: done.get(request)?.result ?? 'timeout' };
    },

    /** `{request, result}` от пикера: принимается только по показанной просьбе. */
    result(body) {
      const { request, result } = body ?? {};
      if (!text(request, 100)) return { error: 'bad request' };
      if (!RESULTS.has(result)) return { error: 'bad result' };
      sweep();
      const head = queue[0];
      if (head?.request === request) finish(head, result, { cancel: false });
      return {};
    },

    /** Список от пикера `[{name, title}]`; прочие поля не берутся. */
    setServices(list) {
      sweep();
      if (!Array.isArray(list)) return { error: 'bad services' };
      services = list.filter((s) => serviceName(s?.name)).slice(0, MAX_SERVICES)
        .map((s) => ({ name: s.name, title: typeof s.title === 'string' ? s.title.slice(0, 200) : '' }));
      return {};
    },

    services: () => { sweep(); return services; },
  };
}

export { createLoginRequests, RESULTS, TTL_MS };
