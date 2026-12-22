---
kind: fact
tags: [placement, claude-wt]
by: 7be4af7b-861b-4bc9-bcfe-a4f93185e383
date: 2026-12-22
source: windows11-manager#161
---
`placeWindowByConfig()` (src/placement.js) всегда отвечает объектом: `false` от `placeWindow()` (окна нет или уже 250 px) она прячет в пустые `changes`/`skipped`. Нужно знать, встало ли окно в зону, - зови `placeWindow({ w, rule: { pos: rect }, isBulk })`, как zone-place.js и default-zone.js.
