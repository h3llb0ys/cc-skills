---
name: section-style
description: Explain icons and heading colors supplied by the Section Style BB plugin.
---

Section Style decorates the existing standard Thread list. Open a project or
section heading menu → Оформление…; also available in the plugin's Settings page.
Choose from 80 outline icons with Russian/English search, pick a title color,
and set a heading font size from 10 to 18 px. Save, cancel or reset.
Размер по умолчанию resets only the font size.
Edit the colored section name beside its icon directly in the preview; Save applies it.
Reset clears appearance only; Cancel does not rename. Projects are not renamed.
It does not manage thread order, grouping, indentation, or directories.
It uses a content script because BB has no heading-decoration slot. For another
sidebar provider, use that provider's own appearance controls.

With Rail navigation and the standard Thread list, two buttons in the sidebar
header collapse expanded thread branches or those branches and open groups.
Both act on rows currently rendered by BB.

In compact rows, one Jira or GitLab badge stays beside the title. Two or more
go under it, grouped in the order selected under **Порядок бейджей**. The
row menu shows overflow links and Workspace Tools worktree and branch details.
