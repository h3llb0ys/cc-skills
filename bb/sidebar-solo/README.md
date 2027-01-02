# Sidebar Solo

GitKraken-style Solo mode for BB's standard **Thread list**. Focus on any combination of sections/projects and individual threads, then restore your previous sidebar visibility in one click.

## How it works

- Click the target icon (`◎`) in the sidebar header to enter pick mode: target dots appear on every group heading and thread row. Clicking a section toggles all its threads; partial selection shows `⊖` and a `selected/total` count on each section.
- Or open any section or thread menu (`⋯`) and click **Solo** for instant focus.
- While active, a top banner shows `Soloing N/M` (selected/total threads) with **Настроить** (inline tree picker without mutating `hiddenGroups` until saved) and **Stop Soloing** (restores your exact pre-solo `hiddenGroups`).
- Sections with 0 selected threads hide via BB's native `hiddenGroups`; non-selected or completed rows inside visible sections hide cleanly (including unmounted windowed placeholders, leaving no empty gaps).
- Click the lightning icon (`⚡`) in the sidebar header to dim inactive threads while keeping running/waiting (and optionally unread/subthreads) bright, with an optional shared active text color configured in **Settings → Plugins → Sidebar Solo**. Stacks cleanly on top of active Solo.
- Click the check-circle icon (`✓`) in the sidebar header to hide threads (with their subthreads) whose Jira tasks are completed (`done` / `completed`) OR whose GitLab MRs are `merged`. Stacks with Solo and Dim Inactive.
- Also available under **Settings → Plugins → Sidebar Solo**, including **Вернуть последний** and active thread color palette.

## Compatibility

- Uses BB's native `thread-list` `hiddenGroups` preference via plugin RPC and live sidebar thread data.
- Coexists with **Section Style** (header button sits cleanly next to collapse controls; menu item inserts after `Оформление…`; heading classes/colors are untouched).
- `Pinned` stays visible while Solo is active.

## Development

```sh
npm ci --include=dev
npm run typecheck
npm test
bb plugin build .
```

### Фокус задачи Companion

Необязательный `treeOwner` в `setSolo` включает все уровни потомков выбранных тредов. Новые потомки видны сразу по обновлению дерева BB. Сохраняются только корни, предыдущий ручной выбор и исходное состояние групп. Переключение между задачами одной доски требует совпадения `previousTreeOwner` с текущим владельцем. Для ручного выбора сначала выйди из фокуса задачи. Закреплённые деревья всегда видны и не входят в счётчик. Для условного выхода передай тот же `treeOwner` в `stopSolo`. Ручной выход через `null` работает как раньше.
