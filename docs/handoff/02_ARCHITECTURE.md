# 02. Архитектура и стратегические решения

## Что есть сейчас

Нативный JS без сборщика, HTML/CSS, PWA `public/sw.js`, синтетические данные localStorage. Node.js 22 API `server/http.mjs`, `runtime.mjs`, `access.mjs`, QR модуль с локальной библиотекой. PostgreSQL 17, схема `brief`, миграции 001–004. Supabase Auth/PostgREST интерфейс реализован адаптером и тестами с моками. Vercel QA размещает только безопасные статические файлы и `/api/config`. Изолированная база Neon не соединена с Vercel. Не выдавать мок за настоящую авторизацию.

## Целевая система

Предпочтительно модульный монолит Next.js/TypeScript (React, Tailwind/shadcn по необходимости) + PostgreSQL 17 и self-host Supabase Auth/Realtime/Storage на согласованной инфраструктуре в России. Это предложение исходного ТЗ, а не обязательный немедленный rewrite. Сначала довести существующие серверные контракты и тесты, принять ADR о постепенной миграции UI. Не менять стек без причины. Разделить доменную логику, сервер, транспорт и презентацию; минимизировать библиотеки. В первой версии не строить микросервисы ради архитектуры.

```mermaid
flowchart TD
  U[Участник / PWA] -->|HTTPS same origin| API[Сервер API / BFF]
  API -->|подтвержденная сессия| AUTH[Auth]
  API -->|ограниченный пользовательский контекст| DB[(PostgreSQL brief + RLS)]
  API --> FILE[Закрытое объектное хранилище]
  DB --> OUT[Транзакционный outbox]
  OUT --> W[Worker / Scheduler]
  W --> RT[Realtime / события]
  RT --> U
  W --> EXT[Google / Telegram / VK / расписание]
  W --> AI[Локальный ИИ, обезличенный ввод]
  W --> FILE
  API --> OBS[Метрики и аудит без PII]
```

Сервер единственный источник истины, UI не повышает роль. Auth отвечает за личность, БД за membership/доступ. API на одном origin, cookies HttpOnly Secure SameSite, проверка origin и CSRF. Для нескольких вузов выбирать org из проверенного membership; нынешний `BRIEF_ORG_ID` только этап одного вуза. Полномочия владельца bootstrap отдельно. Запросы к Supabase от пользовательского JWT с RLS; worker с отдельной ограниченной ролью и RPC. Ни browser, ни UI не получают DB password/service role.

## Модули

`identity` (Auth, profile, approval, invites, directions, leadership), `work` (projects, tasks, templates, recurrence, points), `chat` (channels, membership, messages, threads, moderation, TTL), `calendar` (events, consultations, import), `schools` (registry/PostGIS/visits), `documents` (external references, workflows), `announcements`, `analytics`, `integrations`, `admin`, `platform` (audit, jobs, metrics, PWA). Domain services may share PostgreSQL transactions; interface contracts independently testable.

## Производительность и надежность

* Один запрос на страницу/сводку с нужными полями; никакого N+1. Keyset pagination, предел 100, default 40; чаты page by `(created_at,id)`. Фильтрация и сортировка на БД, индексы с org_id, `EXPLAIN (ANALYZE, BUFFERS)` на репрезентативных данных. Проверить RLS планы, а не только запрос владельца. Не добавлять индексы без проверки. Не грузить тяжелые медиа в начальный экран.
* Realtime только авторизованные каналы и изменения, одна мультиплексированная сессия на вкладку/устройство по возможности. Подписки при необходимости, отключение скрытых/неиспользуемых, backoff+jitter, дедупликация по ID, курсор после reconnect. Нет частого polling. WebSocket транспорт и гарантии поставщика отдельно подтвердить.
* Worker: транзакционный outbox с event_id, org_id, kind, payload минимальный, attempt, next_attempt_at, lock/lease, dead-letter. Обработка at least once, идемпотентность, уникальный ключ получателя/события. Периодические задачи выбираются ограниченными пачками с `FOR UPDATE SKIP LOCKED`. Не запускать scheduler на каждом клиенте. Бизнес операция + outbox в одной транзакции.
* Запись с `clientMutationId`/UUID и `version`, уникальность повторов. Для конфликтов 409, возврат актуального состояния, повторное действие после проверки; не бесконечно ретраить ошибку прав. SQL 004 уже использует row lock и version, но не полноценный HTTP idempotency contract.
* Офлайн IndexedDB только разрешенный ограниченный набор, TTL и scope ключей (user, org); service worker кеширует app shell, исключает API/auth/голосовые. Обновлять кеш версией и очищать при отзыве/выходе. Не сохранять токены и приватные данные в localStorage. До получения надежной модели защищенного офлайн хранения приватный контент не кешировать.
* Разделить логи, метрики, трассировки. Без текстов личных сообщений, телефонов, email, токенов. Метрики P95 чтения/записи, error rate, RPS, активные подключения, pool saturation, DB CPU/RAM, backlog, lag, TTL deletion failures. Настройка лимитов по результатам измерений.

## Развертывание

QA Vercel Hobby только допустимая демонстрация с синтетическими данными. Не использовать как рабочий сервер персональных данных. При выборе российского сервера подтвердить ресурсы, стоимость, DPA/условия, DNS, TLS, firewall, секреты, отдельное хранилище, резервное копирование и план восстановления. PostgreSQL тестовая ветка изолирована; auth mock только для тестов. Не перенести старые QA идентификаторы владельца и тестовые строки. Не переключать сервисы других проектов. Детали конфигурации и команд в 08_TEST_RELEASE.
