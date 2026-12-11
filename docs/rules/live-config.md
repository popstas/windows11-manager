# Живой конфиг на nb

- **Живой конфиг windows11-manager на nb** — `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`, не `~/.config/`. Ключи `placeWindowOnOpen`, `notifyPlaced`, `publishStats`, `publishStatsTopic`, `homeassistant`, `httpPort` — верхнего уровня; внутри `claudeWt` молча не работают. Править так: `scp` к себе, бэкап `.bak-<дата>-<суть>`, разбор YAML, `scp` обратно, `cmp`. PowerShell `Set-Content` / `>` ломает кодировку. Менеджер перечитывает конфиг по mtime.

## Живой конфиг node-части лежит не там, где кажется

`C:\Users\popstas\AppData\Roaming\windows-mqtt\windows11-manager.config.yaml` — вот этот файл читается на самом деле. Каталог называется по windows-mqtt по историческим причинам, к его выключению отношения не имеет: `resolveConfigPath()` в `src/config.js` перебирает четыре пути, и `%APPDATA%\windows-mqtt\...` стоит **первым**, а `~/.config/windows11-manager.config.*` — третьим и на этой машине не существует вовсе (лежит только пустой `windows11-manager.config_.js`, подчёркивание — метка «выключено»). Правка по третьему пути не даст ни эффекта, ни ошибки.

**Ключи `placeWindowOnOpen`, `notifyPlaced`, `publishStats`, `publishStatsTopic`, `homeassistant` — верхнего уровня, не внутри `claudeWt`.** Читают их `src/mqtt/autoplacer.js:25`, `src/mqtt/stats.js:65,87`, `src/commands/window-commands.js:65`, `src/commands/build.js:77`, `src/claude-wt/ha/export.js:25` — все через `config.<ключ>`. Вложенные в `claudeWt` они молча ничего не делают: расстановка новых окон не включится, статистика не поедет, а `homeassistant.slots` возьмёт умолчание 10 и заведёт лишнюю сущность `claude_session_10` при девяти строках на панели.

Кодировка: файл на Windows и содержит русский текст, а PowerShell `Set-Content` / `>` по умолчанию пишут UTF-16 или добавляют BOM — и то и другое его ломает. Надёжный способ — забрать файл целиком (`scp nb.popstas.pro:C:/Users/popstas/AppData/Roaming/windows-mqtt/windows11-manager.config.yaml .`), править локально и положить обратно тем же `scp`, сверив `cmp` после заливки. `scp` поверх живого файла иногда падает «dest open: Failure» (07.12 трижды подряд, причина не выяснена): тогда залить под временным именем рядом и заменить на nb через `Copy-Item <временный> <живой> -Force` (PowerShell по ssh), потом тот же `cmp`. Разбор YAML (`node -e` с пакетом `yaml` из репо) перед заливкой ловит опечатку до того, как её увидит трей.

