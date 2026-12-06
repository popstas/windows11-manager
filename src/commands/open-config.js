/**
 * Открыть живой конфиг менеджера в программе, назначенной Windows для `.yaml`.
 *
 * Зовёт кнопка «Open config» окна настроек трея (Rust → `claude-wt config open`).
 * Путь не хардкодится: его выбирает `resolveConfigPath()` — тот же первый
 * существующий кандидат, из которого читает служба (для nb это
 * `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`), так что кнопка
 * не может открыть файл, отличный от живого.
 *
 * Открытие — отдельным процессом без шелла, как `pr` в `dock/menu-open.js`:
 * `rundll32 url.dll,FileProtocolHandler <путь>` отдаёт файл системной
 * ассоциации, а `&`, `%` и кавычки в пути не значат ничего (`cmd /c start`
 * разбирал бы их).
 */
import { spawn } from 'node:child_process';
import { candidates, resolveConfigPath } from '../config.js';
import { formatMissingConfig } from '../config-helpers.js';

/**
 * Запустить открытие и дождаться старта процесса (не его завершения).
 * Возвращает открытый путь; без конфига или при отказе запуска — бросает.
 */
async function openConfig({ resolve = resolveConfigPath, spawnProcess = spawn, platform = process.platform } = {}) {
  const filePath = resolve();
  if (!filePath) throw new Error(formatMissingConfig(candidates()));
  if (platform !== 'win32') throw new Error(`открытие конфига умеет только Windows (платформа: ${platform})`);

  return new Promise((done, fail) => {
    let child;
    try {
      child = spawnProcess('rundll32.exe', ['url.dll,FileProtocolHandler', filePath], {
        detached: true, stdio: 'ignore', windowsHide: false,
      });
    } catch (e) {
      fail(e);
      return;
    }
    child.once('error', (e) => fail(new Error(`${filePath}: ${e.message}`)));
    child.once('spawn', () => {
      child.unref();
      done(filePath);
    });
  });
}

export { openConfig };
