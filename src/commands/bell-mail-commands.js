import { isSessionUuid } from '../claude-wt/session-name-helpers.js';

function turnIdValid(turnId) {
  return typeof turnId === 'string' && turnId.length <= 256 && turnId.trim().length > 0 && !/\p{Cc}/u.test(turnId);
}

function bellMailCommands({ store }) {
  return {
    async 'claude-bell-mail'(body, context) {
      const { operation, sessionId, letterId, attemptId, turnId, promptHash, movedTo,
        protocol, generation, deadlineAt } = body ?? {};
      const validGeneration = Number.isSafeInteger(generation) && generation > 0;
      const echo = { operation, sessionId };
      const reject = reason => ({ ...echo, ok: false, applied: false, state: 'loud', reason });
      const activation = operation === 'activateV2' || operation === 'activate';
      if (operation === 'prepare' || operation === 'activateV2') Object.assign(echo, { protocol, generation });
      if (operation === 'activateV2') echo.deadlineAt = deadlineAt;
      if ((operation === 'retire' || operation === 'human') && generation !== undefined) echo.generation = generation;
      if (!isSessionUuid(sessionId)) return reject('need sessionId UUID');
      if (!store) return reject('bell-mail unavailable');
      switch (operation) {
        case 'prepare':
        case 'activateV2':
        case 'activate':
        case 'cancel': {
          Object.assign(echo, { letterId, attemptId });
          if (activation) echo.turnId = turnId;
          if (operation === 'prepare' && (protocol !== 2 || !validGeneration)) return reject('need protocol 2 and generation');
          const idsValid = isSessionUuid(letterId) && isSessionUuid(attemptId);
          const hashValid = typeof promptHash === 'string' && /^[0-9a-f]{64}$/.test(promptHash);
          if (!idsValid || (operation !== 'cancel' && !hashValid) || (activation && !turnIdValid(turnId))) {
            // Even malformed ACT must clear the known recipient's previous mute.
            if (activation) await store.apply({ operation: 'human', sessionId, turnId: turnIdValid(turnId) ? turnId : 'invalid' });
            return reject('invalid mail attempt');
          }
          if (operation !== 'cancel') echo.promptHash = promptHash;
          break;
        }
        case 'human':
          echo.turnId = turnId;
          if (!turnIdValid(turnId)) return reject('need turnId');
          break;
        case 'retire':
          echo.movedTo = movedTo;
          if (generation !== undefined && !validGeneration) return reject('invalid generation');
          if (!isSessionUuid(movedTo) || movedTo.toLowerCase() === sessionId.toLowerCase()) {
            return reject('need different movedTo UUID');
          }
          break;
        default:
          return reject('unknown operation');
      }
      return store.apply(echo, context);
    },
  };
}

export { bellMailCommands };
