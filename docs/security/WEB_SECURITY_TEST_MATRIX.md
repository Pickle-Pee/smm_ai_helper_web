# Матрица проверок безопасности

Обозначения: «код/CI» — доказательство в репозитории или hosted CI, «ожидается» — открытая проверка. Production build для браузера обязателен. На staging используются только synthetic data и тестовые учётные записи.

| Задача | Имеющееся доказательство | Блокирующая проверка |
| --- | --- | --- |
| 01 | EmailAuthPage / EmailAttachmentPage unit tests, #60 | End-to-end регистрация, отказ 401 и выдача новой ссылки, reset, change, login, multiple tabs, expired/replayed/wrong-device proof. |
| 02 / 05 | CabinetSession и IndexedDB unit tests | Backend revoke/logout-all, browser restore, logout из другой вкладки, переход A→B, закрытие private requests, tenant switching, storage failure. |
| 03 | HTTP adapter contract tests | Проверить Origin и CSRF на backend для всех mutating operations, отсутствие повторных эффектов при session rotation. |
| 04 / 06 / 09 | Docker baseline smoke | Chromium production build, CSP/hydration, direct/deep-link without cookie, no stale HTML/RSC, auth/referrer/no-store, private API cache policy, proxy/CDN. |
| 07 / 10 | Telegram и connected accounts unit tests | Реальные synthetic Telegram flow и email linking, explicit consent, export/delete, текущие session controls. |
| 08 | Markdown renderer tests | Проверить большие документы, безопасное поведение в Chromium, artifact MIME/export headers. |
| 11 | Edge config и deployment tests | Validate Caddy в целевом образе, проверка TLS/host/path/method и разрешённых маршрутов, отсутствие секретов в логах. |
| 12 / 14 | Baseline CI jobs build, contract, Docker smoke | Полный audit, secret/image scan, SBOM, UI regressions на точном CI SHA, required checks. |
| 13 | Типизированная классификация API ошибок | Проверить rate/deny/expired и enumeration neutrality с backend, схему событий и корреляцию. |
| 15 | Продуктовая проверка, отдельно от security | Совместная проверка точной пары SHA с двумя изолированными test tenants. |

Фиксировать версию браузера, SHA, профиль сборки, проверенный сценарий и результат. В evidence использовать только статус, имена тестов и обезличенные идентификаторы запуска.

## Покрытие ASVS Level 2

| Область ASVS 5.0 | Проверка и состояние |
| --- | --- |
| V1–V3. Кодирование, бизнес-логика и браузер | Markdown и CSP проверены на исходниках и production build. Повторные и конкурентные операции требуют проверки на backend кандидате. |
| V4–V5. API и файлы | Typed API, источники ссылок и ограничения браузера проверены. Изоляция tenant, MIME и выдача файлов требуют совместных сценариев. |
| V6–V8. Authentication, session, authorization | Chromium прошёл синтетические сценарии 401, logout и revoke. Обе BSEC пары проверены на контрактном уровне. Матрица backend ролей и live proof остаются открыты. |
| V9–V12. Токены, федерация, криптография и связь | Проверена браузерная обработка auth fragment. Проверки cookie/TLS и маршрута Telegram требуются на целевом окружении. |
| V13–V16. Конфигурация, приватность, архитектура и логи | Пара SHA, edge validate, npm/secret/image scans и SBOM подтверждены. Реальные логи, privacy операции и настройки окружений открыты. |

Список отражает применимость к границе Web. Полная поэлементная оценка ASVS требует объединённых доказательств клиента, API и эксплуатации. [ASVS 5.0](https://owasp.org/projects/asvs)
