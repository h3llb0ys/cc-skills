import type { Options, Row } from "./model";

export function nextRefresh(last: number, seconds: number, rows: Row[], failed = false) {
  let next = last + seconds * 1000;
  for (const row of rows) {
    if (row.status === "error") failed = true;
    for (const window of row.windows) {
      const reset = Date.parse(window.resetsAt ?? "");
      if (reset <= last) failed = true;
      if (reset > last) next = Math.min(next, reset);
    }
  }
  return failed ? Math.min(next, last + 60_000) : next;
}

export function intervalFor(options: Options, id: string) {
  return options.providers[id]?.refreshSeconds ?? options.refreshSeconds;
}
