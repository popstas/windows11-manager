/**
 * Озвучка вопросов: очередь, проигрыватель готового аудио и синтезатор.
 *
 * Сообщения не перекрываются: следующее начинается после конца предыдущего, по
 * порядку прихода. Задание — либо готовое аудио (`audio: {format, data}`), оно
 * пишется во временный файл и играется проигрывателем, файл удаляется после
 * проигрывания и после ошибки; либо текст по отрезкам для синтезатора.
 *
 * Оба — за интерфейсом (`player.play(file)`, `speaker.speak({segments,
 * voices})` → Promise), в тестах фейки. На Windows оба — скрытый PowerShell:
 *
 * - Проигрыватель — WPF `MediaPlayer` (PresentationCore, есть в любой Windows
 *   11). Окна нет, фокус не трогается. Без цикла сообщений он открывает файл и
 *   двигает `Position`, и `Position` доходит ровно до длительности — по этому
 *   ловится конец; 250 мс после него — чтобы буфер вывода не срезал хвост.
 *   WMPlayer.OCX без цикла сообщений стоит в «transitioning» и не играет
 *   (пробы на nb 2026-12-05, mp3 и wav).
 * - Синтезатор — System.Speech (SAPI). OneCore (Windows.Media.SpeechSynthesis)
 *   на nb знает только русских Irina и Pavel, английского голоса там нет, а
 *   SAPI — Irina Desktop и Zira Desktop. Весь текст читается одним `Speak` с
 *   SSML `<voice>` на отрезок — без пауз между запусками; голос подбирается по
 *   цепочке подстрок среди установленных, затем любой голос языка, затем голос
 *   системы. Звук — в устройство по умолчанию.
 */
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { shortText } from './say-helpers.js';

/** Сколько сообщений, считая звучащее, очередь держит; дальше — отказ. */
const MAX_QUEUE = 20;

/** Жёсткий предел на одно сообщение; скрипты выходят сами раньше. */
const RUN_TIMEOUT_MS = 15 * 60 * 1000;

const FILE_ENV = 'W11M_AUDIO_FILE';
const REQUEST_ENV = 'W11M_SAY';

// Скрипты только ASCII: PowerShell 5 читает их в ANSI. Данные — через
// переменные окружения, без кавычек в командной строке.

const PLAY_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName PresentationCore
$p = New-Object System.Windows.Media.MediaPlayer
$p.Open([Uri]$env:${FILE_ENV})
$t = 0
while (-not $p.NaturalDuration.HasTimeSpan) {
  if ($t -ge 100) { $p.Close(); [Console]::Error.WriteLine('cannot open media'); exit 2 }
  Start-Sleep -Milliseconds 50
  $t++
}
$dur = $p.NaturalDuration.TimeSpan
$p.Play()
$limit = [DateTime]::Now.Add($dur).AddSeconds(5)
while ($p.Position -lt $dur -and [DateTime]::Now -lt $limit) { Start-Sleep -Milliseconds 100 }
Start-Sleep -Milliseconds 250
$p.Close()
[Console]::Out.WriteLine('played ' + [int]$dur.TotalMilliseconds + ' ms')
`;

const SPEAK_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$req = $env:${REQUEST_ENV} | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$installed = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo })
function Pick($chain, $lang) {
  foreach ($want in @($chain)) {
    $hit = $installed | Where-Object { $_.Name -like ('*' + $want + '*') } | Select-Object -First 1
    if ($hit) { return $hit.Name }
  }
  $hit = $installed | Where-Object { $_.Culture.Name -like ($lang + '*') } | Select-Object -First 1
  if ($hit) { return $hit.Name }
  return $null
}
$voice = @{ ru = (Pick $req.voices.ru 'ru'); en = (Pick $req.voices.en 'en') }
$pb = New-Object System.Speech.Synthesis.PromptBuilder
foreach ($seg in @($req.segments)) {
  $name = $voice[$seg.lang]
  if ($name) { $pb.StartVoice($name); $pb.AppendText($seg.text); $pb.EndVoice() }
  else { $pb.AppendText($seg.text) }
}
$s.SetOutputToDefaultAudioDevice()
$s.Speak($pb)
$s.Dispose()
[Console]::Out.WriteLine('voices ru=' + $voice.ru + ' en=' + $voice.en)
`;

/** `-EncodedCommand` — UTF-16LE в base64: многострочный скрипт без экранирования. */
function encodedCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Скрытый PowerShell со скриптом. `windowsHide` — консоль не появляется,
 * скрытое окно фокус не берёт. Код выхода 0 — строка stdout, иначе отказ с
 * хвостом stderr.
 */
function runPowerShell({ spawn, script, env, timeoutMs }) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand(script)];
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn('powershell.exe', args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...env },
      });
    } catch (e) {
      reject(e);
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout = (stdout + chunk).slice(-500); });
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-500); });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    timer.unref?.();
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`powershell exit ${code ?? signal}: ${stderr.trim()}`));
    });
  });
}

