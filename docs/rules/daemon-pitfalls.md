# Грабли демона и службы

- **Перенос окна — три разных пути.** Прежде чем чинить, найти в логе трея, чей он: тик демона (`[claude-wt] Place … rule={…}`), восстановление (`[mqtt] [claude-wt] restoring …`) или автопостановщик (`[mqtt] Autoplacer: placing …`). Подробно — `поток.md`.
- **Второй издатель `…/claude/slot/N` чаще свой.** Сироты `node src/index.js mqtt` от трея, убитого мимо деплоя. Проверка — `Get-CimInstance Win32_Process` по `index.js (mqtt|claude-wt)`: по одному, `ppid` — текущий трей.
