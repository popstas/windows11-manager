import { describe, it, expect } from 'vitest';
import {
  INBOX_SPEC_VERSION,
  buildInboxSpec,
  encodeInboxSpec,
  decodeInboxSpec,
  isSkillName,
  isDirName,
  isFileDir,
  isLogPath,
  hasControlChar,
} from './inbox-spec-helpers.js';

describe('buildInboxSpec', () => {
  it('v1 with the full set of fields and defaults filled in', () => {
    expect(buildInboxSpec({
      inbox: 'yesterday', file: 'files/incoming-yesterday/2026-12-05.md', name: 'yesterday-2026-12-05', skill: 'yesterday-analyze', once: true,
    })).toEqual({
      v: 1,
      inbox: 'yesterday',
      file: 'files/incoming-yesterday/2026-12-05.md',
      name: 'yesterday-2026-12-05',
      canonicalName: '',
      skill: 'yesterday-analyze',
      once: true,
      processedDir: 'processed',
      duplicatesDir: 'duplicates',
      log: '~/log/inbox.log',
    });
    expect(INBOX_SPEC_VERSION).toBe(1);
  });

  it('retry is in the spec only as true; a first launch has no such field', () => {
    expect('retry' in buildInboxSpec({ inbox: 'x' })).toBe(false);
    expect('retry' in buildInboxSpec({ inbox: 'x', retry: false })).toBe(false);
    expect('retry' in buildInboxSpec({ inbox: 'x', retry: 'yes' })).toBe(false);
    expect(buildInboxSpec({ inbox: 'x', retry: true }).retry).toBe(true);
  });

  it('once is true only for exactly true', () => {
    expect(buildInboxSpec({ once: 'yes' }).once).toBe(false);
    expect(buildInboxSpec({}).once).toBe(false);
  });

  it('explicit dirs and log win over the defaults', () => {
    const spec = buildInboxSpec({ processedDir: 'done', duplicatesDir: 'dups', log: '/var/log/x.log', canonicalName: 'a' });
    expect(spec).toMatchObject({ processedDir: 'done', duplicatesDir: 'dups', log: '/var/log/x.log', canonicalName: 'a' });
  });
});

describe('encodeInboxSpec / decodeInboxSpec', () => {
  it('round-trips, including non-ASCII text', () => {
    const spec = buildInboxSpec({
      inbox: 'telegram', file: 'files/incoming-telegram/2026-12-05_10-00-00_Оля_1.md', name: 'Оля-tg-2026-12-05', skill: 'telegram-message-analyze',
    });
    expect(decodeInboxSpec(encodeInboxSpec(spec))).toEqual(spec);
  });

  it('standard base64 with no characters the remote shell would touch', () => {
    // Длинное имя с `?`/`>` в JSON даёт `+` и `/` в base64: допустимы, кавычек и `;`/`$` нет.
    const b64 = encodeInboxSpec(buildInboxSpec({ file: 'f/>>>???.md', name: '~~~~', skill: 's' }));
    expect(b64).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(b64).not.toMatch(/['"`;$\\]/);
  });

  it('is plain JSON under the base64', () => {
    const json = Buffer.from(encodeInboxSpec(buildInboxSpec({ inbox: 'e', skill: 's' })), 'base64').toString('utf8');
    expect(JSON.parse(json).v).toBe(1);
  });
});

describe('validators', () => {
  it('skill: no spaces, slashes or quotes; plugin:skill passes', () => {
    expect(isSkillName('yesterday-analyze')).toBe(true);
    expect(isSkillName('plugin:skill')).toBe(true);
    for (const bad of ['', '/yesterday', 'a b', 'a/b', "a'b", 'a;b', '$x', '-x', 7, null]) expect(isSkillName(bad)).toBe(false);
  });

  it('dir: one folder name, no separators or dots', () => {
    expect(isDirName('processed')).toBe(true);
    for (const bad of ['', '.', '..', '-x', 'a/b', 'a\\b', "a'b", ' a', 'a\n', 5]) expect(isDirName(bad)).toBe(false);
  });

  it('log: absolute or ~/', () => {
    expect(isLogPath('~/log/inbox.log')).toBe(true);
    expect(isLogPath('/var/log/inbox.log')).toBe(true);
    for (const bad of ['log/inbox.log', '~log', 'C:/x.log', '~/a"b', '']) expect(isLogPath(bad)).toBe(false);
  });
});

describe('isFileDir', () => {
  it('empty and relative folders pass, Windows slashes too', () => {
    for (const ok of ['', 'files/incoming-yesterday', 'files\\incoming', 'a']) expect(isFileDir(ok), ok).toBe(true);
  });

  it('absolute, drive, home, .. and quotes do not', () => {
    for (const bad of ['/etc', 'C:/x', 'C:x', '~/x', '../x', 'a/../b', './a', 'a//b', "a'b", 'a;b', 7]) expect(isFileDir(bad), String(bad)).toBe(false);
  });
});

describe('hasControlChar', () => {
  it('C0, DEL and C1 count, ordinary and non-ASCII text do not', () => {
    for (const bad of ['a\n', 'a\u007f', 'a\u0085', 'a\u009f']) expect(hasControlChar(bad), JSON.stringify(bad)).toBe(true);
    for (const ok of ['abc', 'Оля', '日本', 'a\u00a0b']) expect(hasControlChar(ok), ok).toBe(false);
  });
});
