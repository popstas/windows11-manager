## Вход на сайт: `/claude-wt/login`

Агент просит вход командой `claude-wt login <сервис>` (ccfzf), человек
подтверждает в окне ccfzf-picker, пикер сам вводит логин и пароль в Chrome
(ADR 0008). Менеджер держит только очередь: кто просит, какой сервис, зачем и чем
кончилось. Паролей и кодов здесь нет. Код — `src/claude-wt/login-requests.js`,
маршруты — `handleLogin` в `src/http-server.js`, просьба к пикеру —
`dock/picker-pipe.js`.

| Маршрут | Кто | Что делает |
|---|---|---|
| `POST /claude-wt/login` | CLI, по сети | `{id, who, service, reason}` → `{ok:true, request}`; `{id, cancel: request}` → `{ok:true}` |
| `GET /claude-wt/login?request=<uuid>` | CLI, по сети | `{ok:true, state:"pending"}` или `{ok:true, state:"done", result}` |
| `GET /claude-wt/login/services` | CLI, по сети | `{ok:true, services:[{name, title}]}` |
| `POST /claude-wt/login/result` | пикер этой машины | `{request, result}` → `{ok:true}`; неизвестный `result` — `400` |
| `POST /claude-wt/login/services` | пикер этой машины | массив `[{name, title}]` |

Пикеру по его каналу уходит `{"login": {request, who, service, reason}}` и
`{"loginCancel": request}`; ответ `1`/`0` — взял или нет.

`result`: `signed_in`, `denied`, `timeout`, `unknown_service`, `no_tab`,
`several_tabs`, `wrong_origin`, `form_not_found`, `rejected`, `phone_pending`,
`vault_locked`, `busy`, `error`. Другое в память не попадает.

- **Только этой машине** (`isLocalRequest`): итог и список сервисов. Чужой
  адрес или `Host` — `403`.
- **Мимо роутера команд и MQTT**, тело до 4 КиБ. Тела этих маршрутов в журнал не
  пишутся: в них причина, а текст ошибки `JSON.parse` цитирует тело, поэтому и
  его здесь нет ни в журнале, ни в ответе. Переносить маршруты в `ROUTES`
  нельзя.
- **Очередь.** Пикеру показана одна просьба, вместе с ждущими их не больше пяти,
  шестая получает `busy`. Тот же сервис от той же сессии заменяет прежнюю (ей
  `error`) и занимает её место.
- **Отказ.** Пикер не взял (не запущен, старый, молчит) — `error` и вдогонку
  `loginCancel`. Через 30 минут — `timeout`. Незнакомый `request` (служба
  перезапущена) — `timeout`.
- **Порядок в канале.** Сообщения уходят по одному: отмена не обгоняет просьбу.
- **Таймеров нет.** Сроки проверяются на каждом обращении: CLI спрашивает раз в
  2 с, пикер шлёт список сервисов раз в минуту.
- **Список сервисов** живёт в памяти и теряется при перезапуске службы, пикер
  присылает его заново.
- Агент любой (Claude, Codex, `agy`): менеджеру нужны только id и имя сессии.
