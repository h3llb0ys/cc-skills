---
name: provider-limits
description: Inspect or configure the Provider Limits sidebar rings in BB.
---

Read current settings using `bb plugin rpc call provider-limits options --json` and the cached, sanitized snapshot using `bb plugin rpc call provider-limits snapshot --json`.

The optional historyEnabled setting defaults to false. Turning it off deletes recorded history. The history RPC takes a provider or Starimg row ID string and reads local samples for the last 24 hours without refreshing. Spent is measured in percentage points or Starimg tokens and excludes gaps.

Use the refresh RPC with a provider ID string only for a requested manual refresh. Starimg refreshes all enabled keys together. Snapshot nextAt maps provider IDs to estimated next refresh timestamps in milliseconds.

Drag the left handle in settings or focus it and use ArrowUp / ArrowDown. Preserve providerOrder and starimgOrder on save. They are separate arrays of stable IDs. Reordering does not require keyEdits.

Settings are under Plugins → Provider Limits. `save` RPC accepts `{refreshSeconds:30..86400, iconSize:28..44, onlyAuthenticated:boolean, providers:Record<providerId,{enabled:boolean,refreshSeconds?:30..86400,windows:string[]|null}>}`. Read before modifying. Pass the current keyRevision with save to guard the entire draft, and preserve other providers. Use `--input-file` with JSON. `null` windows means all reported periods, an empty array means none. Window names come from the snapshot, never invent them.

Select `provider-limits/rail` in `sidebar.navigationProvider` to show rings. The plugin uses server-host quota data; it cannot infer missing limits or auth from CLI installation alone. Expired reset dates await new data, and errors are not zero remaining.

For Antigravity CLI (`acp-antigravity-cli`), the plugin can read Gemini quota windows from `agy -p /usage --output-format json` on the BB server when the SDK does not report that provider. This requires `agy` and an existing CLI login.

Each provider has an interval in its row. Set providers[id].refreshSeconds in seconds and preserve other fields. All Starimg keys use providers.starimg.refreshSeconds. The top-level refreshSeconds supplies the legacy value for rows with no interval yet. Defaults: 1800 seconds (30 minutes), iconSize 36 px.

On macOS, when acp-grok is missing or not_installed and acp-cursor is absent, the enabled Grok row can show Cursor CLI quotas via Keychain and Cursor Dashboard. Cursor pooled spend is a shared budget.

Starimg appears under Другие провайдеры, independently of OpenCode. Manage individual keys in the plugin UI, never in chat. Do not read or edit files/starimg.json or the legacy starimgAccessKey directly. BB versions without plugin file storage still use the legacy secret setting. An existing single key appears as Neon. Each enabled key has its own colored star and token balance. options.starimgKeys contains public metadata only. Omit keyEdits in save to preserve all secrets.
