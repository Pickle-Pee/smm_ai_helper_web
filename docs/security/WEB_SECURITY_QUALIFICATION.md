# Brenvio Web Security Qualification

## Базовая пара на 2026-12-10

| Сторона | Кандидат на начало аудита | Свидетельство |
| --- | --- | --- |
| Web | `150df9371dc2d03ddd73aa40cb6e64ee650194e3` | Draft #60, верхушка цепочки #53 → #55 → #56 → #57 → #58 → #59 → #60. На начало аудита открыто 36 Web PR. [PR](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/60) · [CI](https://github.com/Pickle-Pee/smm_ai_helper_web/actions/runs/48421142918) |
| Backend | `b07107129c68287277b87b5e3cc42ca21c3677f1` | Draft #302 поверх #301. На начало аудита открыто 89 Backend PR. [PR](https://github.com/Pickle-Pee/smm_ai_helper/pull/302) · [CI](https://github.com/Pickle-Pee/smm_ai_helper/actions/runs/48432090576) |

Изначально CI Web #60 проверял DTO на backend `9623f01b57a314a3b28313bf4dbef34ae207f6a5`, на пять коммитов раньше #302. Все локальные 1 016 контрактных проверок прошли на точном SHA #302. В ходе работы появились отдельные BSEC PR. Парольная политика и управление сессиями проверены на двух отдельных backend SHA. [BSEC-00](https://github.com/Pickle-Pee/smm_ai_helper/pull/303) · [BSEC-01](https://github.com/Pickle-Pee/smm_ai_helper/pull/306) · [BSEC-03](https://github.com/Pickle-Pee/smm_ai_helper/pull/308)

## Изменения для независимого review

