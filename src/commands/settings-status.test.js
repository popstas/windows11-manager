import { describe, it, expect, vi, afterEach } from 'vitest';

// Окно настроек без DOM: settings.js грузится поверх заглушек, и нажимается
// настоящий обработчик кнопки. Всё, кроме open_config, не отвечает никогда —
// загрузка формы тесту не нужна.
describe('окно настроек: статус «Open config»', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('таймер прошлого нажатия не гасит свежую строку статуса', async () => {
    vi.useFakeTimers();
    const elements = new Map();
    const element = () => {
      const listeners = {};
      return {
        style: {}, dataset: {}, value: '', textContent: '', listeners,
        classList: { toggle() {}, add() {}, remove() {} },
        addEventListener: (type, fn) => { listeners[type] = fn; },
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    };
    const byId = (id) => elements.get(id) ?? elements.set(id, element()).get(id);
    vi.stubGlobal('document', { getElementById: byId, querySelector: () => null, querySelectorAll: () => [], body: element() });
    vi.stubGlobal('window', {
      addEventListener() {},
      __TAURI__: {
        core: { invoke: (cmd) => (cmd === 'open_config' ? Promise.resolve('config.yaml') : new Promise(() => {})) },
        event: { listen() {} },
      },
    });
    await import('../../tauri-app/src/settings.js');
    const click = () => byId('open-config').listeners.click();

    await click();
    await vi.advanceTimersByTimeAsync(6000);
    await click();
    await vi.advanceTimersByTimeAsync(3000);
    expect(byId('status').textContent).toBe('Opened config.yaml');
    await vi.advanceTimersByTimeAsync(5000);
    expect(byId('status').textContent).toBe('');
  });
});
