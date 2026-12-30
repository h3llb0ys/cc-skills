# Правила версионирования BB-плагинов (`bb/`)

Плагины в этом репозитории устанавливаются в BB через Git с semver-диапазоном и monorepo-тегами (`--tag-prefix "<id>/"`), чтобы они попадали в список автообновлений BB. Любая LLM и разработчик обязаны соблюдать правила ниже при каждом изменении плагинов.

## 1. Обязательный бамп версии

При любом изменении, которое влияет на собранный бандл или поведение плагина в рантайме, **обязательно** подними `"version"` в `bb/<dir>/package.json` и синхронно обнови корневые `"version"` (на верхнем уровне и в `packages[""]`) в `bb/<dir>/package-lock.json`.

Что **требует** бампа:
- любой код в `*.ts`, `*.tsx`, `*.js`, `*.mjs`, `*.py`, `*.css`;
- `package.json` (зависимости, `bb.*` entrypoints, `engines.*`);
- встроенные `skills/` плагина.

Что **не требует** бампа:
- правки только в `README.md`, `AGENTS.md`, комментариях;
- правки только в тестах (`tests/`, `*.test.*`), если продакшен-код и манифест не менялись.

## 2. Выбор типа изменения (SemVer)

Используется схема `MAJOR.MINOR.PATCH` (базовая стартовая версия — `1.0.0`, чтобы `^1.0.0` в BB автоматически подтягивал и `PATCH`, и `MINOR`).

- **`PATCH` (`X.Y.Z -> X.Y.(Z+1)`)** — багфиксы и безопасные внутренние правки без новых фич:
  - исправление багов, гонок (race conditions), утечек памяти/ресурсов, валидации, безопасности;
  - внутренний рефакторинг и оптимизации без изменения пользовательского интерфейса и контрактов;
  - правки текстов/подсказок/стилей CSS, фиксы совместимости с новыми версиями BB;
  - обратно-совместимые миграции локальной БД/KV.
- **`MINOR` (`X.Y.Z -> X.(Y+1).0`)** — новая обратно-совместимая функциональность:
  - новая настройка плагина, новый UI-виджет/слот/действие/кнопка, новый режим отображения;
  - новый RPC-метод, хост-воркер (`host.ts`), CLI-подкоманда или агентский инструмент;
  - расширение существующих схем новыми опциональными полями.
- **`MAJOR` (`X.Y.Z -> (X+1).0.0`)** — ломающие изменения (автообновление `^1.0.0` на них не перепрыгнет):
  - несовместимое изменение формата данных в SQLite/KV без автоматической миграции;
  - удаление или переименование настроек, публичных RPC/CLI контрактов или инструментов агента;
  - обязательное повышение `engines.bb` или несовместимые требования к окружению/внешним плагинам.

Если в одном изменении есть и фикс, и новая фича — бери старший уровень (`MINOR`). Если меняешь `MINOR` — сбрасывай `PATCH` в `0`; если `MAJOR` — сбрасывай `MINOR` и `PATCH` в `0`.

## 3. Общие модули (бамп зависимых плагинов)

Если изменения затрагивают общий код за пределами каталога конкретного плагина, **обязательно** подними версии всех зависимых плагинов:

| Изменённый путь | Какие плагины бампать |
| --- | --- |
| `bb/shared-ui/color-palette.*` | `jira-thread-links`, `mattermost`, `message-forward`, `section-style`, `sidebar-solo`, `workspace-labels` |
| `bb/shared-ui/thread-row.ts` | `gitlab-mr`, `jira-thread-links`, `section-style`, `workspace-labels` |
| `bb/shared-ui/thread-picker.*`, `bb/shared-ui/thread-tree.ts` | `companion`, `mattermost`, `message-forward`, `mr-cycle` |
| `bb/shared-ui/tasks/**`, `bb/companion/board/**` | `companion`, `mr-cycle` |
| `skills/mattermost/**` | `mattermost` |

## 4. Таблица плагинов и формат Git-тегов

Каждый плагин тегируется отдельно по своему ID (`<id>/v<version>`):

| Каталог | ID плагина | `--tag-prefix` | Пример тега |
| --- | --- | --- | --- |
| `bb/companion` | `companion` | `companion/` | `companion/v1.0.0` |
| `bb/diff-preview` | `diff-preview` | `diff-preview/` | `diff-preview/v1.0.0` |
| `bb/gitlab-mr` | `gitlab-mr` | `gitlab-mr/` | `gitlab-mr/v1.0.0` |
| `bb/jira-thread-links` | `jira-thread-links` | `jira-thread-links/` | `jira-thread-links/v1.0.0` |
| `bb/mattermost` | `mattermost` | `mattermost/` | `mattermost/v1.0.0` |
| `bb/message-forward` | `message-forward` | `message-forward/` | `message-forward/v1.0.0` |
| `bb/mr-cycle` | `mr-cycle` | `mr-cycle/` | `mr-cycle/v1.0.0` |
| `bb/open-in-workspace` | `open-in-workspace` | `open-in-workspace/` | `open-in-workspace/v1.0.0` |
| `bb/provider-limits` | `provider-limits` | `provider-limits/` | `provider-limits/v1.0.0` |
| `bb/research` | `research` | `research/` | `research/v1.0.0` |
| `bb/section-style` | `section-style` | `section-style/` | `section-style/v1.0.0` |
| `bb/sidebar-solo` | `sidebar-solo` | `sidebar-solo/` | `sidebar-solo/v1.0.0` |
| `bb/subthreads` | `subthreads` | `subthreads/` | `subthreads/v1.0.0` |
| `bb/workspace-labels` | `workspace-labels` | `workspace-labels/` | `workspace-labels/v1.0.0` |

## 5. Порядок релиза обновления

1. Внеси изменения и подними `"version"` в `bb/<dir>/package.json` и `bb/<dir>/package-lock.json` для каждого затронутого плагина.
2. Прогони `npm run typecheck && npm test` во всех затронутых плагинах (для `mattermost` также `python3 -m unittest discover -s skills/mattermost/tests`).
3. После коммита и пуша в `main` создай и запушь git-тег `<id>/v<version>` для каждого плагина, у которого изменилась версия:
   ```sh
   git tag <id>/v<version>
   git push origin <id>/v<version>
   ```
4. **Инварианты:**
   - Версия в теге `<id>/vX.Y.Z` должна точно совпадать с `"version"` в `bb/<dir>/package.json` на этом коммите.
   - Уже запушенные теги не перезаписывай и не удаляй — при ошибке выпускай следующий `PATCH`.
   - Не создавай коммит, теги и не пушь без явного запроса пользователя.
