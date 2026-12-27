---
kind: fact
tags: [streamdock, stand]
by: a9c97c96-fed0-4356-a87a-364bd7d89fd3
date: 2026-12-27
source: windows11-manager#190
---
Доска StreamDock на стенде minipc выключена: GET /claude-wt/slots отвечает 404, /claude-wt/answers — 405; проверка требует временного streamdock.enabled в конфиге стенда. Дочерняя тестовая сессия в слоты не попадает (hideChildren), поэтому по рамке слота не узнать, что в Answer она. Первые 500 мс после открытия, закрытия или смены Answer нажатие получает 409 без причины; пауза начинается с запроса кадра, заметившего смену.
