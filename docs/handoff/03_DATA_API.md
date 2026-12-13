# 03. Модель данных, контракты API и правила доступа

## Источник истины

Точные типы, constraints и функции находятся в `db/001_foundation.sql` ... `db/004_projects_tasks.sql`. Все 4 миграции включены в архив. Миграции применялись в изолированном QA PostgreSQL; полная цепочка с чистого листа требует прогона. Не редактировать ранее примененные миграции; следующие номера 005+. `db/qa/` никогда не выполнять в рабочем контуре.

## Сущности текущей схемы

| Домен | Таблицы `brief` | Примечание |
| --- | --- | --- |
| Вузы и личность | organizations, members, member_details, platform_owner | auth.users является внешней таблицей IdP. Единственный owner в отдельной таблице. Членство scoped по org_id, состояния pending/active/suspended/graduated. |
| Направления | directions, direction_members | Состав, флаг lead, уникальность действующего руководителя направления. Нужен полноценный интерфейс членства и выборов. |
| Проекты/поручения | projects, tasks, task_assignees | Составные FK org_id, created_by (auth), nullable creator_id (membership), version, due_at, индивидуальный assignment_state, declined_reason. |
| Коммуникации | channels, channel_members, messages | direct/group/direction, reply_to в том же канале, text/voice, expires_at. Полные треды и ACL еще не реализованы. |
| Объявления | announcements, announcement_reads | Требуются адресаты, транзакционное создание из консультаций и подтверждение. |
| Календарь | events | Нужны регистрация, источники, повторения и уведомления. |
| Школы | schools, visits, visit_signups | Нужны фактический реестр, геоданные, отчеты и права. |
| Документы | documents, decisions | Ссылки, согласования; версии и интеграции предстоит реализовать. |
| Рейтинг | points_ledger | Версионирование формулы, качество, срок и защита от дублей предстоят. |
| Платформа | invites, audit_events, outbox | Invites хранит хеш, TTL/отзыв/одноразовость; полный worker и аудит предстоят. |

24 таблицы с RLS не означает 24 полностью проверенных политики: 11 политик чтения на срезе. По умолчанию клиентские записи закрыты; открывать только конкретные функции/минимальные права. Часть таблиц не имеет нужных политик и бизнес API, это backlog.

```mermaid
erDiagram
 ORGANIZATIONS ||--o{ MEMBERS : contains
 MEMBERS ||--o| MEMBER_DETAILS : profile
 ORGANIZATIONS ||--o{ DIRECTIONS : contains
 DIRECTIONS ||--o{ DIRECTION_MEMBERS : has
 MEMBERS ||--o{ DIRECTION_MEMBERS : joins
 DIRECTIONS ||--o{ PROJECTS : owns
 PROJECTS ||--o{ TASKS : contains
 TASKS ||--o{ TASK_ASSIGNEES : assigned
 MEMBERS ||--o{ TASK_ASSIGNEES : performs
 ORGANIZATIONS ||--o{ CHANNELS : contains
 CHANNELS ||--o{ CHANNEL_MEMBERS : permits
 MEMBERS ||--o{ CHANNEL_MEMBERS : joins
 CHANNELS ||--o{ MESSAGES : contains
 ORGANIZATIONS ||--o{ INVITES : issues
 ORGANIZATIONS ||--o{ AUDIT_EVENTS : logs
```

## Роли и область видимости

| Действие | Владелец | Преподаватель | Руководитель | Студент | Внешний |
| --- | --- | --- | --- | --- | --- |
| Управлять ролями, выпуском | Да | Нет | Нет | Нет | Нет |
| Одобрять регистрацию | Да | В своем вузе | Нет | Нет | Нет |
| Пригласить студента | Да | В своем вузе | В своем вузе | В своем вузе | Нет |
| Пригласить внешнего | Да | В своем вузе | Нет | Нет | Нет |
| Создать проект/задачу | Да | В своем вузе | В управляемом направлении | Нет | Нет |
| Назначить активного студента другого направления | Да | В своем вузе | Из своего проекта в своем вузе | Нет | Нет |
| Принять/отказаться/сдать задачу | Если назначен | Если назначен | Если назначен | Если назначен | Только отдельное разрешение в будущем |
| Проверить результат | Да | В своем вузе | В управляемом направлении/постановщик | Только если законно является постановщиком по будущим правилам | Нет по умолчанию |
| Читать групповые чаты | В пределах модерации | В своем вузе по политике | Разрешенные каналы | Разрешенные каналы | Явно разрешенный канал |
| Читать чужие личные чаты | Нет | Нет | Нет | Нет | Нет |
| Читать приватные детали профиля | Только разрешенные цели/поля | Минимально необходимое | Минимально необходимое | Свои | Свои/разрешенные |

