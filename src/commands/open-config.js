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
 *
 * Нет ассоциации для расширения (на nb её для `.yaml` нет) — rundll32 показал
 * бы диалог «Чем открыть», поэтому файл идёт в `notepad.exe`. Ассоциация есть,
 * если задан выбор человека (`FileExts\<ext>\UserChoice`) или умолчание
 * класса `HKCR\<ext>`; проверка — `reg query` без шелла.
 */
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { candidates, resolveConfigPath } from '../config.js';
import { formatMissingConfig } from '../config-helpers.js';

/** `reg query` без шелла; ответ — stdout, а `''`, если ключа или значения нет. */
function queryReg(args) {
  return new Promise((done) => {
    execFile('reg', ['query', ...args], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      done(err ? '' : String(stdout));
    });
  });
}

/**
 * В выводе `reg query` есть строковое значение с настоящими данными. Умолчание
 * без значения `reg` печатает как `REG_SZ    (value not set)` (по-русски
 * «(значение не присвоено)») — язык разный, но скобка в начале всегда.
 */
const hasRegValue = (out) => /REG_SZ\s+[^\s(]/.test(out);

/** Назначена ли Windows программа для расширения (`.yaml`). */
async function hasAssociation(ext, { query = queryReg } = {}) {
  const userChoice = await query([
    `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${ext}\\UserChoice`, '/v', 'ProgId',
  ]);
  if (hasRegValue(userChoice)) return true;
  return hasRegValue(await query([`HKCR\\${ext}`, '/ve']));
}

/**
 * Запустить открытие и дождаться старта процесса (не его завершения).
 * Возвращает `{method: 'associated'|'notepad', path}`; `dryRun` ничего не
 * запускает и только называет выбранный способ. Без конфига или при отказе
 * запуска — бросает.
 */
async function openConfig({
  resolve = resolveConfigPath, spawnProcess = spawn, platform = process.platform,
  associated = hasAssociation, dryRun = false,
} = {}) {
  const filePath = resolve();
  if (!filePath) throw new Error(formatMissingConfig(candidates()));
  if (platform !== 'win32') throw new Error(`открытие конфига умеет только Windows (платформа: ${platform})`);

  const method = await associated(path.win32.extname(filePath).toLowerCase()) ? 'associated' : 'notepad';
  if (dryRun) return { method, path: filePath };
  const [command, args] = method === 'associated'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', filePath]]
    : ['notepad.exe', [filePath]];

  return new Promise((done, fail) => {
    let child;
    try {
      child = spawnProcess(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      fail(e);
      return;
    }
    child.once('error', (e) => fail(new Error(`${filePath}: ${e.message}`)));
    child.once('spawn', () => {
      child.unref();
      done({ method, path: filePath });
    });
  });
}

export { openConfig, hasAssociation };
