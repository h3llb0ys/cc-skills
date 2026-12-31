import type { Options, Row } from "./model";

export function refreshDue(
  last: number | undefined,
  now: number,
  seconds: number,
  rows: Row[],
  failed = false,
) {
  if (last == null || now - last >= seconds * 1000) return true;
  for (const row of rows) {
    if (row.status === "error") failed = true;
    for (const window of row.windows) {
      if (!window.resetsAt) continue;
      const reset = Date.parse(window.resetsAt);
      if (reset <= now) {
        if (reset > last) return true;
        failed = true;
      }
    }
  }
  return failed && now - last >= 60_000;
}

export function intervalFor(options: Options, id: string) {
  return options.providers[id]?.refreshSeconds ?? options.refreshSeconds;
}
