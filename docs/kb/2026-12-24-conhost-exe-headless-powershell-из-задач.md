---
kind: fact
tags: [nb, tray, schtasks]
by: cf90c26d-8e51-4920-913f-579cb5032ed6
date: 2026-12-24
source: windows11-manager#170
---
conhost.exe --headless powershell ... из задачи /it не открывает окон и ждёт ребёнка, но код выхода ребёнка теряет (возвращает 0). powershell -WindowStyle Hidden из такой задачи открывает Windows Terminal и забирает фокус.
