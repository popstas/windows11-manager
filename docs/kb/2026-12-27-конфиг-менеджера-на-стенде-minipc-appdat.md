---
kind: fact
tags: [streamdock, stand]
by: c615dc5e-79b3-4d88-a782-3617690bc8a7
date: 2026-12-27
source: windows11-manager#191
---
Конфиг менеджера на стенде minipc - `%APPDATA%\windows11-manager\config.yaml` (на nb - `%APPDATA%\windows-mqtt\windows11-manager.config.yaml`). Пикер стенда может отставать от master: перед проверкой связки менеджер-пикер выкатить его `TARGET_HOST=minipc.popstas.pro ./data/scripts/deploy-win.sh`.
