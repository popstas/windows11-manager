---
kind: fact
tags: [claude-wt, dock, choices]
by: 95da1abf-5e1b-4091-9405-487364c880c7
date: 2026-12-22
source: windows11-manager#166
---
Номер вопроса больше MAX_QUESTION (999, src/claude-wt/progress-helpers.js) обнуляет все choices ответа, а не один вопрос: у сессии пропадают все кнопки ответов. Разбор **N.** из ответа агента - не здесь, а в хуке ccfzf (choices.py): предел менять в обоих репо.