Таблица описывает целевой доступ и текущие согласованные правила, не все клетки уже обеспечены SQL. Pending, suspended и graduated не получают внутренние данные; допускается строго ограниченный собственный статус/выход. External по умолчанию denied; разработать отдельные scope ACL. Владелец является исключением по управлению, но не по чтению чужой личной переписки.

## Переходы поручения 004

Индивидуально: assigned -> in_progress (`accept`) -> review (`submit`) -> done (`approve` управляющим), assigned/in_progress -> declined (`decline`, непустая причина); review -> in_progress при возврате на доработку (`return`, причина). Агрегат: все assigned = assigned; все declined = declined; все review/declined и хотя бы один review = review; остальные незавершенные = in_progress. При approve остаются declined у отказавшихся и done у остальных. Проверка expected version, row lock, один increment, audit. Правило 004 не сохраняет текст причины возврата, только факт; добавить `task_reviews`/history миграцией 005+. Просрочка вычисляется по сроку и состоянию с учетом TZ. Задание результата и качество пока отсутствуют. Лимит 30 исполнителей принят как предварительный технический параметр, не бизнес-требование. Нужен тест двух конкурентных запросов, где один получает конфликт, а не дубль.

## Существующий HTTP API

`GET /api/config` возвращает QA flag; `GET /api/auth/session` проверяет сессию. POST `/api/auth/{signup,login,refresh,logout}`. POST `/api/access/{context,members,invites,revoke-invite,register,invite,approve,appoint-moderator,appoint-leader,restrict}`. Точный mapper в `server/access.mjs`, исторический документ `../API_ACCESS.md`. Supabase Auth запросы проверяют confirmed email; cookies защищены; body limit 16 KiB, timeout upstream 10 s. `/api/access/invite` возвращает `{link,qr}`; QR локальный SVG, token во fragment, hash в БД. `context`/members/invites — `{result:...}`. Неподключенный QA сервер отдает 503 для реальных операций. Не принимать orgId как доказательство доступа.

## SQL RPC v05 (реализованы; HTTP еще нет)

| RPC | Параметры | Выход |
| --- | --- | --- |
| create_project | o,d,p,n | uuid проекта |
| create_task | o,p,t,n,descr,due,assignees | uuid задачи |
| task_action | o,t,expected,a,reason | {id,state,version} |
| project_page | o,after_id,page_size | id,direction_id,title,can_manage |
| task_page | o,p,after_id,page_size,mine | id,project_id,title,description,state,due_at,version,performers,can_review |

## Контракты к реализации (предложения, не существующие маршруты)

`POST /api/work/projects/list`, `/create`, `/tasks/list`, `/create`, `/action`, `/assignees/search` (по разрешенным полям, не общий экспорт). JSON `orgId`, `projectId`, `taskId`, `expectedVersion`, `action`, `reason`, `clientMutationId`, `pageSize`, `after`. Чтение возвращает `items`, `nextCursor`, `hasMore` или единообразный `result` с адаптером. Определить единый формат ошибок, маппинг SQL 42501->403, 40001->409, validation->400/422, 429/503. Стабильные коды без раскрытия SQL. ID действия и версия в ответе; повтор того же mutation id возвращает прежний результат без повторного начисления/уведомления. Использовать zod или простые валидаторы по стеку. Существующий generic RPC allowlist не должен принимать произвольное имя функции.

## Новые сущности (проект, не применены)

scoped_access_grants, leadership_elections/ballots, task_templates, task_recurrences, task_reviews, task_results, idempotency_keys, notifications, channel_threads, message_reactions, message_receipts, events_signups, school_sources, school_visits_reports, document_versions/approvals, integration_connections, external_sync_ids, rating_rule_versions, report_jobs. Конкретные DDL проектировать после проверки существующей схемы и требований; не создавать дублирующие таблицы. Все новые данные scoped, FK, unique, RLS/grants, тесты. Файлы в закрытом object storage, не bytea в горячих таблицах. Отдельная TTL очередь для голосовых, не в обычные бэкапы.
