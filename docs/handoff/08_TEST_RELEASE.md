# 08. Воспроизведение, QA, CI, релизы и эксплуатация

## Быстрый старт из архива

1. Распаковать ZIP, корень BRIEF_CODEX (в нем AGENTS.md и package.json). Node.js 22, Python 3, PostgreSQL 17 для локальной QA, опционально Chromium/Playwright для тестов.
2. В GitHub clone сверить `git status`, `git log -5 --oneline`, `git remote -v`. Архив не содержит .git. В отдельной ветке добавить недостающие файлы и разрешить отличия без force push. Не копировать `docs/private/`, `docs/history/` в публичный GitHub.
3. Выполнить `npm run check`, `npm test`. Node тесты не требуют внешнего API. Запуск UI: `python -m http.server 8080 --directory public`; браузер открыть localhost. Не вводить реальные данные. Для проверки API отдельно `PORT=8081 npm run start:api` (Windows PowerShell `$env:PORT='8081'; npm run start:api`). По умолчанию регистрация выключена. Static Python server не реализует serverless `/api/config`; в demo отсутствие ответа безопасно. Для полного E2E создать same-origin proxy/локальную тестовую конфигурацию.
4. Опционально `python tests/browser_task_board_check.py`, `python tests/browser_registration_check.py`, `python tests/browser_access_check.py`. Скрипты ожидают `/usr/bin/chromium` и установленный playwright; адаптировать к OS. Они используют DOM/memory storage, а не опубликованный HTTP. Не заявлять E2E до отдельного сетевого теста.

## Чистая PostgreSQL QA

