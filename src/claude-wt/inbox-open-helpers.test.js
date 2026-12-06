import { describe, it, expect } from 'vitest';
import {
  inboxSkillFor,
  inboxSkipReason,
  inboxSessionName,
  keepRetriedOf,
  normalizeInboxConfig,
  parseInboxState,
  planInboxRetry,
  resolveInboxes,
  serializeInboxState,
  RETRY_AFTER_MS,
  RETRY_MAX_AGE_MS,
} from './telegram-inbox-helpers.js';

const STATE = 'C:\\Users\\p\\AppData\\Local\\windows11-manager\\claude-wt.json';
const MIN = 60 * 1000;

const base = {
  enabled: true,
  dir: 'C:/vault/files/incoming-yesterday',
  cwd: '/home/popstas/vault',
  fileDir: 'files/incoming-yesterday',
};

describe('normalizeInboxConfig: script XOR skill', () => {
  it('script alone works as before, skill fields have their defaults', () => {
    const { cfg, problem } = normalizeInboxConfig({ ...base, script: '.scripts/x' }, { statePath: STATE, name: 'x' });
    expect(problem).toBeNull();
    expect(cfg).toMatchObject({
      script: '.scripts/x', skill: '', skillByUser: {}, once: false,
      processedDir: 'processed', duplicatesDir: 'duplicates', log: '~/log/inbox.log',
    });
  });

  it('skill alone is enough', () => {
    const { cfg, problem } = normalizeInboxConfig({ ...base, skill: 'yesterday-analyze', once: true }, { statePath: STATE, name: 'yesterday' });
    expect(problem).toBeNull();
    expect(cfg).toMatchObject({ skill: 'yesterday-analyze', script: '', once: true });
  });

  it('both is an error with a clear text, naming the inbox', () => {
    const { problem } = normalizeInboxConfig({ ...base, script: '.scripts/x', skill: 's' }, { statePath: STATE, name: 'x', label: 'claudeWt.inboxes[x]' });
    expect(problem).toBe('claudeWt.inboxes[x]: set either script or skill, not both');
  });

  it('neither is an error that mentions both keys', () => {
    const { problem } = normalizeInboxConfig(base, { statePath: STATE, name: 'x', label: 'claudeWt.inboxes[x]' });
    expect(problem).toBe('claudeWt.inboxes[x].script is not set (or set claudeWt.inboxes[x].skill)');
  });

  it('skill with a slash, a space or a quote is rejected', () => {
    for (const skill of ['/yesterday-analyze', 'a b', "a'b", 'a/b']) {
      expect(normalizeInboxConfig({ ...base, skill }, { statePath: STATE }).problem, skill).toContain('is not a skill name');
    }
  });

  it('skillByUser needs a default skill and valid values; keys are case-insensitive', () => {
    expect(normalizeInboxConfig({ ...base, script: '.scripts/x', skillByUser: { a: 'b' } }, { statePath: STATE }).problem).toContain('skillByUser needs');
    expect(normalizeInboxConfig({ ...base, skill: 's', skillByUser: { a: 'b c' } }, { statePath: STATE }).problem).toContain('skillByUser has a value');
    const { cfg, problem } = normalizeInboxConfig({ ...base, skill: 's', skillByUser: { Planfix_Bot: 'planfix-inbox-analyze' } }, { statePath: STATE });
    expect(problem).toBeNull();
    expect(cfg.skillByUser.planfix_bot).toBe('planfix-inbox-analyze');
  });

  it('once is true only for exactly true', () => {
    expect(normalizeInboxConfig({ ...base, skill: 's', once: 'true' }, { statePath: STATE }).cfg.once).toBe(false);
  });

  it('processedDir, duplicatesDir: one folder name; log: absolute or ~/', () => {
    const p = o => normalizeInboxConfig({ ...base, skill: 's', ...o }, { statePath: STATE }).problem;
    expect(p({ processedDir: 'done', duplicatesDir: 'dups', log: '/var/log/i.log' })).toBeNull();
    expect(p({ processedDir: 'a/b' })).toContain('processedDir');
    expect(p({ processedDir: '..' })).toContain('processedDir');
    expect(p({ duplicatesDir: 'a\\b' })).toContain('duplicatesDir');
    expect(p({ log: 'log/i.log' })).toContain('.log');
  });

  it('fileDir of a skill inbox: relative, no ..; processedDir and duplicatesDir differ', () => {
    const p = o => normalizeInboxConfig({ ...base, skill: 's', ...o }, { statePath: STATE }).problem;
    expect(p({ fileDir: 'files\\incoming' })).toBeNull();
    expect(p({ fileDir: '../x' })).toContain('fileDir');
    expect(p({ fileDir: '/abs' })).toContain('fileDir');
    expect(p({ fileDir: '' })).toBe('claudeWt.inboxes[telegram].fileDir is not set');
    expect(p({ fileDir: 'a//b' })).toContain('fileDir');
    expect(p({ processedDir: '-rf' })).toContain('processedDir');
    expect(p({ processedDir: 'same', duplicatesDir: 'Same' })).toContain('must differ');
  });

  it('...but a script element keeps whatever fileDir it had', () => {
    expect(normalizeInboxConfig({ ...base, script: '.scripts/x', fileDir: '../x' }, { statePath: STATE }).problem).toBeNull();
  });

  it('the log is only checked for skill inboxes: an old script element with any log key stays valid', () => {
    expect(normalizeInboxConfig({ ...base, script: '.scripts/x', log: 'whatever' }, { statePath: STATE }).problem).toBeNull();
  });

  it('inside resolveInboxes: a skill element and a script element live together', () => {
    const { inboxes, errors } = resolveInboxes({
      statePath: STATE,
      inboxes: [
        { ...base, name: 'old', script: '.scripts/x', dir: 'C:/a' },
        { ...base, name: 'new', skill: 'yesterday-analyze', dir: 'C:/b' },
      ],
    });
    expect(errors).toEqual([]);
    expect(inboxes.map(i => [i.name, i.problem])).toEqual([['old', null], ['new', null]]);
    expect(inboxes[1].cfg.statePath).toBe('C:\\Users\\p\\AppData\\Local\\windows11-manager\\new-inbox.json');
  });
});

