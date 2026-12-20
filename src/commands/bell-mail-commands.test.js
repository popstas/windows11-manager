import { describe, expect, it, vi } from 'vitest';
import { bellMailCommands } from './bell-mail-commands.js';

const sessionId = 'a0000000-0000-4000-8000-000000000001';
const movedTo = 'a0000000-0000-4000-8000-000000000002';
const letterId = 'b0000000-0000-4000-8000-000000000001';
const attemptId = 'c0000000-0000-4000-8000-000000000001';
const prepare = { operation: 'prepare', protocol: 2, generation: 1, sessionId, letterId, attemptId, promptHash: 'a'.repeat(64) };

describe('bell-mail command', () => {
  it.each([
    prepare,
    { ...prepare, operation: 'activateV2', deadlineAt: 123, turnId: 'turn-a' },
    { operation: 'activate', sessionId, letterId, attemptId, promptHash: prepare.promptHash, turnId: 'turn-a' },
    { operation: 'human', sessionId, turnId: 'turn-a' },
    { operation: 'cancel', sessionId, letterId, attemptId },
    { operation: 'retire', sessionId, movedTo },
  ])('accepts $operation for the supplied UUID', async (request) => {
    const applied = { ok: true, applied: true, operation: request.operation };
    const apply = vi.fn(async () => applied);
    const run = bellMailCommands({ store: { apply } })['claude-bell-mail'];
    expect(await run(request)).toEqual(applied);
    expect(apply).toHaveBeenCalledWith(request, undefined);
  });

  it.each([
    null, [], { ...prepare, protocol: undefined }, { ...prepare, generation: 0 },
    { ...prepare, operation: 'unknown' },
    { ...prepare, sessionId: 'short' },
    { ...prepare, letterId: undefined },
    { ...prepare, attemptId: undefined },
    { ...prepare, promptHash: 'not a hash' },
    { operation: 'human', sessionId, turnId: '' },
    { operation: 'retire', sessionId, movedTo: sessionId },
  ])('rejects invalid bodies before changing the store', async (request) => {
    const apply = vi.fn();
    const run = bellMailCommands({ store: { apply } })['claude-bell-mail'];
    expect(await run(request)).toMatchObject({ ok: false, applied: false, state: 'loud' });
    expect(apply).not.toHaveBeenCalled();
  });
});

it('clears the recipient on malformed activation and preserves the v2 echo', async () => {
  const apply = vi.fn();
  const run = bellMailCommands({ store: { apply } })['claude-bell-mail'];
  const request = { ...prepare, operation: 'activateV2', deadlineAt: 123, turnId: 'line\nbreak' };
  expect(await run(request)).toMatchObject({ applied: false, protocol: 2, generation: 1, deadlineAt: 123 });
  expect(apply).toHaveBeenCalledWith({ operation: 'human', sessionId, turnId: 'invalid' });
});
