# Sidebar Solo

GitKraken-style Solo mode for BB's standard **Thread list**. Focus on one or several sections, projects, or machines and restore your previous sidebar visibility in one click.

## How it works

- Click the target icon (`◎`) in the sidebar header to enter pick mode: target dots appear on every group heading and unselected groups dim. Pick the groups you want and click **Готово**.
- Or open any group heading's menu (`⋯`) and click **Solo** for instant single-group focus.
- While active, a top banner shows `Soloing N/M` with **Настроить** (opens an inline list of all groups in the current layout to adjust the selection without touching `hiddenGroups` until saved) and **Stop Soloing** (restores your exact pre-solo `hiddenGroups`).
- Also available under **Settings → Plugins → Sidebar Solo**, including one-click **Вернуть последний** to restore the previous Solo set.

## Compatibility

- Uses BB's native `thread-list` `hiddenGroups` preference via plugin RPC, so virtualized scrolling and multi-window sync stay intact.
- Coexists with **Section Style** (header button sits cleanly next to collapse controls; menu item inserts after `Оформление…`; heading classes/colors are untouched).
- `Pinned` stays visible while Solo is active (native `thread-list` behavior).

## Development

```sh
npm ci --include=dev
npm run typecheck
npm test
bb plugin build .
```
