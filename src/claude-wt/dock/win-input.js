// src/claude-wt/dock/win-input.js
/**
 * Буфер обмена и комбинация клавиш для доски (этап 3): `копир.` кладёт блок
 * кода в буфер, удержание ответа включает диктовку.
 *
 * Без нативных зависимостей: Windows PowerShell 5.1 есть на каждой машине, а
 * новый пакет со сборкой — риск выкатки. Цена — запуск PowerShell (~0,3–1 с) на
 * нажатие.
 *
 * Кодировка. Текст не проходит ни через командную строку, ни через кодовую
 * страницу консоли: скрипт уходит `-EncodedCommand` (UTF-16LE в base64), текст
 * — в stdin base64 от UTF-8, и PowerShell собирает строку сам. На проводе
 * только ASCII, кириллица и переводы строк доезжают как есть. В текст скрипта
 * не подставляется ничего, кроме чисел из белого списка (hwnd, коды клавиш).
 */
import { spawn as nodeSpawn } from 'node:child_process';

const TIMEOUT_MS = 10_000;
// Комбинации — короче: она ждёт в очереди нажатий доски, и поздний Ctrl+Space
// через десять секунд после удержания хуже, чем никакого.
const KEYS_TIMEOUT_MS = 4000;

// Коды виртуальных клавиш: модификаторы и клавиши, которые можно назвать в
// `claudeWt.dockDictation`. Всё прочее — комбинации нет.
const MODIFIERS = { ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b };
const NAMED = { space: 0x20, enter: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b };

/**
 * `ctrl+space`, `win+h`, `ctrl+alt+f9` → `{ mods: [vk], key: vk }` или `null`.
 * Регистр и пробелы не важны; клавиша одна и последняя, модификаторы без
 * повторов.
 */
function parseCombo(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parts = raw.toLowerCase().split('+').map((p) => p.trim());
  if (parts.some((p) => !p)) return null;
  const keyName = parts.pop();
  const mods = [];
  for (const p of parts) {
    const vk = MODIFIERS[p];
    if (!vk || mods.includes(vk)) return null;
    mods.push(vk);
  }
  let key = NAMED[keyName];
  if (!key && /^[a-z0-9]$/.test(keyName)) key = keyName.toUpperCase().charCodeAt(0);
  const fn = /^f([1-9]|1[0-9]|2[0-4])$/.exec(keyName);
  if (!key && fn) key = 0x6f + Number(fn[1]);
  return key ? { mods, key } : null;
}

/** Скрипт PowerShell в виде для `-EncodedCommand`. */
const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');

/** Переводы строк в виде Windows: буфер читают и Блокнот, и старые программы. */
const crlf = (text) => String(text).replace(/\r\n|\r|\n/g, '\r\n');

// Текст — из stdin. SetDataObject с повторами: буфер бывает занят другой
// программой на миг. Нужен STA — `-STA` в аргументах.
const COPY_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Windows.Forms',
  '$b = [Console]::In.ReadToEnd().Trim()',
  '$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b))',
  '[System.Windows.Forms.Clipboard]::SetDataObject($t, $true, 10, 50)',
  "'ok'",
].join('\n');

/**
 * Скрипт комбинации: переднее окно — `hwnd`, иначе ничего не жмёт (`foreground`).
 * Проверка — в том же процессе, прямо перед нажатием: между проверкой в службе
 * и запуском PowerShell окно могло смениться.
 */
function keysScript({ mods, key }, hwnd) {
  const nums = [...mods, key, hwnd];
  if (!nums.every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error('bad combo or hwnd');
  const down = [...mods, key].map((vk) => `[W11mKeys]::keybd_event(${vk}, 0, 0, [UIntPtr]::Zero)`);
  const up = [key, ...[...mods].reverse()].map((vk) => `[W11mKeys]::keybd_event(${vk}, 0, 2, [UIntPtr]::Zero)`);
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class W11mKeys {"
      + ' [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();'
      + ' [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }\'',
    `if ([W11mKeys]::GetForegroundWindow().ToInt64() -ne ${hwnd}) { 'foreground'; exit 0 }`,
    ...down,
    ...up,
    "'ok'",
  ].join('\n');
}

const ARGS = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'];

function createWinInput({ spawn = nodeSpawn, timeoutMs = TIMEOUT_MS, keysTimeoutMs = KEYS_TIMEOUT_MS } = {}) {
  /** Запустить скрипт; `{ ok, out }` или `{ ok: false, reason }`. Не бросает. */
  function run(script, stdin = '', limitMs = timeoutMs) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn('powershell.exe', [...ARGS, encode(script)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        resolve({ ok: false, reason: e.message });
        return;
      }
      let out = '';
      let err = '';
      let done = false;
      const finish = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res);
      };
      const timer = setTimeout(() => {
        child.kill?.();
        finish({ ok: false, reason: `powershell не ответил за ${limitMs} мс` });
      }, limitMs);
      timer.unref?.();
      child.stdout?.on('data', (d) => { out += d; });
      child.stderr?.on('data', (d) => { err += d; });
      child.on('error', (e) => finish({ ok: false, reason: e.message }));
      child.on('close', (code) => {
        const text = String(out).trim();
        if (code === 0) finish({ ok: true, out: text });
        else finish({ ok: false, reason: `код ${code}: ${String(err).trim().split(/\r?\n/)[0] ?? ''}` });
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(stdin);
    });
  }

  /** Текст в буфер обмена. */
  async function copy(text) {
    const res = await run(COPY_SCRIPT, Buffer.from(crlf(text), 'utf8').toString('base64'));
    if (!res.ok) return res;
    return res.out === 'ok' ? { ok: true } : { ok: false, reason: `ответ ${JSON.stringify(res.out.slice(0, 80))}` };
  }

  /** Нажать комбинацию, если переднее окно — `hwnd`. `foreground: false` — окно сменилось, ничего не нажато. */
  async function sendKeys(combo, hwnd) {
    let script;
    try {
      script = keysScript(combo, hwnd);
    } catch (e) {
      return { ok: false, reason: e.message };
    }
    const res = await run(script, '', keysTimeoutMs);
    if (!res.ok) return res;
    if (res.out === 'foreground') return { ok: false, foreground: false, reason: 'переднее окно сменилось' };
    return res.out === 'ok' ? { ok: true } : { ok: false, reason: `ответ ${JSON.stringify(res.out.slice(0, 80))}` };
  }

  return { copy, sendKeys };
}

export { createWinInput, parseCombo, keysScript, crlf, encode, COPY_SCRIPT };