describe('inboxSkillFor', () => {
  const cfg = { skill: 'telegram-message-analyze', skillByUser: { planfix_bot: 'planfix-inbox-analyze' } };

  it('the sender from the file name picks the skill, case-insensitively', () => {
    expect(inboxSkillFor(cfg, '2026-12-06_10-00-00_planfix_bot_555.md')).toBe('planfix-inbox-analyze');
    expect(inboxSkillFor(cfg, '2026-12-06_10-00-00_PlanFix_Bot_555.md')).toBe('planfix-inbox-analyze');
  });

  it('another sender, or a file of another shape, gets the default skill', () => {
    expect(inboxSkillFor(cfg, '2026-12-06_10-00-00_olga_555.md')).toBe('telegram-message-analyze');
    expect(inboxSkillFor(cfg, '2026-12-05.md')).toBe('telegram-message-analyze');
  });

  it('a script inbox has no skill', () => {
    expect(inboxSkillFor({ script: '.scripts/x' }, 'a.md')).toBe('');
  });

  it('constructor as a sender does not find a foreign skill', () => {
    const { cfg: n } = normalizeInboxConfig({ ...base, skill: 's', skillByUser: { a: 'b' } }, { statePath: STATE });
    expect(inboxSkillFor(n, '2026-12-06_10-00-00_constructor_1.md')).toBe('s');
  });
});

describe('inboxSkipReason: DEL and C1 characters', () => {
  it('such a file is skipped with a reason, not opened and rejected later by the command', () => {
    for (const name of ['a\u007f.md', 'a\u0085b.md']) expect(inboxSkipReason(name), JSON.stringify(name)).toContain('cannot carry');
    expect(inboxSkipReason('Оля 日本.md')).toBeNull();
  });
});

