import { describe, it, expect } from 'vitest';
import { modelFromRequest, modelLaunch } from './project-helpers.js';

// Удалённая команда живого `launchNew` на nb, дословно, как в prompt-launch.test.js.
const LIVE_REMOTE = `printf '\\033]1337\\073SetUserVar=wt_profile=%s\\007' '{profileB64}' && exec $SHELL -ic 'cd -- "$1" && exec claude -n "$2" --session-id "$3"' claude-wt '{cwd}' '{name}' '{sessionId}'`;
const LIVE = { args: ['ssh', '-A', 'user@host', '-t', LIVE_REMOTE] };

describe('модель новой сессии', () => {
  it('модель проходит только по образцу', () => {
    expect(modelFromRequest(undefined)).toEqual({ model: '' });
    expect(modelFromRequest('')).toEqual({ model: '' });
    expect(modelFromRequest('sonnet')).toEqual({ model: 'sonnet' });
    expect(modelFromRequest('claude-sonnet-5-5')).toEqual({ model: 'claude-sonnet-5-5' });
    for (const bad of ['sonnet; rm', '$(x)', "a'b", '--resume', 'a b', 'sonnet[1m]', 'a\nb', 7, {}]) {
      expect(modelFromRequest(bad).error).toMatch(/model/);
    }
  });

  it('--model встаёт внутрь скрипта живого launchNew', () => {
    const derived = modelLaunch({ launchNew: LIVE }, 'sonnet');
    expect(derived.args[4]).toContain(`--session-id "$3" --model sonnet' claude-wt '{cwd}'`);
    expect(LIVE.args[4]).toBe(LIVE_REMOTE);
  });

  it('launchNew без скрипта с claude - null', () => {
    expect(modelLaunch({ launchNew: { args: ['ssh', 'h', `cd '{cwd}' && exec claude -n '{name}'`] } }, 'sonnet')).toBeNull();
    expect(modelLaunch({}, 'sonnet')).toBeNull();
  });
});
