# Критерии допуска Brenvio Web

Frontend **NO-GO**. Cross-Stack **NO-GO**. Статус действует до квалификации точной пары коммитов. Индексирование, production rollout и публичная регистрация управляются отдельно.

- Web CI должен пройти lint/typecheck, тесты, проверку typed API для согласованного backend SHA, production build, browser security regressions и container smoke для профиля релиза.
- Закрыть или отложить только с утверждённым обоснованием Critical/High findings по полному npm lockfile, образу и прочим компонентам. Сохранить отчёт сканирования, SBOM и метаданные сборки.
- Подтвердить HTTPS, cookie policy и отсутствие private API/HTML/RSC в shared cache. Проверить logout, revocation, A→B, shared browser/bfcache и tenant boundaries.
- Подтвердить auth proof flow и безопасное восстановление при 401, поведение Telegram и согласий, session management и privacy controls по утверждённым backend контрактам.
- Закрыть WSEC-15 совместно с BSEC-17. Проверить результат на изолированном staging и привязать свидетельства к обоим SHAs. Подтверждение production конфигурации выполняется только отдельным согласованным read-only процессом.

До принятия этих доказательств наблюдения из unit tests, branch CI и предыдущих staging прогонов остаются ограниченными своей сборкой и областью.
