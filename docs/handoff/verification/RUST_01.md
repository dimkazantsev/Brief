# RUST-01. Проверенный выпуск 0.7.0

Исходный релиз: 512837e51dacecf68a16a237d5e1c19fe5f5c523. Ветка codex/unified-rust-v07.

Preview: https://brief-4hih449dg-richard-alabama-3123.vercel.app/ (READY, Vercel dpl_A8bcrQ6C9TkmaGh3NjxNvr1wdhsN, не production).

- [BRIEF Rust core](https://github.com/dimkazantsev/Brief/actions/runs/49925358303): success. Rust 1.85.1, fmt/clippy, 6 нативных тестов, 4 WASM теста. WASM 572 байта. Сравнение геометрии четырех областей главной с исходным утвержденным HTML, реальный HTTP, изменение статуса одного исполнителя, навигация и отсутствие горизонтального переполнения: 320, 393, 768, 1024, 1440 px, 5/5.
- [Регрессии существующего проекта](https://github.com/dimkazantsev/Brief/actions/runs/49925358225): success.
- Первый прогон 49924980334: 6 Rust тестов прошли, один WASM тест упал из-за ошибки эталонного вычисления 23/40*100 в JS (57 вместо 58). Исправлен oracle на Math.round(done*100/total), добавлен отдельный тест. Rust точное округление сохранено.
- Vercel самостоятельно повторил сборку и тесты, 6/6 и 4/4. HTTP 200 для /, /api/config, /brief_core.wasm (application/wasm, Content-Length 572), /app.mjs, /style.css, /rust-core.mjs. Config: registrationEnabled=false, environment=qa, release=0.7.0, engine=rust-wasm-v1.
- Эталон docs/design/BRIEF_final.html совпадает с утвержденным файлом по Git blob SHA 8d770d8fc2802c5f1b3a47731efb882ad379ad00. CSS сохранен. Нет тихого JS fallback для перенесенной логики.

Границы: проверка браузера на HTTP loopback в CI, не на реальном устройстве и не визуальная пиксельная приемка всех экранов. Размер 572 байта относится только к ядру правил, не всему сайту. Остальная логика клиента JS, сервер Node, демоданные локальные. Реальной авторизации и подключенной БД в новом preview нет. Старый стабильный стенд, main и облачные БД не менялись. Платные ресурсы не подключались.

Следующий блок RUST-02: Rust HTTP слой авторизации с сохранением контрактов server/ и миграций, синтетический интеграционный контур. Затем реальный API проектов и задач RUST-03. Не повторять RUST-01, кроме регрессий. Не считать QA полноценным релизом.
