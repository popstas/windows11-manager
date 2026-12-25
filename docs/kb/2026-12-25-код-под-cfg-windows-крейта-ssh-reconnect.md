---
kind: fact
tags: [rust, windows, ssh-reconnect]
by: 37c13c14-4756-4af9-84de-f71592d371f1
date: 2026-12-25
source: ssh-reconnect/, .github/workflows/ci.yml
---
Код под cfg(windows) крейта ssh-reconnect/ тесты не запускают (CI на Linux, там только clippy по типам). Та же проверка типов локально: cd ssh-reconnect && cargo clippy --all-targets --target x86_64-pc-windows-msvc -- -D warnings (таргет установлен, линкер для проверки не нужен).
