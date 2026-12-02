# Section Style

Small appearance controls for BB's existing **Thread list**. Give a section or
project heading an outline icon, a title color and an optional font size. No replacement sidebar,
new grouping, sorting, folders, or automatic thread moves.

## Use

Open a heading's actions menu → **Оформление…**. Pick one of 80 outline icons, search by Russian or English name, and choose a preset or custom color. **Сохранить** applies it;
**Отмена** leaves it unchanged; **Сбросить** removes this heading's override.
Sections also have a **Название секции** field. Its draft appears in the preview;
**Сохранить** renames the section through BB and applies its appearance.
**Отмена** discards unsaved edits; **Сбросить** resets appearance only.
If renaming succeeds but saving appearance fails, the dialog reports the partial
result and retry keeps the saved name.
The same editor is available under Settings → Plugins → Section Style.
The editor loads saved choices before allowing changes; a failed load offers Retry.

The font-size slider sets each heading to 10–18 px with a live dialog preview.
**Размер по умолчанию** restores BB’s font size without resetting the icon or color.
Existing saved choices keep BB’s original font size until you adjust the slider.

Colors affect only the label and its icon. An icon reserves 20 px inside the label;
row heights, outer padding, vertical gaps, controls, and thread indentation stay
as supplied by BB. With no icon, the label retains its original width. The plugin
does not rename projects; section names are changed only by saving the editor. Settings follow stable IDs through renames
and sync across BB clients via plugin storage and realtime updates.

## Collapse controls

With BB’s Rail navigation and standard Thread list, the sidebar header has two
buttons. The first collapses expanded thread branches. The second also
collapses open groups in the current layout.
Both use BB's existing row controls. They act on rows currently rendered by
the Thread list, so branches inside already closed groups and rows BB has
unmounted while scrolling keep their state.

## Compact thread rows

Enable **Компактные строки** in the Section Style settings for the standard
thread list. Native chevrons move to the left. A single link stays beside the
title. Two or more links form a dense second line, next to any native metadata
such as the MR cycle status. **Порядок бейджей** chooses which group appears
first (Jira by default). The row fits as many badges as its width allows.
`+N` opens the remaining links and Workspace Tools details, while `···`
opens workspace details when all links fit. Worktree and branch retain their
configured colors.

## Installation

[Install or update from GitHub or a local checkout](../README.md).

## Development and boundaries

```sh
npm ci --prefix ../shared-ui
npm run typecheck
npm test
bb plugin build
```

Uses public SDK RPC, KV storage, realtime, settings and app overlay slots. BB has
no heading-decoration or heading-menu extension slot, so a content script enhances
only the standard Thread list's DOM. Other sidebar providers are unsupported.
A BB update that changes these DOM attributes may require adapting the selectors;
the editor remains accessible in plugin settings. All owned styles, menu entries,
listeners and observers are removed on unload. No remote services or assets.
