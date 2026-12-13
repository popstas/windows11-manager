// One service owns both input routes. A Codex turn can be edited by only
// one operation at a time; submitted and uncertain turns cannot be retried.
function createReplyGuard() {
  const turns = new Map();
  const busy = new Map();
  const key = (id, turnId) => JSON.stringify([id, turnId]);
  const state = (id, turnId) => turns.get(key(id, turnId))?.state ?? null;
  const trim = () => {
    for (const [at, entry] of turns) {
      if (turns.size <= 100) break;
      if (entry.state !== 'busy') turns.delete(at);
    }
  };
  return {
    state,
    hasSession: (id) => [...turns.values()].some((entry) => entry.id === id),
    start(id, turnId) {
      if (!id || !turnId || busy.has(id) || state(id, turnId)) return null;
      const token = { id, turnId };
      turns.set(key(id, turnId), { id, state: 'busy', token });
      busy.set(id, token);
      trim();
      return token;
    },
    finish(token, result, submitted = false) {
      if (!token || turns.get(key(token.id, token.turnId))?.token !== token) return;
      busy.delete(token.id);
      if (result === 'unclear' || (result === 'sent' && submitted)) {
        turns.set(key(token.id, token.turnId), { id: token.id, state: result });
      } else turns.delete(key(token.id, token.turnId));
      trim();
    },
  };
}

export { createReplyGuard };
