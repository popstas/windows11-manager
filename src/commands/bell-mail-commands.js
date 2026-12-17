import { isSessionUuid } from '../claude-wt/session-name-helpers.js';

function turnIdValid(turnId) {
  return typeof turnId === 'string' && turnId.length <= 256 && turnId.trim().length > 0 && !/\p{Cc}/u.test(turnId);
}

function bellMailCommands({ store }) {
  return {
    async 'claude-bell-mail'(body) {
      const { operation, sessionId, letterId, attemptId, turnId, promptHash, movedTo } = body ?? {};
      const echo = { operation, sessionId };
      const reject = reason => ({ ...echo, ok: false, applied: false, state: 'loud', reason });
      switch (operation) {
        case 'prepare':
        case 'activate':
        case 'cancel':
          Object.assign(echo, { letterId, attemptId });
          if (operation === 'activate') echo.turnId = turnId;
          if (!isSessionUuid(letterId) || !isSessionUuid(attemptId)) return reject('need letterId and attemptId UUIDs');
          if (operation !== 'cancel' && (typeof promptHash !== 'string' || !/^[0-9a-f]{64}$/.test(promptHash))) {
            return reject('need SHA-256 promptHash');
          }
          if (operation === 'activate' && !turnIdValid(turnId)) return reject('need turnId');
          break;
        case 'human':
          echo.turnId = turnId;
          if (!turnIdValid(turnId)) return reject('need turnId');
          break;
        case 'retire':
          echo.movedTo = movedTo;
          if (!isSessionUuid(movedTo) || (isSessionUuid(sessionId) && movedTo.toLowerCase() === sessionId.toLowerCase())) {
            return reject('need different movedTo UUID');
          }
          break;
        default:
          return reject('unknown operation');
      }
      if (!isSessionUuid(sessionId)) return reject('need sessionId UUID');
      if (!store) return reject('bell-mail unavailable');
      return store.apply(operation === 'prepare' || operation === 'activate' ? { ...echo, promptHash } : echo);
    },
  };
}

export { bellMailCommands };
