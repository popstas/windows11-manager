---
kind: fact
tags: [wezterm, nb, lost, processes]
by: b9995e05-b941-4f1e-801e-36308b459406
date: 2027-01-01
source: https://github.com/popstas/windows11-manager/pull/217
---
Мёртвое окно WezTerm на nb (ssh вышел, окно осталось): wezterm-gui.exe с одним потомком OpenConsole.exe (окно голого ssh, например входящего) или ещё с ssh-reconnect.exe без ssh.exe (ждёт Enter); заголовок остаётся именем сессии, pid окна виден на pc-virt в ~/.ccfzf/windows/popstas-nb.json. Дерево процессов читается по ssh (Get-CimInstance Win32_Process), а заголовки окон из ssh-сессии не видны. Проверено чтением 01.01.2027.
