import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { remaining, type Options, type Row } from "./model";
import { intervalFor } from "./refresh";
import type { HistorySeries } from "./history-model";
import { DAY } from "./history-model";

type Sample = {
  label: string;
  at: number;
  value: number;
  used: number | null;
  total: number | null;
  reset: number | null;
  until: number;
  source: string;
};

// Only count deltas between comparable observations within the same quota window.
function series(samples: Sample[]): HistorySeries[] {
  const groups = new Map<string, HistorySeries>();
  let prev: Sample | undefined;
  for (const point of samples) {
    let group = groups.get(point.label);
    if (!group) {
      group = { label: point.label, points: [], spent: null, tokens: point.used !== null };
      groups.set(point.label, group);
    }
    const connected =
      prev &&
      prev.label === point.label &&
      point.at <= prev.until &&
      (prev.reset == null || point.at < prev.reset) &&
      point.source === prev.source &&
      point.total === prev.total &&
      point.value <= prev.value &&
      (point.used == null || (prev.used != null && point.used >= prev.used));
    if (connected && prev) {
      group.spent =
        (group.spent ?? 0) + (point.used == null ? prev.value - point.value : point.used - prev.used!);
    }
    group.points.push({ at: point.at, value: point.value, start: !connected });
    prev = point;
  }
  return [...groups.values()];
}

export function openHistory(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE quota_history (
      provider TEXT NOT NULL, label TEXT NOT NULL, at INTEGER NOT NULL,
      value REAL NOT NULL, used INTEGER, total INTEGER, reset INTEGER,
      until INTEGER NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY(provider,label,at)
    ) WITHOUT ROWID`,
    "CREATE INDEX quota_expiry ON quota_history(at)",
  ]);
  const prune = db.prepare("DELETE FROM quota_history WHERE at < ?");
  const remove = db.prepare("DELETE FROM quota_history WHERE provider = ?");
  const insert = db.prepare("INSERT OR REPLACE INTO quota_history VALUES (?,?,?,?,?,?,?,?,?)");
  const close = db.prepare("UPDATE quota_history SET until=? WHERE provider=? AND until>?");
  const select = db.prepare<[string, number, number], Sample>(
    "SELECT * FROM quota_history WHERE provider=? AND at BETWEEN ? AND ? ORDER BY label,at",
  );
  return {
    remove: (id: string) => remove.run(id),
    clear: () => db.prepare("DELETE FROM quota_history").run(),
    read(id: string, now: number) {
      prune.run(now - DAY);
      return series(select.all(id, now - DAY, now));
    },
    record: db.transaction((rows: Row[], changed: Set<string>, config: Options, now: number) => {
      prune.run(now - DAY);
      // Each window can connect up to this poll, but not past a missing or failed reading.
      for (const id of changed) close.run(now, id, now);
      for (const row of rows) {
        if (row.status !== "ok") {
          if (!changed.has(row.id)) close.run(now, row.id, now);
          continue;
        }
        if (!changed.has(row.id)) continue;
        const seconds = intervalFor(config, row.account ? "starimg" : row.id);
        // Allow one UI polling tick plus transport jitter, never bridge a long outage.
        const until = now + seconds * 1000 + 35_000;
        for (const w of row.windows) {
          const left = remaining(w, now);
          if (left == null) continue;
          const reset = Date.parse(w.resetsAt ?? "");
          insert.run(
            row.id,
            w.label,
            now,
            left,
            w.tokens?.used ?? null,
            w.tokens?.total ?? null,
            Number.isFinite(reset) ? reset : null,
            until,
            row.source ?? "bb",
          );
        }
      }
    }),
  };
}
