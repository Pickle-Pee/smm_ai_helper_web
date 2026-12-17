# Brenvio web — эксплуатация

Документ описывает развёртывание, обновление, откат и мониторинг демоверсии и кабинета Brenvio. Кабинет использует действующий Web API для Telegram-сессии, организаций, проектов и брендов. AI Workspace и Документы в кабинете помечены «Скоро».

> Этот репозиторий публичный. Не добавляйте сюда адреса внутренних сервисов, токены, сведения о других проектах на сервере и ключи. Всё секретное хранится только в GitHub Secrets и в `/opt/brenvio-web/.env` на сервере.

## Архитектура

```
Интернет ──:80/:443──▶ Caddy (brenvio-edge, host network, Let's Encrypt)
                          │ reverse_proxy 127.0.0.1:${BRENVIO_PORT}
                          ▼
                     brenvio-web (Next.js standalone, uid 1001, read-only FS)
                     127.0.0.1:${BRENVIO_PORT} → :3000, своя docker-сеть
```

- Приложение и прокси — два отдельных compose-проекта: `brenvio-web` и `brenvio-edge`. Ни один из них не подключается к сетям других проектов на сервере.
- Порт приложения опубликован только на loopback. Наружу открыт только Caddy (80 — ACME и редирект на HTTPS, 443 — сайт). HTTP/3 (UDP 443) отключён.
- Admin API Caddy слушает только `localhost:2019`.
- Домен задаётся одной переменной `BRENVIO_DOMAIN` в `/opt/brenvio-web/.env`.

## Раскладка на сервере

```
/opt/brenvio-web/
├── .env                    # BRENVIO_TAG, BRENVIO_PORT, BRENVIO_DOMAIN (root, 600)
├── compose.yaml            # из deploy/compose.yaml
├── edge/compose.yaml       # из deploy/edge/compose.yaml
├── edge/Caddyfile          # из deploy/edge/Caddyfile
├── bin/remote.sh           # deploy / rollback / status (root)
├── bin/ssh-entry.sh        # forced command для CI-ключа
├── bin/healthcheck.sh      # мониторинг (systemd timer)
└── state/                  # current_tag, previous_tag, deploy.log, lock, backend-release.lock
```

Docker volumes `brenvio_caddy_data` / `brenvio_caddy_config` хранят сертификаты и ACME-аккаунт. Не удаляйте их: повторный выпуск упирается в лимиты Let's Encrypt.

## Проверка edge перед разрешённой установкой

Для linux/amd64 используются локальные OCI-архивы из артефакта `edge-<Web SHA>` успешного push в интеграционную ветку. Оба образа загружаются вместе на Docker с containerd image store. Compose запрещает загрузку из публичного реестра. До отдельного разрешения проверять только на изолированной машине. Сверить SHA запуска, digest артефакта Actions, затем после распаковки выполнить из корня соответствующего checkout в Bash, указав каталог в `EDGE_DIR`.

```bash
set -euo pipefail
for service in nginx caddy; do
  pin=$(awk -v prefix="brenvio-$service@" '$1=="image:" && index($2,prefix)==1 {print $2}' deploy/edge/compose.yaml)
  test "$(tar -xOf "$EDGE_DIR/$service.tar" index.json | jq -er 'select(.manifests|length==1) | .manifests[0].digest')" = "${pin#*@}"
  docker load -i "$EDGE_DIR/$service.tar"
  docker image inspect "$pin" >/dev/null
done
```

