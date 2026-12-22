---
kind: fact
tags: [tests, worktree]
by: 490d1088-592c-4adb-b2bc-208570852ded
date: 2026-12-22
source: windows11-manager#157
---
В свежем worktree нет `node_modules`, поэтому `npx vitest run` и `npx eslint src/` не запускаются. На время прогона поставить ссылку на папку основной копии: `ln -s ~/projects/js/windows11-manager/node_modules node_modules`, после тестов и до `git add` убрать: `rm node_modules` (без `-r` и без слэша в конце, иначе удалится папка основной копии).
