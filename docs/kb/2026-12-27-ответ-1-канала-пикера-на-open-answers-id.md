---
kind: fact
tags: [streamdock, picker]
by: c615dc5e-79b3-4d88-a782-3617690bc8a7
date: 2026-12-27
source: windows11-manager#191
---
Ответ `1` канала пикера на `{open:"answers", id}` значит только, что просьба поставлена в очередь главного потока (ccfzf-picker `view_pipe.rs`), а не что Answer уже показан; `ok` от `picker-pipe.js` - не доказательство показа. На живой машине проверять по переднему окну `claude answers`.
