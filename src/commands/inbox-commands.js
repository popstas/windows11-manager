/**
 * Пауза входящих: `inbox-pause {minutes?}`, `inbox-resume`, `inbox-status`.
 * Только по http с этой машины (`/inbox/...`) и не по MQTT
 * (`HTTP_ONLY_COMMANDS` в service.js). Состояние живёт в памяти службы, этот
 * модуль лишь разбирает тело и зовёт `inboxes`.
 */
import { parsePauseMinutes } from '../claude-wt/inbox-pause-helpers.js';

function inboxCommands({ inboxes }) {
  return {
    async 'inbox-pause'(payload) {
      const parsed = parsePauseMinutes(payload);
      if ('error' in parsed) return { httpStatus: 400, error: parsed.error };
      return inboxes.pause(parsed.minutes);
    },
    async 'inbox-resume'() {
      return inboxes.resume();
    },
    async 'inbox-status'() {
      return inboxes.pauseState();
    },
  };
}

export { inboxCommands };