| Web PR | Точный head | Изменение |
| --- | --- | --- |
| [#62](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/62) | `5c84763a157d2e093a6bd11a82383c8f4bbde8e0` | Обновление зависимостей, immutable pins, полный npm audit, сканирование исходников и runtime-образа, SBOM. |
| [#63](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/63) | `b4c7a5a4057226bad66609c1c57a501353f98e19` | CSP nonce, referrer и cache policy, серверный переход на вход и блокирующая Chromium-проверка. |
| [#64](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/64) | `c8b3432adbb4eb1ed64d2dd09011e0812ff31927` | Пределы Markdown preview и текстовое отображение длинных документов и результатов. |
| [#65](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/65) | `37bdebbb80adebf98c2d4599b51601b11aba7f77` | Остановка запросов и уборка приватного состояния, общая сигнализация о logout между вкладками, очистка паролей и сообщение при завершении сессии. |
| [#66](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/66) | `2d6d1a4db7f6866f296cecacf89b6e359829b908` | Edge allowlist методов, cache и log policy, Caddy validation, запрет fixture-сборки в production deploy и точный базовый DTO SHA. |
| [#67](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/67) | `e09a8addd590b8747dfdc294cd6c648dae608b7f` | Существующий парный PR команды backend для BSEC-01, включён в сборку квалификации. |
| [#68](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/68) | `b54a726884adc31df7c71f645b97eb507f920724` | Кабинет показывает активные сессии и отзывает их через BSEC-03. Маршруты edge включаются явно. |

## Проверки и артефакты

**Объединённая квалификация Web `a2d9fed41d4cd005b5a2869b4659fb22f1619f24` / Backend BSEC-01 `656858adb1922e9597e20bb03578530971b13313`.** Прошли локальные lint/typecheck, API generation check, 404 unit tests, production build и 1 016 проверок OpenAPI/DTO с 61 fixture. Полный npm audit вернул 0. Hosted CI подтвердил Caddy, Gitleaks для tracked source и browser assets, отсутствие публичных source maps, SBOM, Trivy без High/Critical в финальном runtime-образе и пять Docker smoke-профилей. [Web CI](https://github.com/Pickle-Pee/smm_ai_helper_web/actions/runs/48531907799) · [BSEC-01 CI](https://github.com/Pickle-Pee/smm_ai_helper/actions/runs/48531016255)

**Browser evidence.** Playwright 1.65.2 / Chromium 159, standalone production build, synthetic same-origin API responses. Шесть сценариев прошли локально и в Web CI. Покрыты nonce и кэширование хэшированных ресурсов, серверный переход к входу, ожидание проверенного principal перед выводом данных, безопасное восстановление после синтетического 401, очистка пароля, отзыв сессии и logout двух вкладок. [Browser CI](https://github.com/Pickle-Pee/smm_ai_helper_web/actions/runs/48531907799/job/149101182412) · [Browser tests](https://github.com/Pickle-Pee/smm_ai_helper_web/blob/a2d9fed41d4cd005b5a2869b4659fb22f1619f24/tests/browser/security.spec.ts)

**Session management Web #68 / Backend BSEC-03 `4f72bd77a7727b3348579fbe6e91510da73a1099`.** Локально прошли 1 041 проверки контракта, Caddy validate с включённым флагом и семь браузерных сценариев. Дополнительный сценарий проверяет пагинацию, точные строковые ID сессий, подтверждение отзыва, CSRF для DELETE и выход после отзыва всех сессий. [Web #68](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/68) · [Web CI](https://github.com/Pickle-Pee/smm_ai_helper_web/actions/runs/48533131167) · [Backend BSEC-03 CI](https://github.com/Pickle-Pee/smm_ai_helper/actions/runs/48532098544)

**Edge.** Caddy 2.10.2 прошёл validate. Пять локальных HTTP assertions на отдельном loopback proxy с synthetic upstream проверили допустимые методы, принудительный no-store для приватных ответов, сохранение public cache и nosniff. Исходная проверка образа выявила 1 Critical и 34 High в зависимости npm внутри базового слоя. При отсутствии менеджеров пакетов в финальном runtime-образе повторный Trivy прошёл. Изолированная сборочная стадия всё ещё использует npm. [Первичный Trivy](https://github.com/Pickle-Pee/smm_ai_helper_web/actions/runs/48530012556/job/149095527123) · [Повторная проверка](https://github.com/Pickle-Pee/smm_ai_helper_web/actions/runs/48531907799/job/149102058198)

## Оставшиеся проверки на исходном кандидате

- **DAST и WSEC-15 открыты.** Исследованы конфигурация и локальный defensive smoke. Совместное staging-окружение с утверждённой парой артефактов и тестовыми аккаунтами для этой проверки не предоставлено.
- Backend BSEC-02 сообщает о тестах одноразового email proof и ранее наблюдаемого 401 на изолированной БД. Браузер Web проверял этот 401 с синтетическим HTTP-ответом. Реальные письмо, browser-binding cookie, Telegram, tenant isolation и полный набор email/reset/change/attach сценариев ждут cross-stack evidence. [BSEC-02](https://github.com/Pickle-Pee/smm_ai_helper/pull/307)
- Предстоит проверить единый Backend SHA, объединяющий BSEC-01, BSEC-03 и остальные необходимые защиты, и соответствующий Web SHA. На проверенных backend ветках нет интегрированного BSEC-11 контракта экспорта, удаления и retention. Утверждённая телеметрия security events и корреляция фактических логов также открыты.
- Фактические настройки TLS, CDN/shared cache, forwarded headers, cookies, staging/production isolation и маршруты на реальном edge остаются непроверенными. Срок хранения unresolved Workspace записей требует согласования с политикой безопасного восстановления по ключу.
- **Frontend Security NO-GO. Cross-Stack Security NO-GO.** Результаты CI относятся к указанным SHA. Допуск зависит от полного набора браузерных сценариев, подтверждения политики данных и совместной квалификации.

## Закрытие Web Security Qualification и release freeze

Ветка `codex/brenvio-web-security-closure` объединяет проверенный Web `a2d9fed41d4cd005b5a2869b4659fb22f1619f24`, scoped изменения #68 и обновлённый аудит #61. Сохранены восстановления email verification из #60, парольная политика из #67 и ограничения Caddy из #66. Исходная продуктовая база содержит Workspace, Documents, Unified History, AUTH/LINK и Usage.

- OpenAPI, generated types и C0 закреплены за опубликованным интеграционным Backend `4df7d32b11abb29421fb92030d366b19a5a702a9`. Эта ревизия прошла приёмку на изолированном staging в паре с Web #69. [Backend commit](https://github.com/Pickle-Pee/smm_ai_helper/commit/4df7d32b11abb29421fb92030d366b19a5a702a9)
- CI проверяет browser assets и запускает Chromium также против того же Linux-образа кабинета, который прошёл Trivy и Docker smoke. Browser regression использует синтетические HTTP-ответы. Это отдельное доказательство от LIVE на развёрнутой паре.
- При подтверждённом сервером завершении сессии проверяется очистка IndexedDB по текущему владельцу во всех организациях и сохранность записей другого владельца. Тест использует существующий контракт завершения локальной сессии. Интерфейсы экспорта и удаления используют согласованный BSEC-11 API. Проверка восстановления и приёмка интерфейсов описаны ниже.
- Совместный staging требует зафиксированных Web/Backend SHA, проверяемых метаданных deployment и согласованного окна. Сначала выполняются сценарии без обращений к провайдеру, включая AUTH/LINK, tenant scopes и чтение сохранённых результатов. Оплачиваемые шаги Web AI, Mentor, Documents AI и cross-channel выполняются по согласованному общему ledger.
- **Frontend Security NO-GO. Cross-Stack Security NO-GO.** На паре Web `3e92b2706a64732d660b30bda33e592470657dd2` / Backend `4df7d32b11abb29421fb92030d366b19a5a702a9` прошли Chromium 9/9, WSEC-15 2/2, проверка фактического edge, AUTH/LINK двух владельцев и unlink/relink. Окончательный релизный допуск зависит от LIVE-приёмки и целевой production-конфигурации. [Координация](https://github.com/Pickle-Pee/smm_ai_helper_web/issues/41#issuecomment-7591645988)

### Интерфейс BSEC-11

Экспорт в настройках скачивает одну страницу указанного раздела за запрос. Следующая часть выбирается по курсору ответа. Для устаревшей сессии интерфейс предлагает заново войти. Автоматическое удаление требует отдельного подтверждения, подтверждённый сервером 204 запускает общий выход и очистку локальных данных. При 409 кабинет сохраняет действующую сессию и предлагает отдельную проверку.

`PRIVACY_UI_ENABLED` и `WEB_PRIVACY_EDGE_ENABLED` по умолчанию выключены. Включение на staging привязывается к backend SHA с BSEC-11. Playwright проверяет экспорт, продолжение по курсору, отказ при устаревшей сессии, отсутствие локальной очистки после 409 и очистку после подтверждённого 204. C0 сверяет поля, обязательность, секции, лимит, курсор и подтверждение удаления с DTO Backend `4df7d32b11abb29421fb92030d366b19a5a702a9`. Backend подтвердил восстановление из PostgreSQL dump на синтетических данных. Удалённый аккаунт и его восстановленные файлы были очищены, второй аккаунт сохранён, повторный запуск ничего не изменил. На той же staging-паре браузер проверил экспорт, удаление, отзыв сеансов и сохранность второго аккаунта. [Контракт и проверка восстановления](https://github.com/Pickle-Pee/smm_ai_helper/blob/4df7d32b11abb29421fb92030d366b19a5a702a9/docs/operations/account-data-lifecycle.md)

### Кандидат для целевого повторного прогона

OpenAPI, generated types и C0 чернового кандидата закреплены за Backend #324 `06fd662a50560401b07b57c786cb0dafbc9aa4e8`. Сигнатуры Web API сохранены. Повторный запуск проверяет исправления редакторского запроса Documents AI, еженедельных метрик и расчёта исторической воронки. Hosted CI и совместный smoke фиксируются на новых артефактах до продвижения. [Backend #324](https://github.com/Pickle-Pee/smm_ai_helper/pull/324)

Frontend Security и Cross-Stack Security для выпуска остаются NO-GO. Открыты целевые LIVE-повторы AI Core и Documents AI, двусторонняя живая приёмка Unified History и релизные проверки production. Согласованные результаты прежней пары применимы в измеренном staging-контуре. [Журнал приёмки](https://github.com/Pickle-Pee/smm_ai_helper_web/issues/41)