Повторная сборка для проверки доступна через `bash scripts/build-edge.sh "$EDGE_DIR"` с BuildKit из frontend.yml и отдельным каталогом. Сборка использует [стандартную точку входа Caddy](https://caddyserver.com/docs/build) и обновлённые зависимости. При несовпадении digest, недоступном пакете или HIGH/CRITICAL остановиться и заново квалифицировать пару. Сохранить предыдущие проверенные архивы, конфигурацию и тома. Для отката требуется отдельное решение о допустимости уязвимостей предыдущей версии.

## Первичная установка (выполняется один раз под root)

Перед первым выпуском с общей блокировкой root обновляет установленный скрипт Web и создаёт в каталоге Web `state/backend-release.lock` как принадлежащую root символьную ссылку на существующий файл блокировки релизов backend. Сверьте номер устройства и inode файла backend и ссылки Web командой `stat -Lc '%d:%i'`. Сохраняйте общий inode между релизами.

```bash
# 1. Код и файлы развёртывания
git clone --depth 1 --branch <ветка> https://github.com/Pickle-Pee/smm_ai_helper_web.git /opt/brenvio-web/src
install -d -m 755 /opt/brenvio-web/bin /opt/brenvio-web/edge
install -d -m 700 /opt/brenvio-web/state
install -m 644 /opt/brenvio-web/src/deploy/compose.yaml /opt/brenvio-web/compose.yaml
install -m 644 /opt/brenvio-web/src/deploy/edge/compose.yaml /opt/brenvio-web/edge/compose.yaml
install -m 644 /opt/brenvio-web/src/deploy/edge/login-throttle.conf /opt/brenvio-web/edge/login-throttle.conf
install -m 644 /opt/brenvio-web/src/deploy/edge/Caddyfile /opt/brenvio-web/edge/Caddyfile
install -m 755 /opt/brenvio-web/src/deploy/bin/*.sh /opt/brenvio-web/bin/
install -m 600 /opt/brenvio-web/src/deploy/env.example /opt/brenvio-web/.env   # затем отредактировать

# 2. Образ (сборка на сервере — только для первого запуска; дальше образы приходят из CI)
# До deploy должна быть установлена описанная выше ссылка state/backend-release.lock.
cd /opt/brenvio-web/src
TAG=$(git rev-parse --short=12 HEAD)
nice -n 10 docker build --build-arg SITE_URL=https://$DOMAIN --build-arg APP_VERSION=$TAG -t brenvio-web:$TAG .
/opt/brenvio-web/bin/remote.sh deploy $TAG

# 3. Прокси и HTTPS
docker compose -f /opt/brenvio-web/edge/compose.yaml up -d

# 4. Мониторинг
install -m 644 /opt/brenvio-web/src/deploy/systemd/brenvio-healthcheck.* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now brenvio-healthcheck.timer
```

## Обновление

**Через CI (основной путь).** Слияние в `main` запускает проверки. После разрешения на выпуск откройте Actions → Deploy preview → Run workflow, выберите `main` и действие `deploy`, укажите полный `release_sha` принятого коммита. Workflow требует успешный запуск Frontend checks на этом SHA в `main` и повторно сверяет вершину `main` перед передачей образа. Smoke-тесты контейнера и публичного HTTPS проверяют полный SHA в `/api/health`.

**Вручную на сервере:**

```bash
cd /opt/brenvio-web/src && git fetch origin && git checkout <commit>
TAG=$(git rev-parse --short=12 HEAD)
nice -n 10 docker build --build-arg SITE_URL=https://$(sed -n 's/^BRENVIO_DOMAIN=//p' ../.env) --build-arg APP_VERSION=$TAG -t brenvio-web:$TAG .
/opt/brenvio-web/bin/remote.sh deploy $TAG
```

`remote.sh deploy` переключает тег в `.env`, пересоздаёт контейнер `brenvio-web` и проверяет ID запущенного образа, состояние `healthy` и ответ `/api/health`. При сбое скрипт восстанавливает предыдущий образ. Если публичный smoke-тест не прошёл, CI запрашивает `rollback-current` с тегом своей выкладки. Сервер проверяет активный тег под тем же `flock`, который защищает выкладку и ручной откат. Если активный тег уже сменился, сервер пропускает откат. Очистка оставляет пять самых новых образов `brenvio-web:*` и сохраняет текущий и предыдущий образы.

`deploy`, `rollback` и `rollback-current` сначала берут общую блокировку релиза, затем локальную блокировку Web. При занятой общей блокировке операция завершается с кодом 75 до изменения состояния Web. При отсутствующей или недействительной ссылке операция завершается с кодом 78. `status` использует только локальную блокировку.

## Включение кабинета F4

1. Развернуть страницу `/auth/telegram` и подтвердить её доступность через канонический HTTPS origin. На backend должны быть `WEB_API_ENABLED=true`, `WEB_TELEGRAM_LOGIN_ENABLED=false` и корректный `WEB_APP_ORIGIN`.
2. Проверить Caddy и nginx в изолированных экземплярах на loopback. `scripts/check-f4-edge.sh HTTPS_BASE WEB_APP_ORIGIN false` проверяет непубличные маршруты, анонимные ответы, origin и удаление cookie. Для тестового CA передать `F4_CA_FILE`. Для проверки ограничения частоты на изолированном экземпляре передать `F4_CHECK_RATE=true`.
3. Установить `deploy/edge/compose.yaml` и `deploy/edge/login-throttle.conf` в каталог edge. Запустить только `login-throttle`. Caddy направляет оба этапа входа через nginx на loopback 8101 и проксирует остальные операции из [таблицы F4](api/f4-integration-audit.md) напрямую на loopback 8000. Caddy подставляет адрес TCP-клиента для rate limit. Логи доступа к Web API выключены на обоих прокси.
4. Сохранить предыдущий Caddyfile и валидировать новый конфиг перед reload. Активный Caddyfile монтируется как файл. При замене через rename контейнер продолжит видеть старый inode, поэтому выполнить reload из файла-кандидата внутри контейнера и записать подтверждённую конфигурацию в файл на хосте с сохранением inode. Повторить `check-f4-edge.sh` на публичном HTTPS. Для закрытой демоверсии с Basic auth использовать отдельный hostname, поскольку Web API отклоняет заголовок Authorization.
5. В GitHub задать переменную `CABINET_ENABLED=true` для новой сборки. Smoke-тест в режиме кабинета проверяет редирект анонимного браузера, страницу входа, статические ресурсы, HSTS и публичный ответ `/api/v2/me`. Новая сборка должна иметь новый тег для безопасного отката.
6. После проверок HTTPS и origin разрешить `WEB_TELEGRAM_LOGIN_ENABLED` для backend и Telegram bot в действующей конфигурации их релиза. Повторить `check-f4-edge.sh` с аргументом `true`. В Chrome пройти Telegram → challenge → подтверждение → exchange → кабинет → проект и бренд → обновление → выход → повторный вход.

При откате сначала выключить выдачу и подтверждение новых ссылок на backend и в боте. Публичные маршруты сессии оставить доступными для выхода и отзыва. Frontend откатывается предыдущим тегом через `remote.sh rollback`. Отключение Web API после отзыва сессий и возврат Caddyfile выполнять отдельно от отката приложения.

## Приёмка входа по email

`EMAIL_AUTH_UI_ENABLED` управляет точкой входа и формами на этапе сборки и по умолчанию выключен. `WEB_EMAIL_AUTH_ENABLED` управляет реальными email-операциями на backend. Перед включением нужны проверенный бэкап, проверка миграций на копии БД, рабочий SMTP с TLS, проверенная доставка обоих видов писем и браузерная проверка подтверждения и восстановления. SMTP-настройки и секреты задаются только в backend-окружении.

На стенде проверить редирект на `/login`, сохранение альтернативы Telegram, повторную выдачу ссылки, истечение срока, отказ в другом браузере при регистрации, отзыв сессий после восстановления и блокировку запросов с чужого Origin. Caddy передаёт email-операции по списку через локальный лимитер. При настройке backend доверять forwarded-заголовкам только от подтверждённого прокси и проверить лимиты с двух реальных адресов. При откате закрыть оба email-флага и сохранить данные миграций.

## Приёмка связи аккаунтов

Режим `connected-accounts` в CI запускает отдельный smoke для `ACCOUNT_LINK_UI_ENABLED` и `EMAIL_ATTACHMENT_UI_ENABLED`. В остальных режимах страницы приглашений и добавления email возвращают 404. Smoke также проверяет редирект из архива и закрытые заголовки страниц с одноразовыми ссылками.

На изолированном HTTPS-стенде проверить подключение нового Telegram к email-аккаунту, добавление email к действующему Telegram, а затем обратимую связь двух существующих владельцев. Для каждой связи проверить оба доказательства, предпросмотр, повторное предъявление и отзыв. Проверить, что архив повторно авторизует список, диалог, результат и бренд. В Telegram проверить выбор активного Web-бренда с готовым профилем и отказ продолжения задачи, если источник был отозван. Проверка с тестовой почтой и локальным Telegram-актором дополняет приёмку с реальной доставкой и тестовым ботом.

Перед любым применением цепочки миграций сохранить текущий digest frontend и backend, сделать проверенный backup и прогнать миграции на отдельной копии. Email включать после проверки доставки. Связь включать после обоих сценариев первого подключения. Выбор бренда и допуск задач включать после проверки отзыва доступа.

Перед откатом на backend, выпущенный до linking, отключить выдачу email- и Telegram-сессий в Web и отозвать выданные сессии затронутых аккаунтов. Если отзыв недоступен, ограничить доступ к защищённым Web-маршрутам на время возврата. Старый backend не проверяет состояние первой привязки. Сохранить схему и данные миграций при возврате образов. Миграции с активными связями и сведениями об источниках не допускают потерю этих записей при downgrade.

## Откат

```bash
/opt/brenvio-web/bin/remote.sh status            # текущий, предыдущий тег и доступные образы
/opt/brenvio-web/bin/remote.sh rollback          # на предыдущий релиз
/opt/brenvio-web/bin/remote.sh rollback <tag>    # на конкретный тег из списка
```

Из GitHub: Actions → Deploy preview → Run workflow → `rollback` (пустой тег = предыдущий релиз).

## Мониторинг

- Docker healthcheck (`/api/health` каждые 30 с) и `restart: unless-stopped`.
- `brenvio-healthcheck.timer` каждые 5 минут проверяет локальный и HTTPS-ответ, срок сертификата (< 14 дней — предупреждение) и память контейнеров. После 2 провалов подряд перезапускает контейнер приложения.
  ```bash
  journalctl -t brenvio-health --since today
  journalctl -t brenvio-deploy
  ```
- Логи контейнеров ротируются (json-file, 3 × 10 МБ):
  ```bash
  docker compose -p brenvio-web logs --tail 100 web
  docker compose -f /opt/brenvio-web/edge/compose.yaml logs --tail 100 caddy
  ```
- Лимиты: приложение 384 МБ RAM / 1 CPU, Caddy 128 МБ / 0.5 CPU.
- Внешних уведомлений пока нет. Следующий шаг — внешний uptime-монитор на `https://<домен>/api/health` (UptimeRobot / Healthchecks / Telegram-алерт).

## Сертификаты

Caddy выпускает и продлевает сертификат Let's Encrypt автоматически (примерно за 30 дней до истечения), для этого нужны входящие 80 и 443. Проверка:

```bash
echo | openssl s_client -connect 127.0.0.1:443 -servername $DOMAIN 2>/dev/null | openssl x509 -noout -dates -issuer
```

## Смена домена

1. Добавить A-запись нового домена на IP сервера. Старую не удалять до переключения.
2. В `/opt/brenvio-web/.env` изменить `BRENVIO_DOMAIN`, затем `docker compose -f /opt/brenvio-web/edge/compose.yaml up -d --force-recreate`. Сертификат выпустится автоматически.
3. В GitHub изменить переменную `SITE_URL` и пересобрать (`SITE_URL` влияет на Open Graph и canonical-ссылки).

## Закрытый доступ (basic auth)

```bash
docker compose -f /opt/brenvio-web/edge/compose.yaml exec caddy caddy hash-password
```

Добавить в `.env` `BRENVIO_BASIC_AUTH_USER=<логин>` и `BRENVIO_BASIC_AUTH_HASH=<хэш>`. Раскомментировать блок `basic_auth` в `edge/Caddyfile` и пересоздать Caddy. Пароль в открытом виде нигде не хранить.

## Активация AI Workspace

Согласуйте совместимые версии бэкенда и фронтенда. Перед публикацией сборки с `WORKSPACE_UI_ENABLED=true` включите `WEB_WORKSPACE_ENABLED` на бэкенде и `WORKSPACE_EDGE_ENABLED` в окружении Caddy. Публичный smoke проверяет, что маршруты принимают запросы только с сессией. Для изображений дополнительно проверьте `WEB_WORKSPACE_IMAGES_ENABLED` на бэкенде, доступность воркера и хранилища и только затем включите `WORKSPACE_IMAGES_UI_ENABLED`. Все флаги по умолчанию выключены.

Продолжение диалога из Telegram требует отдельного разрешения владельца поверх доступа на просмотр. На изолированном стенде с согласованным backend- и bot-кандидатом включите `WEB_SHARED_HISTORY_WRITES_ENABLED` и `WORKSPACE_TELEGRAM_CONTINUATION_EDGE_ENABLED`. Сервер сообщает доступность для проверенной email-сессии. Проверьте согласие, возврат к режиму просмотра и отзыв после отключения доступа. Оба флага по умолчанию выключены.

Подключение исходного Telegram-диалога требует дополнительно `WEB_TELEGRAM_ORIGIN_BRIDGE_ENABLED` на бэкенде и `WORKSPACE_TELEGRAM_ORIGIN_EDGE_ENABLED` на Caddy. Оба флага по умолчанию выключены. Для проверки используйте активный личный проект с заполненным описанием продукта, связанный тестовый аккаунт и исходный диалог с сохранённым ответом. Подтверждение должно создавать один канонический диалог, а повтор после отзыва не должен восстанавливать разрешения.

Для документов согласуйте версию API с миграцией таблиц документов и версий. После проверки совместимости включите серверный флаг `WEB_DOCUMENTS_ENABLED`, маршруты `DOCUMENTS_EDGE_ENABLED` в Caddy и флаг сборки `DOCUMENTS_UI_ENABLED`. Все три по умолчанию выключены. Проверьте анонимный отказ, создание и сохранение в проекте, восстановление версии и скачивание файлов всех трёх форматов.

## Порядок активации совместного релиза

Сначала проверьте резервную копию и её восстановление, подготовьте вывод воркеров из работы и подтвердите единый release lock для backend и Web. При репетиции отката оставьте аддитивную схему PostgreSQL и верните совместимые образы. Сначала выключите новые флаги, чтобы вернуть предыдущий путь доступа.

| Возможность | Флаги и зависимости | Проверка после включения |
|---|---|---|
| Email и связывание | `WEB_EMAIL_AUTH_ENABLED` и `EMAIL_AUTH_UI_ENABLED`, затем при необходимости `WEB_ACCOUNT_LINKING_ENABLED` и `ACCOUNT_LINK_UI_ENABLED`. Для публичной активации требуется рабочий внешний SMTP. | Подтверждение и сброс пароля через доставленное письмо, отзыв сессии, явное связывание и разрыв связи. |
| Workspace | `WEB_WORKSPACE_ENABLED`, `WORKSPACE_EDGE_ENABLED`, `WORKSPACE_UI_ENABLED`. Изображения включаются отдельно после проверки очереди и хранилища. | Сохранённый результат читается без нового запроса провайдеру. Чужой проект недоступен. |
| Доступ Telegram на чтение и запись | Сначала `WEB_SHARED_HISTORY_ENABLED` и проверенная связка аккаунтов, затем `WEB_SHARED_HISTORY_WRITES_ENABLED` и `WORKSPACE_TELEGRAM_CONTINUATION_EDGE_ENABLED`. | Владелец отдельно подтверждает запись. Отзыв записи сохраняет разрешённое чтение. Отзыв чтения завершает обе возможности. |
| Документы | Миграции документов, `WEB_DOCUMENTS_ENABLED`, `DOCUMENTS_EDGE_ENABLED`, `DOCUMENTS_UI_ENABLED`. | Импорт с исходным хэшем, восстановление версии, конфликт правки и скачивание Markdown, DOCX и PDF. |
| Использование и бета-доступ | Миграции учёта и подписки, затем `WEB_USAGE_ENABLED` на backend. Кабинет показывает карточку владельцу по серверной возможности `usage`. | Владелец видит фактические данные своего пространства, приостановленная подписка блокирует новый вызов, квота с известным сбросом возвращает `Retry-After`. |

После изменения backend-флага проверьте `/v2/me` действующей сессией. При изменении окружения Caddy проверьте также отсутствие новых публичных маршрутов вне разрешённого списка.

## CI/CD setup

Workflow `deploy.yml` принимает только ручной запуск из `main` при `DEPLOY_ENABLED=true`. Пока текущий `main` содержит прежний триггер на push, держите `DEPLOY_ENABLED=false` при слиянии всего стека. После появления ручного workflow в `main` владелец может отдельно разрешить включение переменной и запуск выкладки.

1. На сервере (root) — отдельный пользователь с минимальными правами:
   ```bash
   useradd --system --create-home --shell /bin/bash brenvio-deploy && passwd -l brenvio-deploy
   install -d -m 700 -o brenvio-deploy -g brenvio-deploy /home/brenvio-deploy/.ssh
   # публичный ключ CI с принудительной командой:
   echo 'command="/opt/brenvio-web/bin/ssh-entry.sh",restrict ssh-ed25519 AAAA... brenvio-ci' > /home/brenvio-deploy/.ssh/authorized_keys
   chown brenvio-deploy: /home/brenvio-deploy/.ssh/authorized_keys && chmod 600 /home/brenvio-deploy/.ssh/authorized_keys
   echo 'brenvio-deploy ALL=(root) NOPASSWD: /opt/brenvio-web/bin/remote.sh' > /etc/sudoers.d/brenvio-deploy
   chmod 440 /etc/sudoers.d/brenvio-deploy && visudo -cf /etc/sudoers.d/brenvio-deploy
   ```
   Пользователь не входит в группу `docker`, не имеет пароля и интерактивной оболочки по ключу. Ключ поддерживает `deploy <tag>`, `rollback [<tag>]`, `rollback-current <tag>` и `status`. Перед первым выпуском с проверкой SHA обновите на сервере оба скрипта, `remote.sh` и `ssh-entry.sh`, из принятого коммита. Действие `status` должно показать `rollback-current: forwarded` и `rollback-current: supported`.
2. GitHub → Settings → Secrets and variables → Actions:
   - Secrets: `DEPLOY_SSH_KEY` (приватный ключ), `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS` (`ssh-keyscan -p <port> <host>`).
   - Variables: `DEPLOY_ENABLED`, `SITE_URL=https://<домен>`, при нестандартном порте — `DEPLOY_PORT`. Для сборки после согласованной приёмки используйте `CABINET_ENABLED`, `EMAIL_AUTH_UI_ENABLED`, `ACCOUNT_LINK_UI_ENABLED` и `EMAIL_ATTACHMENT_UI_ENABLED`. Для Workspace в той же сборке задаются `WORKSPACE_UI_ENABLED` и, после отдельной приёмки изображений, `WORKSPACE_IMAGES_UI_ENABLED`. Для документов задаётся `DOCUMENTS_UI_ENABLED`. Workflow включает каждый флаг только при явном значении `true`.
3. Environment `production`: при необходимости добавить required reviewers для ручного подтверждения каждого деплоя.

## Безопасность

- Секретов во frontend нет. Переменные `NEXT_PUBLIC_*` не используются. Токены backend и заголовки идентификации Telegram во frontend запрещены (см. AGENTS.md).
- Заголовки: CSP (только `'self'`), HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-Robots-Tag: noindex`. Заголовок `X-Powered-By` отключён.
- Индексация выключена: meta robots, `robots.txt` (`Disallow: /`) и заголовок. Включается только явным `ALLOW_INDEXING=true` при сборке.
- Контейнер: non-root, read-only FS, `cap_drop: ALL`, `no-new-privileges`, лимиты памяти, CPU и PID.
- `/api/health` возвращает только `status` и версию сборки.
