---
kind: fact
tags: [ccfzf, headId, live, codex, agy]
by: 723571a1-fce7-4940-ad4b-16080c0d04d7
date: 2026-12-22
source: windows11-manager#165
---
Дамп ccfzf: `headId` ребёнка равен `id` строки родителя у claude, codex (CODEX_THREAD_ID, id участника шины) и agy (conversation id в нижнем регистре). Живой сессии может не быть в дампе: скрытое имя (`hide`), codex вне шины и журнала, сбой разбора codex/agy целиком (`rows_safe`). Её дети тогда считаются осиротевшими и звенят в тихих режимах.
