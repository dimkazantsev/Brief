# 08. Воспроизведение, QA, CI, релизы и эксплуатация

## Быстрый старт 0.5.1

В чистой копии ветки на Node.js 22 запустите команды из [README](../../README.md). Пакет приложения не требует внешних зависимостей. Проверка QR сравнивает содержимое каталога с сохранёнными SHA-256. Серверный адаптер по умолчанию блокирует регистрацию.

## Чистая PostgreSQL QA

`npm run test:db` использует локальные `initdb`, `pg_ctl`, `createdb` и `psql` из PATH. Требуется PostgreSQL 17 и обычная учётная запись ОС. Скрипт игнорирует унаследованные параметры PG, создаёт кластер в отдельном временном каталоге с SCRAM на loopback и динамическом порту, после остановки удаляет только этот каталог. Пароль одноразовый. При неопределённом состоянии запуска скрипт оставляет каталог для проверки. Не подключайте к нему другие сервисы.

Единый порядок задан в [check.sql](../../db/qa/check.sql). Сначала проверяются версия, имя БД, роль и чистота схем. Затем выполняются тестовый auth 000, миграция 001 и тест 001, миграция 002 и тест 004, миграция 003 и тест 005, миграция 004 и тест 007, миграция 005 и тест 008. Далее проверяются RLS, отсутствие прямой записи, настройки привилегированных функций и откат данных. Выборка 002 и планы 003 выполняются внутри откатываемой транзакции. Отдельный запуск 002 сохраняет данные. Историческая служебная view 006 не входит в поставку.

Не запускать скрипты из `db/qa` на рабочей или совместно используемой БД. Настоящие `auth.users` и `auth.uid()` предоставляет согласованный поставщик. Применённые миграции неизменяемы. Следующее изменение оформляется новой миграцией 006 с собственными тестами. Для рабочего контура нужны проверка восстановления из резервной копии, приёмка на staging, разрешение администратора и независимое управление правами.

## CI

[Check](../../.github/workflows/check.yml) запускается на push и pull request, использует Node 22 и отдельный сервис PostgreSQL 17. Роль и пароль в workflow действуют только для одноразового сервиса. В CI выполняется `psql -X -w -q -v ON_ERROR_STOP=1 -f db/qa/check.sql`. Команда `npm run check:release` сверяет версии, состав `scripts/qa-files.json`, отсутствие незаявленных npm-зависимостей, опасные пути и типовые форматы секретов в отслеживаемых файлах. Поиск по шаблонам не заменяет ручную проверку diff и аудит зависимостей. Права GitHub ограничены чтением содержимого. Браузерная приёмка выполняется отдельно.

## HTTP и браузер

В чистой виртуальной среде Python установите пакеты из `tests/requirements-browser.txt`. Укажите путь к установленному Chromium в `BRIEF_CHROMIUM` или установите его командой `python -m playwright install chromium`. Оставьте `BRIEF_QA_URL` пустым для автоматического локального запуска. Для проверки уже опубликованной версии разрешён только `https://brief-qa.vercel.app/`. Скрипты сверяют конфигурацию и CSP до работы с синтетическими данными. Запускайте Python с включёнными assertions.

```sh
python tests/browser_check.py
python tests/browser_access_check.py
python tests/browser_registration_check.py
python tests/browser_task_board_check.py
```

Эти проверки не подтверждают настоящий вход или многопользовательскую синхронизацию. Результаты снимков в `test-results/` исключены из Git.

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

На существующем Vercel проекте `brief-qa` публикуйте только 18 файлов из `scripts/qa-files.json` относительно `public/`. Рабочий модуль регистрации дополнительно исключён в `public/.vercelignore`. Сверяйте SHA, хеши файлов и предыдущий READY до изменения адреса. В 0.5 публикация сделана из 18 файлов `public/` (без `registration-live.mjs`) напрямую из GitHub commit через API. Автоматический Git link/CI deploy еще не настроен. Не создавать второй проект, не заменять production домен действующих сервисов. Предпочтительно подключить существующий проект к проверенному `main` и root `public`, если доступный Vercel инструмент поддерживает link, без изменения других настроек. Сначала проверить build/preview и scope. Если связывание недоступно, публикация проверенного набора файлов с commit provenance допустима. В QA `public/api/config.js` всегда false; не развертывать production UI или сервер с настоящими секретами на Vercel. Service worker исключает API.

После каждого блока: commit/push, READY, alias, HTTP 200 основных страниц, `/api/config` содержит правильную QA версию и false, живой smoke, сравнение исходников/commit. Сохранять предыдущий READY для rollback, не изменять alias на неподтвержденный билд. Если код не менялся, публикация документации в GitHub достаточна, не создавать пустой deployment. В итоговом отчете указать, какие проверки действительно выполнены, какие нет. Секреты не показывать.

## Rust QA preview для ветки codex/unified-rust-v07

Не использовать устаревший public/ для новой Rust версии. В существующем brief-qa создать preview из точного SHA после успешных Check/core/auth. Настройки только deployment: rootDirectory=unified, sourceFilesOutsideRootDirectory=true (тесты ../tests), Node 22, installCommand=bash scripts/setup-rust.sh, buildCommand=bash scripts/build.sh, outputDirectory=dist. Используется unified/vercel.json. Не менять production, project defaults или домены. Без rootDirectory был получен старый QA 0.6.0 и /api/config 404, такой preview не принимать. Обязательная приемка: READY, точный SHA, реальная компиляция Cargo WASM, HTTP 200 для /, /style.css, /brief_core.wasm, /api/config и трех ссылок calendar/consult/announcements, registrationEnabled=false, authEngine=disabled. Проверить совпадение исходных CSS и MJS, предыдущий проверенный preview оставить для отката. Этот режим только демонстрационный, без подключенного backend. Проверенный пример и результаты в verification/RUST_04A.md.

## Production release gate

Все R01–R12, T01–T16, согласованный сервер РФ и оператор, реальные email/MFA/фото, независимый audit, тесты 100+, backup restore, monitoring, privacy/retention, политика доступа, пользовательские инструкции, rollback, согласие владельца. Реальная регистрация не включается на QA. Секреты в protected environment, TLS, firewall, отдельные БД и storage, rate limits. Для сервера `BRIEF_DEPLOYMENT=production`, `BRIEF_REGISTRATION_ENABLED=true`, `BRIEF_ORIGIN`, `BRIEF_AUTH_URL`, `BRIEF_AUTH_PUBLIC_KEY`, `BRIEF_ORG_ID`, `PORT` только после приемки; текущий runtime не является достаточным production gate сам по себе. Хостинг/платные условия проверить перед запуском. Не импортировать синтетические данные.