Новый изолированный экземпляр/контейнер PostgreSQL 17 с пустой БД `brief_qa`, администратор локального PostgreSQL. Роль authenticated является кластерной; чистая БД в уже используемом кластере недостаточна. Убедиться в `current_database()`, отсутствии реальных таблиц и внешних связей. Только синтетика. Ниже порядок; `db/qa/000_test_auth.sql` категорически не применять к настоящему Supabase/production. `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, пароль через локальное защищенное окружение или `.pgpass`. Не печатать пароль. Проверить скрипты перед запуском. `ON_ERROR_STOP=1` обязателен.

```bash
psql -X -v ON_ERROR_STOP=1 -c 'select current_database(), current_user;'
psql -X -v ON_ERROR_STOP=1 -f db/qa/000_test_auth.sql
psql -X -v ON_ERROR_STOP=1 -f db/001_foundation.sql
psql -X -v ON_ERROR_STOP=1 -f db/qa/001_rls_test.sql
psql -X -v ON_ERROR_STOP=1 -f db/002_access_control.sql
psql -X -v ON_ERROR_STOP=1 -f db/qa/004_access_test.sql
psql -X -v ON_ERROR_STOP=1 -f db/003_registration_management.sql
psql -X -v ON_ERROR_STOP=1 -f db/qa/005_registration_test.sql
psql -X -v ON_ERROR_STOP=1 -f db/004_projects_tasks.sql
psql -X -v ON_ERROR_STOP=1 -f db/qa/007_tasks_test.sql
```

Сценарии выше должны откатывать fixtures. 002_performance_fixture.sql и 003_performance_read.sql предназначены для отдельного нагрузочного прогона и могут записать синтетический набор; не запускать на рабочей БД. 006_public_status.sql историческая служебная view для QA, не входит в обязательную цепочку; не разворачивать ее в production. 007_tasks_test.sql подготовлен для чистой QA в этом комплекте, но в текущем контейнере `psql` отсутствует; требуется фактический запуск. Миграция 004 была применена в Neon и 36 утверждений там прошли на существующих fixtures. Не считать вновь созданный fixture автоматически проверенным.

Для production вместо 000 использовать настоящий auth.users и auth.uid поставщика; отдельное согласование схемы PostgREST, grants, SMTP и bootstrap owner. Применение миграций после резервной копии и проверки staging, только согласованным администратором. Не использовать тестовые UUID, роли, логины и записи. Следующие миграции 005+; сохранять историю.

## CI

`.github/workflows/check.yml` в архиве использует Node 22, PostgreSQL 17 service container, локальные CI credentials только для disposable DB. В комплекте добавлены шаги 004 и 007, CI не запущена на GitHub. После импорта добиться зеленой CI, добавить network E2E, security checks, pin actions, проверку зависимостей/лицензий и секретов. Не выполнять произвольный PR с доступом к production secrets. Деплой только из проверенной ветки/коммита. Не считать отсутствие CI ошибкой теста: фиксировать, что именно не запущено.

## Матрица приемки

| ID | Проверка | Минимальный критерий |
| --- | --- | --- |
| T01 | JS/TS lint/syntax/unit | 100% обязательных тестов, без ошибок |
| T02 | Миграции | чистая PostgreSQL 17, upgrades, RLS/grants, backup/restore |
| T03 | Identity | реальные signup/email/reset/MFA/session/revoke, 2 независимых аккаунта |
| T04 | Authorization | роли и межвузовский deny, private chats, external scope, suspended |
| T05 | Concurrent tasks | 2 исполнителя, approve/return/decline, race и 409, повтор mutation |
| T06 | Realtime chat | send, reconnect, order, dedupe, read, private/group, TTL physical deletion |
| T07 | Calendar and announcements | TZ, consultation transaction, signup race, receipts |
| T08 | Modules and registry | пять направлений, сверка реестра, запись/отчет, права |
| T09 | Integrations | OAuth/revoke, webhook replay, source diff, no loop, no private export |
| T10 | Analytics | качество/срок/ledger, weekly monthly yearly, certificate review |
| T11 | PWA | offline/reconnect, stale/conflict, user scoped cache/cleanup |
| T12 | UX | 320,390,768,1024,1440 px, iOS/Android, keyboard, 200% zoom, accessibility |
| T13 | Security | threat model, exploit regression, dependency/license/secret scans, rate limits |
| T14 | Load | 100 concurrent active 30 min; report P50/P95/P99, error %, DB/RAM/CPU, requests |
| T15 | Recovery | restore into isolated environment, RTO/RPO documented, worker backlog/TTL |
| T16 | Release | real site HTTP, deployment ID, version, commit, smoke and rollback plan |

## Нагрузочный сценарий (предлагаемые, не измеренные пороги)

100 активных виртуальных клиентов не менее 30 минут. Распределение по ролям и сценариям фиксировать в отчете: вход, чтение сводки, списки задач, сообщения и события realtime, запись/согласование, reconnect. Не ограничиваться простым `GET /api/config`. Цель p95 API чтения <=500 мс, записи <=800 мс на согласованном сервере; <1% технических ошибок; 0 утечек/дублей; отдельные серии 200 и 500 для оценки запаса. Проверить холодный/теплый cache, burst/reconnect, частоту запросов, pool saturation, DB locks, indexes, WebSocket channels, outbox, размер JS/ресурсов, LCP/FCP/TTFB. Зафиксировать конфигурацию сервера, dataset, нагрузчик, число виртуальных клиентов и фактическую concurrency. Уменьшать нагрузку, а не ослаблять проверки доступа. Не запускать тяжелые тесты на действующей инфраструктуре без согласования лимитов/стоимости. Предыдущий одиночный SQL benchmark не является нагрузочным тестом.

## Публикация QA

На существующем Vercel проекте `brief-qa`. В 0.5 публикация сделана из 18 файлов `public/` (без `registration-live.mjs`) напрямую из GitHub commit через API. Автоматический Git link/CI deploy еще не настроен. Не создавать второй проект, не заменять production домен действующих сервисов. Предпочтительно подключить существующий проект к проверенному `main` и root `public`, если доступный Vercel инструмент поддерживает link, без изменения других настроек. Сначала проверить build/preview и scope. Если связывание недоступно, публикация проверенного набора файлов с commit provenance допустима. В QA `public/api/config.js` всегда false; не развертывать production UI или сервер с настоящими секретами на Vercel. Service worker исключает API.

После каждого блока: commit/push, READY, alias, HTTP 200 основных страниц, `/api/config` содержит правильную QA версию и false, живой smoke, сравнение исходников/commit. Сохранять предыдущий READY для rollback, не изменять alias на неподтвержденный билд. Если код не менялся, публикация документации в GitHub достаточна, не создавать пустой deployment. В итоговом отчете указать, какие проверки действительно выполнены, какие нет. Секреты не показывать.

## Production release gate

Все R01–R12, T01–T16, согласованный сервер РФ и оператор, реальные email/MFA/фото, независимый audit, тесты 100+, backup restore, monitoring, privacy/retention, политика доступа, пользовательские инструкции, rollback, согласие владельца. Реальная регистрация не включается на QA. Секреты в protected environment, TLS, firewall, отдельные БД и storage, rate limits. Для сервера `BRIEF_DEPLOYMENT=production`, `BRIEF_REGISTRATION_ENABLED=true`, `BRIEF_ORIGIN`, `BRIEF_AUTH_URL`, `BRIEF_AUTH_PUBLIC_KEY`, `BRIEF_ORG_ID`, `PORT` только после приемки; текущий runtime не является достаточным production gate сам по себе. Хостинг/платные условия проверить перед запуском. Не импортировать синтетические данные.
