---
name: sidebar-solo
description: Explain and operate Solo focus mode for BB's standard Thread list supplied by the Sidebar Solo plugin.
---

Sidebar Solo adds GitKraken-style focus mode for sections/projects and individual threads in BB's standard Thread list without replacing the sidebar.

- Click `◎` in the sidebar header to enter pick mode: click a section dot to toggle all its threads (partial state shows `⊖`), or click individual thread dots, then press **Готово**.
- Or open a section or thread menu and choose **Solo** / **Убрать из Solo** / **Stop Soloing**.
- Active Solo shows a `Soloing N/M` thread counter banner above the list and `selected/total` counts on each section, with **Настроить** and **Stop Soloing**.
- Groups with zero selected threads hide via `thread-list`'s `hiddenGroups` (restored from snapshot on **Stop Soloing**); non-selected or completed rows inside visible groups hide cleanly together with unmounted windowed placeholders. `Pinned` remains visible.
- Click `⚡` in the sidebar header to dim inactive threads while keeping active (running/pending/optional unread/subthreads) threads bright and optionally colored with a single text color picked via the shared color palette in Settings. Stacks on top of Solo.
- Click the check-circle button in the sidebar header to hide threads (with subthreads) that have completed Jira tasks OR merged GitLab MRs. Stacks with Solo and Dim Inactive.
- Settings → Plugins → Sidebar Solo also lets you toggle sections/threads, stop Solo, resume the last Solo selection, toggle dim-inactive and unread handling, and pick the active thread text color.
