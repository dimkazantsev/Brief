# БРИФ 0.5 / комплект передачи Codex

Русскоязычная университетская платформа. Текущий релиз является QA стендом с вымышленными данными, а не работающей системой для настоящих студентов. В GitHub публичен код, не данные. Реальная регистрация выключена.

- [GitHub](https://github.com/dimkazantsev/Brief)
- [QA](https://brief-qa.vercel.app/)
- [Регистрация и управление (демо)](https://brief-qa.vercel.app/registration.html)
- [Проекты и задачи (демо)](https://brief-qa.vercel.app/task-board.html)

## Начать здесь

`AGENTS.md` — обязательные правила работы агента. `CODEX_START.md` — готовое первое задание. `docs/handoff/00_STATE.md` — актуальное фактическое состояние. `docs/handoff/07_BACKLOG.md` — 25 этапов и исполнимые задачи H01–H15. Сначала H01: сверить архив с main, добавить недостающий безопасный код, проверить миграции и CI.

| Документ | Назначение |
| --- | --- |
| 00_STATE.md | Состояние, проверенные результаты, блокеры |
| 01_REQUIREMENTS.md | Полное ТЗ и уточнения интервью |
| 02_ARCHITECTURE.md | Архитектура, производительность, модульность |
| 03_DATA_API.md | БД, ERD, роли, контракты API, task workflow |
| 04_SECURITY.md | Threat model и безопасность |
| 05_UI_UX.md | Дизайн, экраны, приемка UX |
| 06_INTEGRATIONS.md | Google, Telegram/VK, АлтГУ, школы, ИИ |
| 07_BACKLOG.md | Порядок разработки и критерии готовности |
| 08_TEST_RELEASE.md | Запуск, CI, тесты, деплой, release gates |
| 09_DECISIONS.md | Решения и вопросы для согласования |

Все 10 документов в `docs/handoff/`. Исходное ТЗ `docs/TECHNICAL_SPEC.md`, исходный API документ `docs/API_ACCESS.md`, старые отчеты `docs/history/` для справки. `docs/private/INFRASTRUCTURE.md` для владельца и Codex; не публиковать private/history. В случае расхождения актуальное состояние и новые уточнения выше исторических.

## Содержимое исходников

`public/` — интерфейс 0.5, PWA, отдельные registration/task-board, production UI адаптер (не опубликован). `server/` — адаптер Supabase, runtime, QR и лицензии. `db/` — миграции 001–004, `db/qa/` — только тесты. `tests/`, `scripts/`, `.github/workflows/check.yml`. Архив содержит больше исходников, чем был опубликован в GitHub при релизе 0.5, не является клоном Git. Не перезаписывать remote history.

## Проверка и запуск

```bash
npm run check
npm test
python -m http.server 8080 --directory public
```

Node 22. Для локального API `npm run start:api` на отдельном порту, по умолчанию операции регистрации заблокированы. Для чистой PostgreSQL 17 см. `08_TEST_RELEASE.md`. Не использовать `db/qa/000_test_auth.sql` в рабочем контуре. На 0.5 подтверждены 45 JS тестов, 36 SQL утверждений на существующей QA ветке и 2 DOM сценария 390/1440. Полная чистая миграционная цепочка, CI, реальный IdP, HTTP E2E и нагрузка еще требуют проверки. Не вводить настоящие персональные данные на QA.
