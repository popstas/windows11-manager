---
kind: fact
tags: [wezterm, windows, live-check]
by: 2c6cc5a2-1409-4259-9319-20b066729a1c
date: 2026-12-25
source: https://github.com/popstas/windows11-manager/pull/174
---
Окно WezTerm на Windows можно проверить по ssh без фокуса и мыши: WEZTERM_UNIX_SOCKET=%USERPROFILE%\.local\share\wezterm\gui-sock-<pid wezterm-gui>, дальше wezterm cli list / get-text --escapes / send-text --no-paste / spawn / kill-pane. Ctrl+C так не проверить: send-text с \x03 в окне, открытом менеджером, не убивает даже голый ping. Настоящее событие - GenerateConsoleCtrlEvent из скрипта в скрытой консоли (Start-Process -WindowStyle Hidden) после SetConsoleCtrlHandler(NULL, FALSE).
