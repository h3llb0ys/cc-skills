# Плагины для BB

Нужен [BB](https://getbb.app) — минимальная версия указана в таблице ниже. Команды запускаются
в терминале с доступным `bb`.

| Плагин и настройки | Минимум BB | Каталог для `--subdirectory` | ID для обновления и перезагрузки |
| --- | --- | --- | --- |
| [Companion](companion/README.md) | `0.50.1` | `bb/companion` | `companion` |
| [Diff Preview](diff-preview/README.md) | `0.49` | `bb/diff-preview` | `diff-preview` |
| [GitLab MR](gitlab-mr/README.md) | `0.50.1` | `bb/gitlab-mr` | `gitlab-mr` |
| [Jira Thread Links](jira-thread-links/README.md) | `0.49` | `bb/jira-thread-links` | `jira-thread-links` |
| [Mattermost](mattermost/README.md) | `0.50.1` | `bb/mattermost` | `mattermost` |
| [Message Forward](message-forward/README.md) | `0.50.1` | `bb/message-forward` | `message-forward` |
| [Task Pipeline (MR Cycle)](mr-cycle/README.md) | `0.49` | `bb/mr-cycle` | `mr-cycle` |
| [Open in Workspace](open-in-workspace/README.md) | `0.50.1` | `bb/open-in-workspace` | `open-in-workspace` |
| [Provider Limits](provider-limits/README.md) | `0.49` | `bb/provider-limits` | `provider-limits` |
| [Research](research/README.md) | `0.52` | `bb/research` | `research` |
| [Section Style](section-style/README.md) | `0.49` | `bb/section-style` | `section-style` |
| [Sidebar Solo](sidebar-solo/README.md) | `0.49` | `bb/sidebar-solo` | `sidebar-solo` |
| [Subthreads](subthreads/README.md) | `0.51.0` | `bb/subthreads` | `subthreads` |
| [Workspace Tools](workspace-labels/README.md) | `0.49` | `bb/workspace-labels` | `workspace-labels` |

## Установка из GitHub (с автообновлениями в BB)

Подставьте каталог и ID нужного плагина из таблицы. Например, для Jira Thread Links:

```sh
bb plugin install 'git:https://github.com/h3llb0ys/cc-skills.git@^1.0.0' \
  --subdirectory bb/jira-thread-links \
  --tag-prefix 'jira-thread-links/'
```

BB скачает последний совместимый релизный тег (`<id>/v1.x.y`), соберёт плагин и добавит его в список автообновлений в **Settings → Plugins** (`bb plugin outdated` / `bb plugin update --all`). Для ручного обновления одного плагина используйте его ID:

```sh
bb plugin update jira-thread-links
```

Если нужен слепок напрямую с ветки `main` без отслеживания релизных тегов (в список автообновлений BB он не попадёт):

```sh
bb plugin install git:https://github.com/h3llb0ys/cc-skills.git@main --subdirectory bb/jira-thread-links
```

Правила версионирования и выпуска тегов для разработчиков и LLM описаны в [AGENTS.md](AGENTS.md).

После установки откройте README выбранного плагина. Там описаны настройки
и дополнительные требования, например настроенный `jira-boards` для Jira Thread Links
или включённый встроенный Git для Diff Preview.

## Установка из локального клона

Этот вариант удобен для разработки. Нужны Node.js и npm. Клонируйте весь
репозиторий и перейдите в каталог плагина. Например:

```sh
git clone https://github.com/h3llb0ys/cc-skills.git
cd cc-skills/bb/jira-thread-links
npm ci --include=dev
bb plugin build .
bb plugin install .
```

Если клон уже есть, перейдите в `bb/jira-thread-links` внутри него и начните с `npm ci`.

BB использует этот каталог на месте. После обновления исходников повторите
установку npm-зависимостей, сборку и выполните `bb plugin reload jira-thread-links`,
подставив ID своего плагина. Если переместили клон, повторите `bb plugin install .`
из нового каталога плагина.

Для локальных тестов и проверки типов Companion, Jira Thread Links, Mattermost, Message Forward,
MR Cycle, Section Style и Workspace Tools дополнительно выполните `npm ci --prefix ../shared-ui`
из каталога плагина. [`shared-ui`](shared-ui/README.md) содержит общие компоненты,
которые включаются в сборки плагинов. Для локального запуска тестов с `jsdom`
требуется Node.js `>=22.22.2` (или `>=24.15.0` / `>=26.0.0`).
