---
kind: fact
tags: [nb, tray, windows]
by: cf90c26d-8e51-4920-913f-579cb5032ed6
date: 2026-12-24
source: windows11-manager#170
---
На nb (Windows 11 с ExplorerPatcher) трей классический: значки читаются из ToolbarWindow32 окон TrayNotifyWnd и NotifyIconOverflowWindow без открытия переполнения (scripts/tray-icons.ps1). Managed UI Automation кнопок этих тулбаров не перечисляет.
