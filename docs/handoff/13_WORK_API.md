# RUST-03a: API проектов и поручений

Все операции POST /api/work/*, JSON, проверенная сессия HttpOnly и точный Origin. orgId обязателен, сервер ограничивает configured organization. Ответ {result: ...}. 401 нет сессии, 403 нет прав, 400 некорректные данные или недопустимый переход, 409 stale_version (перечитать, не повторять автоматически), 429 перегрузка, 503 недоступен провайдер. Нет произвольного RPC или service role.

| Маршрут | JSON поля кроме orgId |
| --- | --- |
| projects | after (uuid/null), pageSize 1..100 (40) |
| tasks | projectId (uuid/null), after (uuid/null), pageSize 1..20 (10), mine bool |
| create-project | projectId, directionId, title 2..150 |
| create-task | projectId, taskId, title, description <=8000, due UTC YYYY-MM-DDTHH:MM:SSZ или null, assignees 1..30 уникальных uuid |
| task-action | taskId, version 1..2^53-1, action accept/submit/decline/approve/return, reason <=1000 (обязательна для decline/return) |

Размер страницы задач ограничен 20, так как содержит длинные описания и исполнителей. Размер upstream ответа задачи ограничен 2 MiB, остальных 128 KiB. Повтор запроса мутации не автоматизируется. UUID создания генерирует клиент, PostgreSQL не допускает дубликата. Состояния, права и конкурентные версии определяются только текущими SQL RPC 004/005; миграции не изменены. Для закрытия RUST-03 остаются клиент с реальным сервером, сохранение причины возврата, решение политики самосогласования, тесты независимых ролей и интерфейса. Текущий preview остается локальной демонстрацией. 
