---
kind: fact
tags: [stand, dashboard]
by: f07cbf72-250d-4385-a87b-347a317e1987
date: 2027-01-01
source: windows11-manager PR #218
---
Стенд minipc: дашборд GET /claude-wt/dashboard пуст («нет живых сессий»), пока на minipc нет окон сессий. Метки кольца без тестовой сессии проверяют рендером кода ветки на minipc: node-скрипт берёт deploy из stand.sh ccfzf --state и зовёт indexDeploys, createDock(...).frame() (кнопки доски) и dashboardHtml(roots, { now: new Date(), host }). Тестовую сессию через session spawn открывает только head.