describe('inboxSessionName: a name that begins with - is not carried', () => {
  it('falls back to <prefix>-{base}', () => {
    const res = inboxSessionName('a.md', '-{base}', 'mail');
    expect(res.name).toBe('mail-a');
    expect(res.warning).toContain('cannot carry');
  });
});

describe('planInboxRetry', () => {
  const T = 100 * 60 * MIN;
  const processed = { 'a.md': T - 11 * MIN };
  const sessions = { 'a.md': 'tg-a' };
  const run = (over = {}) => planInboxRetry({
    processed, sessions, retried: {}, present: new Set(['a.md']), busy: new Set(), now: T, ...over,
  });

  it('10 minutes after opening, still in the root: retry', () => {
    expect(run()).toEqual(['a.md']);
    expect(RETRY_AFTER_MS).toBe(10 * MIN);
  });

  it('earlier than 10 minutes: not yet; exactly 10: yes', () => {
    expect(run({ processed: { 'a.md': T - 9 * MIN } })).toEqual([]);
    expect(run({ processed: { 'a.md': T - 10 * MIN } })).toEqual(['a.md']);
  });

  it('once: an already retried file is never retried again', () => {
    expect(run({ retried: { 'a.md': T - MIN } })).toEqual([]);
  });

  it('the script took the file away (not in the root): nothing to retry', () => {
    expect(run({ present: new Set() })).toEqual([]);
  });

  it('a file waiting in the queue is not retried', () => {
    expect(run({ busy: new Set(['a.md']) })).toEqual([]);
  });

  it('no issued session name — nothing to check for a live window, no retry', () => {
    expect(run({ sessions: {} })).toEqual([]);
  });

  it('a month-old stuck file is not retried (24 h cap)', () => {
    expect(RETRY_MAX_AGE_MS).toBe(24 * 60 * MIN);
    expect(run({ processed: { 'a.md': T - 30 * 24 * 60 * MIN } })).toEqual([]);
    expect(run({ processed: { 'a.md': T - 23 * 60 * MIN } })).toEqual(['a.md']);
  });

  it('sorted, several files', () => {
    expect(run({
      processed: { 'b.md': T - 20 * MIN, 'a.md': T - 20 * MIN },
      sessions: { 'a.md': 'x', 'b.md': 'y' },
      present: new Set(['a.md', 'b.md']),
    })).toEqual(['a.md', 'b.md']);
  });
});

describe('state file compatibility', () => {
  it('a file written by the previous version reads as before, with no retried key', () => {
    const old = '{\n  "version": 1,\n  "processed": { "a.md": 5 },\n  "sessions": { "a.md": "tg-a" }\n}\n';
    expect(parseInboxState(old)).toEqual({ processed: { 'a.md': 5 }, sessions: { 'a.md': 'tg-a' } });
  });

  it('without retries the written file is byte for byte what the previous version wrote', () => {
    const state = { processed: { 'a.md': 5 }, sessions: { 'a.md': 'tg-a' } };
    const prev = `${JSON.stringify({ version: 1, processed: state.processed, sessions: state.sessions }, null, 2)}\n`;
    expect(serializeInboxState(state)).toBe(prev);
    expect(serializeInboxState({ ...state, retried: {} })).toBe(prev);
  });

  it('retried round-trips and is dropped for forgotten files and non-numbers', () => {
    const text = serializeInboxState({ processed: { 'a.md': 5 }, sessions: { 'a.md': 'tg-a' }, retried: { 'a.md': 9 } });
    expect(parseInboxState(text).retried).toEqual({ 'a.md': 9 });
    expect(parseInboxState('{"processed":{"a.md":5},"retried":{"a.md":"x","gone.md":3}}')).toEqual({ processed: { 'a.md': 5 }, sessions: {} });
    expect(keepRetriedOf({ 'a.md': 1, 'b.md': 2 }, { 'a.md': 5 })).toEqual({ 'a.md': 1 });
  });

  it('broken file is still an empty memory', () => {
    expect(parseInboxState('{oops')).toEqual({ processed: {}, sessions: {} });
  });
});
