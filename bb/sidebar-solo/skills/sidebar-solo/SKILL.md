---
name: sidebar-solo
description: Explain and operate Solo focus mode for BB's standard Thread list supplied by the Sidebar Solo plugin.
---

Sidebar Solo adds GitKraken-style focus mode to BB's standard Thread list without replacing the sidebar.

- Click the `◎` button in the sidebar header to toggle pick mode, select one or more sections/projects/machines with their left target dots, and press **Готово**.
- Or open a section/project heading menu and choose **Solo** (or **Убрать из Solo** / **Stop Soloing**).
- Active Solo displays a `Soloing N/M` banner above the list with **Настроить** and **Stop Soloing**.
- Under the hood it snapshots `thread-list`'s `hiddenGroups` preference before hiding unselected groups and restores that snapshot on **Stop Soloing**. `Pinned` remains visible.
- Settings → Plugins → Sidebar Solo also lets you toggle groups, stop Solo, or resume the last Solo selection.
