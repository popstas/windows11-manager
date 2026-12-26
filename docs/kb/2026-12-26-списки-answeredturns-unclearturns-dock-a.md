---
kind: fact
tags: []
by: 3190b347-1ba0-4b61-a2a8-e7916a4fe6ff
date: 2026-12-26
source: https://github.com/popstas/windows11-manager/pull/183
---
Списки answeredTurns/unclearTurns (dock/answers.js) и strictAnsweredIds/uncertainIds (dock/session-answers.js) выглядят дублем reply-guard, но не дубль: сторож держит 100 записей на оба маршрута ответа, списки - по 100 на маршрут. Убрать их - значит изменить защиту от повторной отправки после сотни новых ответов (отклонено в /simplify 26.12).
