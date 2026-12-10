# Brenvio Web Security Qualification

## Базовая пара на 2026-12-10

| Сторона | Кандидат | Состояние |
| --- | --- | --- |
| Web | `150df9371dc2d03ddd73aa40cb6e64ee650194e3` | Draft #60, верхушка цепочки #53 → #55 → #56 → #57 → #58 → #59 → #60. 36 открытых Web PR. [PR](https://github.com/Pickle-Pee/smm_ai_helper_web/pull/60) · [CI](https://github.com/Pickle-Pee/smm_ai_helper_web/actions/runs/48421142918) |
| Backend | `b07107129c68287277b87b5e3cc42ca21c3677f1` | Draft #302 поверх #301, 89 открытых backend PR. [PR](https://github.com/Pickle-Pee/smm_ai_helper/pull/302) · [CI](https://github.com/Pickle-Pee/smm_ai_helper/actions/runs/48432090576) |

Web #60 на момент начала проверялся в CI с backend `9623f01b57a314a3b28313bf4dbef34ae207f6a5`; Backend #302 на пять коммитов новее. Точный PR-head Backend #302 имеет зелёный Python и container CI. Web #60 имеет зелёный build, contract и пять Docker smoke jobs. Описанный в Backend #302 совместный прогон работал на предыдущих backend SHA и остаётся продуктовым свидетельством. Отдельная открытая ветка Backend Security Hardening 1.0 в списке PR не обнаружена.

## Текущие результаты

- npm audit baseline: полный lockfile — 2 critical и 2 moderate в разработческих зависимостях. Runtime-only аудит — 0 на момент проверки.
- Browser end-to-end, повторение email HTTP 401 на точной паре, DAST и WSEC-15 — открыты.
- BSEC-03 / 07 / 11 / 13 / 17 — согласование и финальное доказательство открыты.
- Frontend Security **NO-GO**. Cross-Stack Security **NO-GO**. Production и публичная регистрация остаются за отдельным решением.
