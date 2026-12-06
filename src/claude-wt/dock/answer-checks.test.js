import { describe, it, expect } from 'vitest';
import {
  Refusal, refuseIf, squash, awaitsDialog, sameDialog, endsWithText, dialogQuestionText,
} from './answer-checks.js';

describe('answer-checks', () => {
  it('awaitsDialog: active с вопросом — диалог, review — нет', () => {
    expect(awaitsDialog({ state: 'active', question: true })).toBe(true);
    expect(awaitsDialog({ state: 'review', question: true })).toBe(false);
  });

  it('sameDialog без диалога на экране — false', () => {
    expect(sameDialog(null, { text: '1', option: 'Да', options: 'Да', body: '', question: '' })).toBe(false);
  });

  it('refuseIf бросает Refusal с причиной', () => {
    expect(() => refuseIf(true, 'x')).toThrow(Refusal);
    try { refuseIf(true, 'x', 'хвост'); } catch (e) {
      expect(e.message).toBe('x');
      expect(e.detail).toBe('хвост');
    }
    expect(() => refuseIf(false, 'x')).not.toThrow();
  });

  it('squash и endsWithText не считают пробелы', () => {
    expect(squash(' 1a\n 2b ')).toBe('1a2b');
    expect(endsWithText('скилл 1a\n2b', '1a 2b')).toBe(true);
  });

  it('dialogQuestionText: пробелы — пусто, текст — как есть', () => {
    expect(dialogQuestionText({ questionText: ' ' })).toBe('');
    expect(dialogQuestionText({ questionText: 'Что выбрать?' })).toBe('Что выбрать?');
    expect(dialogQuestionText(null)).toBe('');
  });
});
