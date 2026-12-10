# Backlog защиты Web

Связь с продуктом — [backend epic #158](https://github.com/Pickle-Pee/smm_ai_helper/issues/158) и [Web release tracking #41](https://github.com/Pickle-Pee/smm_ai_helper_web/issues/41).

| Задачи | Граница PR и выходной критерий |
| --- | --- |
| WSEC-00 | Базовая пара SHA, карта поверхностей, список наблюдений, инвентарь и release gate. |
| WSEC-12 | Supply chain отдельно от приложения. Полный npm audit, immutable Actions, SBOM, сканирование секретов и артефактов. |
| WSEC-01 / 04 / 06 / 09 | Защитные заголовки и маршрутизация вместе из-за ограничения Next.js nonce на способ HTML-рендера. Cover proof pages, no-store, hydration и публичные assets. |
| WSEC-02 / 03 / 05 | Session lifecycle, память CSRF, прекращение private requests и scoped privacy cleanup вместе из-за общего состояния сессии. Session inventory и logout-all зависят от BSEC-03. |
| WSEC-07 | Проверка Telegram flow, подтверждения/согласия и связки browser challenge + действующий principal. Серверный replay/fresh-auth — совместная проверка. |
| WSEC-08 | Рендеринг недоверенных документов и результатов AI. Предел обработки, политика ссылок, exports и plain-text fallback. |
| WSEC-10 / 13 | Политика приватности и управление данными после утверждённого BSEC-11. Состояния ошибок и закрытая схема телеметрии с request ID по согласованному контракту. |
| WSEC-11 | Edge и согласование trust boundary с BSEC-07/13. Фактическое состояние окружений подтверждается отдельно. |
| WSEC-14 | Browser CI на production build и release gate. Required-check защита на стороне GitHub и проверка точного SHA. |
| WSEC-15 | Совместная security qualification BSEC-17 на согласованной паре артефактов в staging. |

При соседних изменениях повторить квалификацию пары SHA. Условные статусы в матрице сохраняют NO-GO до появления доказательств. Тестовые и продуктовые данные не публикуются.
