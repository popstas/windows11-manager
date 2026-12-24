---
kind: fact
tags: [tests, worktree]
by: 695af525-5b6a-45fd-8505-aed90ac73a53
date: 2026-12-24
source: windows11-manager#168
---
В свежем worktree нет `node_modules` и собранного `vendor/node-window-manager/dist` (оба вне git). Без dist `npm test` роняет 25 тестов в 13 файлах с «Failed to resolve entry for package node-window-manager» - это не поломка кода. Из основной копии: `cp -a ../windows11-manager/node_modules .` и `cp -a ../windows11-manager/vendor/node-window-manager/dist vendor/node-window-manager/`; оба под .gitignore.
