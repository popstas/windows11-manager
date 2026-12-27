---
kind: fact
tags: [tests, lua, bell]
by: 0ecb036f-f940-4b82-8f38-712377211e7e
date: 2026-12-27
source: windows11-manager#192
---
На pc-virt `lua` - 5.1.5, а bell-lua.test.js требует Lua 5.4 (`lua5.4` или переменная LUA): все его 28 тестов там пропускаются, это не поломка.
