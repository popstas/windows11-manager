Rules based manager of windows state for Windows 11: position, desktop, pin.

## Attention
Project is dirty and will not work out of the box.

## Features:
- Place windows by config rules
- Find window by title/path regex
- Use PowerToys FancyZones layouts
- Actions: x, y, width, height, fancyZones monitor/position, pin
- Autoplace new windows after open
- Store/restore opened windows
- Set wallpapers by virtual desktop
- Opened windows stats
- Remember and restore window position per Claude Code session (claude-wt)
- Command line: place, store, restore, stats, claude-wt

Based on [MScholtes/VirtualDesktop CLI tool](https://github.com/MScholtes/VirtualDesktop).

I use it with:

- [windows-mqtt](https://github.com/popstas/windows-mqtt)
- Autohotkey


## Install
- Copy [config.example.yaml](config.example.yaml) to `config.yaml`
- See [examples](examples)

### With an agent

The repo is also a plugin for Claude Code and Codex. It carries two skills: `setup` walks
through the install on a Windows machine (dependencies, config, tray), `project-add` registers
a project in `claudeWt.projects`.

Claude Code:

```text
/plugin marketplace add popstas/windows11-manager
/plugin install windows11-manager@windows11-manager
```

Codex CLI:

```bash
codex plugin marketplace add popstas/windows11-manager
codex plugin add windows11-manager@windows11-manager
```

Then run `/windows11-manager:setup`. The skills live in [skills/](skills); to run them from a
working copy instead of the plugin snapshot, link the directory into the agent's skills folder
(`ln -s "$PWD/skills/setup" ~/.claude/skills/windows11-manager-setup`).

## Config

The config is a YAML file — `.yaml`, never `.yml`. It is data only: no code runs from
it. Searched in five places, first hit wins:

1. `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`
2. `%APPDATA%\windows11-manager\config.yaml`
3. `~/.config/windows11-manager.config.yaml`
4. `./windows11-manager.config.yaml` (current working directory)
5. `<repo>/config.yaml` (project root fallback)

Repeated fragments — placement templates and the like — go under the top-level
`x-anchors` key as YAML anchors and are pulled in with the merge key `<<`. The key is
stripped after parsing, so nothing under it reaches the manager: it exists only to
carry the anchors. Declaring them there rather than on the first rule that needs them
keeps the rules independent — otherwise the first rule is also the definition and
cannot be moved or deleted without silently breaking its neighbours.

```yaml
x-anchors:
  mon1RightThird: &mon1RightThird
    fancyZones: { monitor: 1, position: 3 }

windows:
  - <<: *mon1RightThird
    titleMatch: Telegram
```

Two commands help while writing or moving a config:

```bash
node src/index.js config-dump [path] [--json]   # print the parsed config (anchors resolved)
node src/index.js config-verify <a> <b>         # compare two configs, list the differing paths
```

`config-dump` without a path dumps whichever config the search order picked — the
answer to "which file is actually being read, and what did it turn into".
`config-verify` takes a `.yaml` config or a `.json` snapshot on either side and prints
each mismatch as a path; it exits with code 1 when anything differs, so a rewritten
config can be proved equivalent to the old one before it is deployed.

## Claude Windows Terminals sessions restore

Remembers where the Windows Terminal window of each Claude Code session sat, puts it
back when you re-enter that session, and brings the whole layout back after a crash.
Lives in `src/claude-wt/`.

### Scheme

A daemon ticks once a second and never spawns anything in that loop:

```mermaid
flowchart LR
    A[visible window handles] --> B[Windows Terminal windows only]
    B --> C[window title]
    C --> D{title -> session}
    D -->|ccfzf dump| E[session id]
    D -->|own title history| E
    E --> F[(state file<br/>slot per session)]
    F --> G[move window back<br/>position + virtual desktop]
```

1. Poll window handles — `EnumWindows` only, no per-window process lookup. A handle is
   resolved to a process exactly once in its lifetime, so a steady tick costs ~1 ms.
   The full `getWindows()` sweep costs ~21 ms and is never called in the loop.
2. Read the title of terminal windows only. Claude Code sets the terminal title to the
   session summary and prefixes it with a status glyph (`✳ ccfzf`) while it is working;
   the glyph is stripped before any comparison.
3. Resolve title → session id: first from the ccfzf dump, then from the module's own
   history of titles it has seen. A title claimed by two windows or two equally good
   sessions is refused rather than guessed.
4. Store a slot per session id — title history, cwd, bounds, virtual desktop number —
   in `claudeWt.statePath`, written atomically.
5. When a window's title settles on a known session, put the window back at the
   remembered rectangle and virtual desktop.

The virtual desktop number is read only at the moment a window is bound to a session:
that call spawns `VirtualDesktop11.exe`, and periodic exe spawns are exactly what this
project spent effort removing.

### What depends on ccfzf

[ccfzf](https://github.com/popstas/ccfzf) is a session picker for Claude Code. Two
distinct dependencies, with different consequences if missing:

- **The session dump** (`claudeWt.sessionsFile`, e.g. `~/.ccfzf.sessions.json`, seen
  from Windows as `V:\.ccfzf.sessions.json`) maps a window title to a session id, cwd
  and liveness for the 200 newest sessions. Without it the module falls back to its own
  title history, so it still recognises sessions it has already seen — but nothing else,
  and never on a fresh state file. The dump is re-read only when its mtime changes.
- **`ccfzf --session <id>`** enters a session non-interactively. Crash restore is built
  on it: `claudeWt.launch.args` is the command line used to bring a session back, and in
  the author's setup it runs `ssh` to a Linux host and calls `ccfzf --session {id}
  --kiosk`. Without that flag restore does not work; position memory still does.

Both are configurable — the launch command is entirely in the config, so a different
picker or a local (non-ssh) setup only changes `claudeWt.launch`.

Which terminal runs that command is a separate question from what the command is.
`claudeWt.terminals` is a registry, name → `{command, args, profileArgs}`; `wt` and
`wezterm` ship built in and can be overridden or added to. `claudeWt.terminal` names
the machine's default, but a request from ccfzf-picker can name a different terminal —
its `terminal` field wins, and an unrecognised name falls back to the default with a
line in stderr. Per-project profiles follow the same idea: `projects[].profiles` maps
terminal name to profile (`{wt: 'Site'}`), and the old flat `profile` field still works,
read as the `wt` profile. A terminal the map does not name gets the `wt` profile too:
it adds no `-p` flag to WezTerm (it has no `profileArgs`), but it reaches the remote
command as `{profileB64}` — the profile name in base64, empty when there is none. The
remote side prints it as OSC 1337 `SetUserVar=wt_profile=…`, and `wezterm/wezterm.lua`
colours the window by it; Windows Terminal ignores the sequence. A config that still sets `launch.command`/`launchNew.command`
directly is legacy for that block specifically — the registry stays off there, and the
other block can be migrated independently.

### Restore

Restore relaunches the remembered sessions one at a time, waits for each window to
appear and places it. It refuses to run while any session from the plan is still on
screen — restoring a session whose window is right there would give you a second window
onto the same transcript.

```bash
node src claude-wt watch                        # start the daemon
node src claude-wt status                       # remembered slots as JSON
node src claude-wt restore                      # bring back the last layout
node src claude-wt restore --force              # only the sessions that are missing
node src claude-wt restore --session <id> <id>  # specific sessions
node src claude-wt clear                        # forget everything
```

The same restore is reachable from `src/lib` (`restoreClaudeSessions()`), over HTTP
(`POST /claude-wt/restore` with `{force, sessionIds}`), over WebSocket (command
`claude-wt-restore`), and from the tray.

### Config

See the `claudeWt` block in [config.example.yaml](config.example.yaml). `statePath` is
required — the daemon refuses to start without it. Crash restore is manual by default:
on start the daemon reports that sessions were open before the reboot but launches
nothing unless `claudeWt.restore.auto` is set, because bringing up a handful of ssh
sessions on boot is too visible to do silently.

### Telegram inbox

The `claudeWt.inboxes` element `name: telegram` watches a local folder and opens a new
terminal window with a Claude session for every new `*.md` that lands in its root — the
folder is synced by syncthing from the host where a bot drops one file per forwarded
message. (The old `claudeWt.telegramInbox` block is no longer read: move it to `inboxes`
as `name: telegram`; the log warns while it is still in the config.) Each file
gets its own session and its own window, even if the previous one is still open. The
session is named `tg-<file name>`, or by the `sessionName` template: for
`2026-11-06_06-04-22_Olgazdez_424254.md`, `'{user}-tg-{date}'` gives
`Olgazdez-tg-2026-11-06` (placeholders `{base}`, `{date}`, `{time}`, `{user}`, `{id}`;
a file of another shape falls back to `tg-<file name>`). `sessionNameByUser` overrides
the template per sender: `{ planfix_bot: 'planfix-{task}-{date}' }` names a Planfix
notification batch `planfix-933149-2026-11-24`, where `{task}` is the first `/task/<id>`
link in the file text (no link: the `sessionName` name). A name already issued gets
`-2`, `-3`, so a second message from the same person on the same day opens as
`Olgazdez-tg-2026-11-06-2`. The remote command is `claudeWt.launchInbox` (placeholders `{cwd}`,
`{script}`, `{file}`, `{name}`), so the session is started by a script on the ssh side
rather than a bare `claude -n`; the terminal profile comes from `claudeWt.projects` by
`cwd`, as for project hotkeys.

The watcher lives in the service process (`node src mqtt`) and needs no broker. It
polls the folder (`pollMs`), skips hidden and syncthing temp files, conflict copies and
subfolders, waits until a file stops growing (`settleMs`), and remembers opened names
in a state file next to `claudeWt.statePath`, so a restart does not reopen anything.
Files already there on start are opened one by one, `gapMs` (1000 ms) apart. Inbox
windows never take focus. By default they run in background (`claudeWt.inboxBackground`,
the "Run inbox sessions in background" checkbox on the Daemon tab): the window of a
`skill` inbox is minimized and has no taskbar button until the session asks something or
finishes. A `script` inbox cannot pass a session id, so its window stays visible.
In WezTerm a background window (inbox or any other background launch) is never
shown: `claudeWt.backgroundHiddenStart` (default on, "Start background sessions
fully hidden" on the Daemon tab). Off, and in Windows Terminal, it flashes for a
moment before it is minimized.
`background` of an element overrides the checkbox; it and `gapMs` are edited in the YAML
(Settings → Open config), not in the form. Every opened and every skipped
file gets an `[inbox:telegram]` line in the app log. Off by default; see the example in
[config.example.yaml](config.example.yaml).

More inboxes go to the same `claudeWt.inboxes` list next to `telegram`, each with a `name`
(`email`, for mail saved as files by a poller): its own folder, script and session name
template, log lines `[inbox:<name>]` and state file `<name>-inbox.json` (for `telegram`
it stays `telegram-inbox.json`, session prefix `tg`). Elements have no defaults: `script`
or `skill` is required. A repeated name, or two enabled inboxes on one
folder or one state file, is an `[inbox]` error in the log and the later one is
skipped. Windows of all inboxes open one at a time through a single queue.

An element runs either a `script` (as above) or a `skill`: with `skill` the remote side
runs one command, `claude-wt inbox open --spec <base64>` (ccfzf), through the template
`claudeWt.launchInboxSpec` (`{cwd}`, `{profileB64}`, `{specB64}`). The command moves the
file to `processed/`, writes one line to a shared log and starts `claude -n <name>
"/<skill> @<file>"`. `skillByUser` picks the skill by the sender in the file name, `once`
sends a repeated key to `duplicates/` instead of opening it, `processedDir`,
`duplicatesDir` and `log` have defaults (`processed`, `duplicates`, `~/log/inbox.log`).
Both or neither of `script` and `skill` is a config error in the `[inbox]` log; the
spec contract is in [docs/adr/0002-inbox-open.md](docs/adr/0002-inbox-open.md).

A window that never came up leaves its file in the folder. Ten minutes after opening,
the watcher opens it once more (same session name) if the file is still in the root
and no window with that name is alive; the retry mark lives in the state file
(`retried`) and nothing is retried a day after opening. Applies to `script` inboxes too; a `skill` inbox sends `retry: true` in the spec, so the command does not reopen a file already moved to `processed/`.

#### Pausing the inboxes

All inboxes (`claudeWt.inboxes`) can be paused at once: tray menu
`Pause inbox` (`Paused` checkbox, or `10 min` ... `240 min`), the "Pause all inboxes
(until the service restarts)" checkbox in the settings window, or the CLI:

```
node src/index.js inbox pause [minutes]   # no minutes: until resume; up to 10080 (a week)
node src/index.js inbox resume
node src/index.js inbox status
```

The pause lives in the service's memory only: restarting the service or the tray ends
it, and it is never written to the YAML config. Files that arrive meanwhile are not
marked as processed; after the pause ends they open one by one, `gapMs` apart. A timed
pause ends on the next poll after its deadline, so laptop sleep does not extend it.
The same commands are `POST /inbox/pause` (body `{"minutes":30}` or `{}`),
`/inbox/resume` and `/inbox/status` on the local HTTP port; they answer 403 to
non-local clients, 400 to a bad `minutes`, and are not available over MQTT.

### Known limits

- Position is bound to a session, not a project: a new session in the same project is
  remembered separately.
- Sessions older than the 200 newest fall out of the ccfzf dump and are only recognised
  by titles the module has already seen.
- `lastLayout` holds the last tick that had windows, so sessions closed one by one while
  the daemon is alive drop out of it. Use `--session <id>` to bring those back.

## Tauri tray app

The **tauri-app** subfolder contains a system tray application that wraps the CLI. It lets you place windows and run the autoplacer without using the terminal.

### What it does
- **Tray menu**: Place Windows, Start/Stop Autoplacer, Start/Stop claude-wt, Restore claude sessions, Pause inbox (submenu, see [Pausing the inboxes](#pausing-the-inboxes)), Settings, Quit
- **Place Windows**: Runs `node src place` in the configured project directory
- **Autoplacer**: Starts or stops `node examples/autoplace-server.js` to automatically place new windows
- **claude-wt**: Starts or stops `node src/index.js claude-wt watch`; "Restore claude sessions" runs `claude-wt restore` (see [Claude Windows Terminals sessions restore](#claude-windows-terminals-sessions-restore))
- **Global hotkey**: Ctrl+Alt+Win+0 (default, the `place_hotkey` setting) triggers "Place Windows"
- **Settings**: Project path, autoplacer interval, run on startup, notifications

### Requirements
- Rust toolchain and C++ build tools (Visual Studio "C++ build tools" workload on Windows)
- Node.js and the main project configured (see [Install](#install))

### Run
```bash
cd tauri-app
npm install
npm run tauri dev
```
