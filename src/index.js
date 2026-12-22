import fs from 'node:fs';
import path from 'node:path';
import { program } from 'commander';
import * as winMan from './lib/index.js';
import { registerServiceShutdown } from './mqtt/shutdown.js';
winMan.watchAppliedLayouts();

start();

async function start() {
  program.option('--first');

  program
    .command('place')
    .option('-v, --verbose', 'verbose placement logging')
    .action((options) => winMan.placeWindows({ verbose: options.verbose }));
  program
    .command('store')
    .action(() => {
      winMan.storeWindows();
      process.exit(0);
    });
  program
    .command('restore')
    .option('-v, --verbose', 'verbose logging')
    .action(async () => {
      await winMan.restoreWindows();
      process.exit(0);
    });

  program.command('clear').action(() => {
    winMan.clearWindows();
    process.exit(0);
  });

  program.command('reload').action(() => {
    winMan.reloadConfigs();
    process.exit(0);
  });

  program.command('wallpapers').action(async () => {
    await winMan.setWallpapers();
    process.exit(0);
  });

  program.command('open-default').action(() => {
    const config = winMan.getConfig();
    const stored = config?.store?.default;
    if (stored) {
      if (stored.apps) stored.windows = stored.apps.map(p => ({ path: p }));
      winMan.openStore(stored);
    }
    process.exit(0);
  });

  program
    .command('place-window')
    .option('--window <window>', 'window title or "current"', 'current')
    .option('--monitor <monitor>', 'monitor number', '1')
    .option('--position <position>', 'zone position number', '1')
    .action(async (options) => {
      const rule = {
        window: options.window,
        fancyZones: { monitor: options.monitor, position: options.position },
      };
      await winMan.placeWindowByConfig(rule);
    });

  program
    .command('mqtt')
    .description('Служба: http-транспорт, команды окон и — при настроенном брокере — MQTT и экспорт в Home Assistant')
    .action(async () => {
      const { startService } = await import('./mqtt/service.js');
      const log = (message, level = 'info') => {
        if (level === 'error') console.error(`[mqtt] ${message}`);
        else console.log(`[mqtt] ${message}`);
      };
      // Общая сетка под всеми долгоживущими обработчиками этого процесса.
      // Здесь живут разом клиент MQTT, экспорт в Home Assistant, статистика
      // окон, автоматическая расстановка и сторож демона claude-wt, а node 22
      // на необработанном отклонении выходит целиком и молча. Tauri при этом
      // поднимает заново только демона claude-wt, но не эту службу, так что
      // одно упавшее обещание в расстановщике уносило бы вообще всё — и
      // человек узнавал бы об этом по остывшей панели.
      process.on('unhandledRejection', (reason) => {
        const detail = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
        log(`необработанное отклонение обещания, служба продолжает работу: ${detail}`, 'error');
      });
      // uncaughtException сюда намеренно не добавлен: синхронные исключения
      // ловятся на месте (обработчики таймеров), а глушить их скопом — значит
      // оставлять процесс жить в состоянии, про которое ничего не известно.

      const service = startService({ winMan, config: winMan.getConfig(), log });
      // stop() — единственный, кто публикует availability: offline. Без этих
      // подписок он не звался никогда, и Home Assistant показывал все
      // переключатели живыми даже после остановки службы из трея: и `online`,
      // и состояния слотов уходят retained. Падение и reboot перекрыты
      // завещанием брокеру (см. mqtt/service.js).
      registerServiceShutdown({ stop: service.stop, log });
    });

  program.command('stats').action(() => {
    const stats = winMan.getStats();
    console.log(stats);
  });

  program.command('dashboard').action(async () => {
    const config = winMan.getConfig();
    const { resolveMatchList } = await import('./store.js');

    let stats = {};
    try {
      stats = winMan.getStats();
    } catch (e) {
      stats = { error: e.message };
    }

    let store = {};
    try {
      if (config.store?.path && fs.existsSync(config.store.path)) {
        store = JSON.parse(fs.readFileSync(config.store.path, 'utf8'));
      }
    } catch (e) {
      store = { error: e.message };
    }

    const cfgPath = config._configPath || '';
    let configContent = '';
    try {
      if (cfgPath && fs.existsSync(cfgPath)) {
        configContent = fs.readFileSync(cfgPath, 'utf8');
      }
    } catch (e) {
      configContent = 'Error reading config: ' + e.message;
    }

    const logPath = path.resolve(process.cwd(), 'data/windows11-manager.log');
    let logTail = [];
    try {
      if (fs.existsSync(logPath)) {
        const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
        logTail = lines.slice(-10);
      }
    } catch (e) {
      logTail = ['Error reading log: ' + e.message];
    }

    let apps = [];
    try { apps = winMan.getAppsWithIcons(); } catch (e) { apps = []; }

    let matchList = [];
    try { matchList = resolveMatchList(config); } catch (e) { matchList = []; }

    console.log(JSON.stringify({ stats, store, apps, matchList, configPath: cfgPath, configContent, logPath, logTail }));
    process.exit(0);
  });

  const claudeWt = program.command('claude-wt').description('remember Claude Code window positions');

  claudeWt.command('watch').action(async () => {
    const mod = await import('./claude-wt/index.js');
    mod.startClaudeWt();
    // Уход по сигналу — единственный способ остановиться по-хорошему:
    // stopClaudeWt() убирает опубликованный файл окон, и сторож в MQTT-службе не
    // найдёт в нём pid процесса, которого больше нет. Демон, снятый жёстко
    // (из трея это TerminateProcess, и обработчик не позовут), файл, конечно,
    // оставит — на этот случай у сторожа срок годности pid.
    let stopping = false;
    const shutdown = (signal) => {
      if (stopping) return;
      stopping = true;
      console.log(`[claude-wt] ${signal}: останавливаюсь и убираю файл окон`);
      mod.stopClaudeWt();
      process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  });

  claudeWt.command('status').action(async () => {
    const mod = await import('./claude-wt/index.js');
    console.log(JSON.stringify(mod.claudeWtStatus(), null, 2));
    process.exit(0);
  });

  claudeWt
    .command('place <mode>')
    .description('разложить окна сессий claude: tile | cascade | \'{"mode":"group","groups":[[head, детей...]],"selected":id}\'')
    .action(async (mode) => {
      const { parseArrangePayload } = await import('./claude-layout-helpers.js');
      const parsed = parseArrangePayload(mode);
      if (!parsed) {
        console.log(`unknown layout: ${mode} (ожидается tile, cascade или json с mode: group)`);
        process.exit(1);
      }
      const res = await winMan.arrangeClaudeWindows({
        ...parsed,
        log: (message, level = 'info') => {
          if (level === 'error') console.error(message);
          else if (level === 'warn') console.warn(message);
          else console.log(message);
        },
      });
      if (!res.ok) {
        console.log(res.reason);
        process.exit(1);
      }
      process.exit(0);
    });

  claudeWt
    .command('restore')
    .description('alias for "snapshots-restore last"')
    .option('--session <id...>', 'restore only these sessions from the snapshot')
    .option('--slots', 'restore from the live slots instead of a snapshot (legacy)')
    .option('--force', 'with --slots: bring back only the sessions that are missing')
    .action(async (options) => {
      const mod = await import('./claude-wt/restore.js');
      // По умолчанию — самый свежий снимок. lastLayout обнуляется через секунду
      // после закрытия окон (демон переписывает его тем, что видит на экране),
      // поэтому восстановление по нему работало только сразу после перезагрузки.
      const { skipped } = options.slots
        ? await mod.restoreClaudeSessions({ force: options.force, sessionIds: options.session })
        : await mod.restoreSnapshot({ id: 'last', sessionIds: options.session });
      process.exit(skipped.length ? 1 : 0);
    });

  claudeWt
    .command('snapshots-list')
    .description('list remembered session layouts')
    .option('--json', 'print the raw structure instead of a table')
    .action(async (options) => {
      const mod = await import('./claude-wt/snapshotter.js');
      const { getClaudeWtConfig } = await import('./claude-wt/index.js');
      const snapshots = mod.listSnapshots(getClaudeWtConfig());
      if (options.json) {
        console.log(JSON.stringify({ ok: true, snapshots }, null, 2));
        process.exit(0);
      }
      if (!snapshots.length) console.log('[claude-wt] no snapshots yet');
      for (const s of snapshots) {
        console.log(`${s.id}  ${s.sessions.length} session(s)`);
        for (const x of s.sessions) {
          const where = `desktop ${x.desktop ?? '—'} · monitor ${x.monitor ?? '—'}`;
          console.log(`    ${x.title || x.id}  (${where})`);
        }
      }
      process.exit(0);
    });

  claudeWt
    .command('snapshots-restore [id]')
    .description('bring back a remembered layout ("last" for the newest)')
    .option('--session <id...>', 'restore only these sessions from the snapshot')
    .action(async (id, options) => {
      const mod = await import('./claude-wt/restore.js');
      const { skipped } = await mod.restoreSnapshot({ id: id ?? 'last', sessionIds: options.session });
      process.exit(skipped.length ? 1 : 0);
    });

  claudeWt
    .command('windows-path')
    .description('print the path of the published windows file')
    // Спрашивает трей, один раз при запуске и по «Reload Configs»: список
    // отслеживаемых окон он читает из этого файла сам, а путь к нему лежит в
    // YAML-конфиге, который Rust не разбирает вовсе (как и tileZones рядом).
    // На stdout — только путь, без пометок: его читает программа.
    .action(async () => {
      const mod = await import('./claude-wt/index.js');
      const { windowsFile } = mod.getClaudeWtConfig();
      if (!windowsFile) {
        console.error('claudeWt.windowsFile не задан в конфиге');
        process.exit(1);
      }
      console.log(windowsFile);
      process.exit(0);
    });

  claudeWt
    .command('windows-clear')
    .description('remove the published windows file of a daemon that is no longer running')
    .action(async () => {
      const mod = await import('./claude-wt/index.js');
      const { windowsFile } = mod.getClaudeWtConfig();
      mod.removeWindowsFile(windowsFile);
      console.log(`[claude-wt] cleared ${windowsFile || '(windowsFile not set)'}`);
      process.exit(0);
    });

  claudeWt.command('clear').action(async () => {
    const mod = await import('./claude-wt/index.js');
    const { statePath } = mod.getClaudeWtConfig();
    if (statePath && fs.existsSync(statePath)) fs.unlinkSync(statePath);
    console.log(`[claude-wt] cleared ${statePath}`);
    process.exit(0);
  });

  claudeWt
    .command('tile-zones <action> [text]')
    .description('read/write claudeWt.tileZones в живом конфиге: get | set <text>')
    .action(async (action, text) => {
      const mod = await import('./commands/tile-zones-commands.js');
      try {
        if (action === 'get') {
          console.log(mod.readTileZonesText());
        } else if (action === 'set') {
          const zones = mod.writeTileZonesText(text ?? '');
          console.log(`[claude-wt] tileZones сохранены: ${zones.length} зон(ы)`);
        } else {
          console.error(`unknown action: ${action} (ожидается get или set)`);
          process.exit(1);
        }
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
      process.exit(0);
    });

  claudeWt
    .command('default-zones <action> [text]')
    .description('read/write claudeWt.defaultZones в живом конфиге: get | set <text>')
    .action(async (action, text) => {
      const mod = await import('./commands/default-zones-commands.js');
      try {
        if (action === 'get') {
          console.log(mod.readDefaultZonesText());
        } else if (action === 'set') {
          const zones = mod.writeDefaultZonesText(text ?? '');
          console.log(`[claude-wt] defaultZones сохранены: ${zones.length} зон(ы)`);
        } else {
          console.error(`unknown action: ${action} (ожидается get или set)`);
          process.exit(1);
        }
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
      process.exit(0);
    });

  claudeWt
    .command('head-zones <action> [text]')
    .description('read/write claudeWt.headZones в живом конфиге: get | set <text>')
    .action(async (action, text) => {
      const mod = await import('./commands/head-zones-commands.js');
      try {
        if (action === 'get') {
          console.log(mod.readHeadZonesText());
        } else if (action === 'set') {
          const zones = mod.writeHeadZonesText(text ?? '');
          console.log(`[claude-wt] headZones сохранены: ${Object.keys(zones).length} монитор(а)`);
        } else {
          console.error(`unknown action: ${action} (ожидается get или set)`);
          process.exit(1);
        }
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
      process.exit(0);
    });

  claudeWt
    .command('config <action> [json]')
    .option('--dry-run', 'open: только назвать способ ({method, path}), ничего не запускать')
    .description('read/write скалярные поля claudeWt/homeassistant в живом конфиге: get | set <json> | open [--dry-run]')
    // Спрашивает и пишет окно настроек трея (вкладка Claude): YAML Rust не
    // разбирает вовсе, как и в случае с tile-zones рядом. На stdout у `get` —
    // только JSON, без пометок: его читает программа.
    .action(async (action, json, options) => {
      const mod = await import('./commands/claude-config-commands.js');
      try {
        if (action === 'get') {
          console.log(JSON.stringify(mod.readClaudeConfig()));
        } else if (action === 'set') {
          let patch;
          try {
            patch = JSON.parse(json ?? '{}');
          } catch (e) {
            throw new Error(`аргумент не разбирается как JSON: ${e.message}`);
          }
          const names = mod.writeClaudeConfig(patch);
          console.log(`[claude-wt] config сохранён: ${names.length ? names.join(', ') : 'менять было нечего'}`);
        } else if (action === 'open') {
          // Кнопка «Open config» окна настроек: файл открывает системная
          // ассоциация, на stdout — открытый путь для статуса окна.
          const { openConfig } = await import('./commands/open-config.js');
          const res = await openConfig({ dryRun: Boolean(options.dryRun) });
          console.log(options.dryRun ? JSON.stringify(res) : res.path);
        } else {
          console.error(`unknown action: ${action} (ожидается get, set или open)`);
          process.exit(1);
        }
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
      process.exit(0);
    });

  // Порт http-службы на этой машине. Без конфига служба не поднялась бы вовсе,
  // но клиенту это не повод падать: пробует порт по умолчанию и говорит об этом.
  async function servicePort(tag) {
    const { getConfig } = await import('./config.js');
    let port = 9722;
    try {
      port = getConfig().httpPort ?? 9722;
    } catch (e) {
      console.error(`${tag} config is not readable, trying port ${port}: ${e.message.split('\n')[0]}`);
    }
    return port;
  }

  // Спрятанными кнопками владеет служба, поэтому сначала просят её. Не
  // отвечает (убита из трея, упала, не запущена) — кнопки возвращаются прямо
  // через аддон: иначе спрятанное оставалось бы спрятанным до перезапуска
  // explorer, а пункт трея «Show all taskbar buttons» не делал бы ничего
  // (финальное ревью, I2). Ответ с ошибкой — не «не отвечает»: служба жива.
  async function taskbarCall(route, body = {}) {
    const port = await servicePort('[claude-wt]');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/claude-wt/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(1500),
      });
      const text = await res.text();
      console.log(text);
      // HTTP 200 с {ok:false} — отказ (например, запоздалый release у свежей службы).
      let ok = false;
      try { ok = JSON.parse(text)?.ok === true; } catch { /* не JSON — не успех */ }
      process.exit(res.ok && ok ? 0 : 1);
    } catch (e) {
      const why = e.cause?.code ?? e.message;
      console.error(`[claude-wt] service is not reachable on port ${port}: ${why}`);
      const { returnTerminalTabs } = await import('./mqtt/taskbar-hide.js');
      const { supported, shown } = returnTerminalTabs(winMan);
      if (!supported) {
        console.error('[claude-wt] no DeleteTab/AddTab in node-window-manager: nothing to return');
        process.exit(1);
      }
      console.log(`[claude-wt] returned taskbar buttons directly: AddTab on ${shown} terminal window(s); `
        + 'explicit hide marks are kept and applied again when the service starts');
      // AddTab cannot confirm that the service removed the mail file and lock.
      process.exit(route === 'taskbar-release' ? 1 : 0);
    }
  }

  claudeWt
    .command('taskbar-show-all')
    .description('return every hidden taskbar button of Claude terminal windows')
    // Тот же маршрут, что и у пункта трея; служба заодно сбрасывает отметки.
    .action(() => taskbarCall('taskbar-show-all'));

  claudeWt
    .command('taskbar-release')
    .description('return every hidden taskbar button but keep the hide marks (the tray runs it before stopping the service)')
    // Трей зовёт это перед kill-ом службы: kill не даёт ей вернуть кнопки
    // самой, а следующий старт спрячет по отметкам снова.
    // `startedAt` — старт этого процесса: служба, поднятая позже, отклонит
    // запоздалую просьбу и продолжит прятать.
    .action(() => taskbarCall('taskbar-release', { startedAt: Math.round(performance.timeOrigin) }));

  claudeWt
    .command('open-project')
    .description('focus the last open session for a project cwd, or spawn a fresh named Claude')
    .requiredOption('--cwd <path>', 'Linux project directory')
    .requiredOption('--name <name>', 'display name for a newly spawned session')
    .action(async (options) => {
      const mod = await import('./claude-wt/project.js');
      const res = await mod.openClaudeProject({ cwd: options.cwd, name: options.name });
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.ok ? 0 : 1);
    });

  // Пауза наблюдателя входящих живёт в памяти службы, поэтому CLI только
  // просит её. Трей зовёт ровно эти команды: в stdout JSON ответа, код выхода
  // 0 при 2xx и 1 иначе (служба недоступна, 400 на плохое число минут).
  async function inboxCall(route, body = {}) {
    const port = await servicePort('[inbox]');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/inbox/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(1500),
      });
      const text = await res.text();
      if (res.ok) {
        console.log(text);
        process.exit(0);
      }
      console.error(text);
      process.exit(1);
    } catch (e) {
      const why = e.cause?.code ?? e.message;
      console.error(`[inbox] service is not reachable on port ${port}: ${why}`);
      process.exit(1);
    }
  }

  const inbox = program.command('inbox').description('pause and resume the inbox watcher of the running service');

  inbox
    .command('pause')
    .description('pause the inbox watcher: for [minutes], or until resume when omitted')
    .argument('[minutes]', 'pause length in minutes; the service validates it')
    .action(async (minutes) => {
      const { pauseRequestBody } = await import('./claude-wt/inbox-pause-helpers.js');
      await inboxCall('pause', pauseRequestBody(minutes));
    });

  inbox
    .command('resume')
    .description('resume the inbox watcher')
    .action(() => inboxCall('resume'));

  inbox
    .command('status')
    .description('show whether the inbox watcher is paused')
    .action(() => inboxCall('status'));

  program
    .command('config-dump')
    .description('показать разобранный конфиг: по умолчанию YAML, при --json — JSON')
    .argument('[path]', 'путь к конфигу; по умолчанию — тот, что выбрал бы менеджер')
    .option('--json', 'вывести JSON вместо YAML')
    .action(async (file, options) => {
      const { dumpConfig } = await import('./commands/config-commands.js');
      // Диагностическая команда обязана объяснять отказ словами: сырой стек
      // ловит тот, у кого выкатка уже выглядит сломанной.
      let out;
      try {
        out = dumpConfig(file, { json: options.json });
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
      console.log(out);
      process.exit(0);
    });

  program
    .command('config-verify')
    .description('сравнить два конфига (.json-снимок или .yaml) и показать расхождения')
    .argument('<a>', 'первый файл')
    .argument('<b>', 'второй файл')
    .action(async (a, b) => {
      const { verifyConfigs } = await import('./commands/config-commands.js');
      let result;
      try {
        result = verifyConfigs(a, b);
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
      for (const line of result.lines) console.log(line);
      process.exit(result.ok ? 0 : 1);
    });

  program.allowExcessArguments();
  program.parse();
}
