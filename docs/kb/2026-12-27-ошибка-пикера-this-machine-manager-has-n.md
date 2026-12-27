---
kind: fact
tags: [picker, answers]
by: 1acced3e-a083-4b8e-9df5-e8c23d2d93a1
date: 2026-12-27
source: windows11-manager#189
---
Ошибка пикера «this machine manager has no http address»: в дампе ccfzf нет записи своей машины - файл трекера старше 120 с (WINDOWS_TTL), то есть менеджер долго лежал (например stand-stop на время сборки). Пикер берёт адрес из кэша дампа и при ошибке не повторяет. На коротком перезапуске не воспроизводится (minipc 27.12, 7 перезапусков).