/** Проигрыватель файла (mp3, wav) на WPF `MediaPlayer`. */
function createMediaPlayer({ spawn = nodeSpawn, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  return {
    play: (file) => runPowerShell({ spawn, script: PLAY_SCRIPT, env: { [FILE_ENV]: file }, timeoutMs }),
  };
}

/** Синтезатор на System.Speech: отрезки по письму, голос на отрезок. */
function createSapiSpeaker({ spawn = nodeSpawn, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  return {
    speak: ({ segments, voices }) => runPowerShell({
      spawn, script: SPEAK_SCRIPT, env: { [REQUEST_ENV]: JSON.stringify({ segments, voices }) }, timeoutMs,
    }),
  };
}

function defaultDir() {
  return path.join(os.tmpdir(), 'windows11-manager-say');
}

/**
 * Очередь. `enqueue(job)` сразу отвечает `{ok: true, position}`: 1 —
 * звучит сейчас, 2 — после одного и т.д.; конца не ждёт. Задание:
 * `{audio: {format, data: Buffer}, text, id, fallback?: {segments, voices}}`
 * или `{segments, voices, text, id}`. Упал проигрыватель — `fallback` читает
 * синтезатор в том же месте очереди. `idle()` — обещание пустой очереди.
 *
 * На старте удаляет аудио, оставшееся в своём каталоге от упавшего процесса.
 */
function createSayQueue({
  speaker, player, log = () => {}, dir = defaultDir(), fs = nodeFs, maxQueue = MAX_QUEUE,
}) {
  const pending = [];
  let current = null;
  let seq = 0;
  let idleWaiters = [];

  try {
    for (const name of fs.readdirSync(dir)) {
      if (/\.(mp3|wav)$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    // Каталога ещё нет — убирать нечего.
  }

  const label = (job) => [
    job.file ? `${job.format}` : 'tts',
    job.id && `id=${job.id}`,
    job.text && `«${shortText(job.text)}»`,
  ].filter(Boolean).join(' ');

  function remove(file) {
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      log(`say: временный файл не удалён ${file}: ${e.message}`, 'warn');
    }
  }

  function size() {
    return pending.length + (current ? 1 : 0);
  }

  async function run() {
    if (current) return;
    while (pending.length) {
      current = pending.shift();
      try {
        const out = current.file
          ? await player.play(current.file)
          : await speaker.speak({ segments: current.segments, voices: current.voices });
        log(`say: прочитано ${label(current)}${out ? ` (${out})` : ''}`);
      } catch (e) {
        log(`say: не прочитано ${label(current)}: ${e.message}`, 'error');
        // Плеер упал — текст того же сообщения читает SAPI, в том же месте
        // очереди: вопрос должен прозвучать.
        if (current.fallback) {
          try {
            const out = await speaker.speak(current.fallback);
            log(`say: прочитано через SAPI вместо аудио ${label(current)}${out ? ` (${out})` : ''}`);
          } catch (e2) {
            log(`say: не прочитано и через SAPI ${label(current)}: ${e2.message}`, 'error');
          }
        }
      } finally {
        if (current.file) remove(current.file);
        current = null;
      }
    }
    const waiters = idleWaiters;
    idleWaiters = [];
    waiters.forEach((resolve) => resolve());
  }

  function enqueue({
    audio = null, segments = [], voices = {}, text = '', id = '', fallback = null,
  }) {
    if (size() >= maxQueue) return { ok: false, error: 'queue full' };
    let job;
    if (audio) {
      seq += 1;
      const file = path.join(dir, `${Date.now()}-${process.pid}-${seq}.${audio.format}`);
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, audio.data);
      } catch (e) {
        log(`say: временный файл не записан ${file}: ${e.message}`, 'error');
        return { ok: false, error: 'cannot write temp file' };
      }
      const sapi = fallback ? { segments: fallback.segments, voices: fallback.voices } : null;
      job = { file, format: audio.format, text, id, fallback: sapi };
    } else {
      job = { segments, voices, text, id };
    }
    pending.push(job);
    const position = size();
    log(`say: в очереди #${position} ${label(job)}${audio ? ` (${audio.data.length} байт)` : ''}`);
    run();
    return { ok: true, position };
  }

  function idle() {
    if (!size()) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.push(resolve));
  }

  /** Остановка службы: ждущие не прозвучат, их файлы удаляются. Звучащее доигрывает. */
  function clear() {
    for (const job of pending.splice(0)) if (job.file) remove(job.file);
  }

  return { enqueue, idle, clear, size };
}

export {
  createSayQueue, createSapiSpeaker, createMediaPlayer, encodedCommand,
  PLAY_SCRIPT, SPEAK_SCRIPT, MAX_QUEUE, FILE_ENV, REQUEST_ENV,
};
