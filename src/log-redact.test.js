import { describe, it, expect } from 'vitest';
import { redactBody, redactPayload } from './log-redact.js';

const LONG = `секрет ${'ж'.repeat(4000)}`;

describe('redactBody', () => {
  it('промпт в журнал — длиной и началом, а не целиком', () => {
    const out = redactBody({ action: 'terminal-prompt', cwd: '/p/site', prompt: LONG });
    expect(out.action).toBe('terminal-prompt');
    expect(out.cwd).toBe('/p/site');
    expect(out.prompt).toContain(`${Buffer.byteLength(LONG)} bytes`);
    expect(out.prompt).toContain('секрет');
    expect(out.prompt.length).toBeLessThan(120);
    expect(out.prompt.endsWith('…>')).toBe(true);
  });

  it('промпт задачи новому codex и agy укорачивается так же', () => {
    const out = redactBody({ action: 'terminal-agent-prompt', agent: 'codex', prompt: LONG });
    expect(out.agent).toBe('codex');
    expect(out.prompt.length).toBeLessThan(120);
  });

  it('короткий промпт — целиком, без многоточия', () => {
    expect(redactBody({ prompt: 'hi' }).prompt).toBe('<prompt 2 bytes: hi>');
  });

  it('тело без промпта не трогается', () => {
    const body = { action: 'terminal-new', cwd: '/p/site' };
    expect(redactBody(body)).toBe(body);
    expect(redactBody(null)).toBe(null);
  });
});

describe('redactPayload', () => {
  it('JSON с промптом укорачивается и по MQTT', () => {
    const out = redactPayload(Buffer.from(JSON.stringify({ action: 'terminal-prompt', prompt: LONG })));
    expect(out).not.toContain('ж'.repeat(200));
    expect(JSON.parse(out).action).toBe('terminal-prompt');
  });

  it('прочее — как пришло, включая не-JSON', () => {
    expect(redactPayload('abc')).toBe('abc');
    expect(redactPayload('{"id":"x"}')).toBe('{"id":"x"}');
    expect(redactPayload('{"prompt": broken')).toBe('{"prompt": broken');
  });
});

describe('текст озвучки (claude-say)', () => {
  it('text в журнал — длиной и началом, по http и по MQTT', () => {
    const out = redactBody({ text: LONG, id: 'q1' });
    expect(out.id).toBe('q1');
    expect(out.text.startsWith('<text ')).toBe(true);
    expect(out.text).toContain('секрет');
    expect(out.text.length).toBeLessThan(120);
    const mqtt = redactPayload(JSON.stringify({ text: LONG }));
    expect(mqtt).not.toContain('ж'.repeat(200));
  });
});

describe('аудио озвучки (claude-say)', () => {
  const B64 = 'A'.repeat(100000);

  it('audio.data в журнал — длиной, формат остаётся', () => {
    const out = redactBody({ text: 'Вопрос', audio: { format: 'mp3', data: B64 } });
    expect(out.audio).toEqual({ format: 'mp3', data: '<100000 base64 chars>' });
    expect(out.text).toBe('<text 12 bytes: Вопрос>');
  });

  it('по MQTT: целый JSON и битый — без base64 целиком', () => {
    expect(redactPayload(JSON.stringify({ audio: { format: 'wav', data: B64 } }))).not.toContain('A'.repeat(1000));
    const broken = `{"audio":{"data":"${B64}`;
    expect(redactPayload(broken)).not.toContain('A'.repeat(1000));
    expect(redactPayload(broken)).toContain(`${broken.length} chars`);
  });
});

describe('nameText в журнале', () => {
  it('укорачивается и в объекте, и в сыром payload', () => {
    const nameText = 'задача '.repeat(40);
    expect(redactBody({ nameText }).nameText).toContain('<nameText ');
    expect(redactPayload(JSON.stringify({ nameText }))).toContain('<nameText ');
  });
});
