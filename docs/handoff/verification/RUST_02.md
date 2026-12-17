# RUST-02. Серверная авторизация, проверенный интеграционный срез

## Результат 17 декабря 2026

Проверенный код: dfd18f58c7aa2b159152e550df2b20a6cb1fe439. [Rust Auth CI](https://github.com/dimkazantsev/Brief/actions/runs/49980513386), success. 5 модульных тестов Rust. Clippy без предупреждений. 7 негативных HTTP проверок, отказ от запуска в production и Vercel integration, настоящий Supabase Auth и локальный SMTP, две независимые сессии, подтверждение почты, обновление сессии, выход, восстановление пароля, отказ повторного OTP, старого пароля и refresh. Chrome 390 и 1440 px. PostgreSQL 17 и PostgREST в одноразовом контуре, миграции 001–005. Данные синтетические. Маршруты /api/auth/* обслуживает Rust, /api/access/* пока обслуживает старый Node. Это не полная миграция авторизации доступа.

Первый CI выявил предупреждение Clippy chars-next-cmp, исправлено без ослабления линтера. Второй CI: Rust auth и WASM success, общий Check остановлен из-за инфраструктурного идентификатора в прежнем RUST_01.md. Идентификатор удален из актуального текста, исходный сканер сохранен без исключений. Идентификатор не является учетным секретом; исторический commit остается в истории Git.

В этой ревизии закреплен форматированный исходник из прошедшего CI, включена строгая проверка fmt --check. QA сборка 0.8.0 сообщает authEngine=disabled, authBackend=rust-integration-tested, не принимает учетные данные. Утвержденный дизайн и UI сохранены. Rust сервер работает только на loopback в CI и отключен на публичном QA. Полная проверка нового commit и публикация подтверждаются отдельно.

## Следующая задача
RUST-02b: перенести десять маршрутов /api/access/*, включая создание приглашения и QR, в Rust с сохранением PostgREST RLS, organization scope, проверкой идентичности, пагинацией и ответами текущего API. Затем повторить полный identity-flow без Node обработчика API. До production необходимы полноценный rate limit по учетной записи/IP, политика отзыва токенов, аудит зависимостей, согласованная инфраструктура и проверка защиты данных. Не включать production на Vercel.

RUST-03 после RUST-02b: Rust API проектов и задач, конкурентные транзакции, единый источник данных; потом остальные модули. Не повторять уже проверенные шаги кроме регрессий.

## Проверенный выпуск 0.8.0

Коммит 1337a5e194540e299c70d0fe5bdf78188432df3f. Все три workflow завершились success: [Rust Auth](https://github.com/dimkazantsev/Brief/actions/runs/49981416561), [Rust core](https://github.com/dimkazantsev/Brief/actions/runs/49981416583), [Check](https://github.com/dimkazantsev/Brief/actions/runs/49981416519). Проверены 5 тестов Rust Auth и полный синтетический identity-flow с Chrome. Прежняя проверка выпуска восстановлена без ослабления сканера. Vercel Preview: https://brief-raxkhtkmu-richard-alabama-3123.vercel.app/ READY, соответствует коммиту. HTTP 200 для /, /api/config, /brief_core.wasm (572 байта), /app.mjs, /style.css, /rust-core.mjs. /api/config сообщает release 0.8.0, environment qa, registrationEnabled false, authEngine disabled, authBackend rust-integration-tested. На Vercel размещен только QA клиент; сервер Rust проверен в CI, но не запущен на публичном хосте. Данные, стабильный алиас, main и другие проекты не менялись. Следующая точка RUST-02b.
