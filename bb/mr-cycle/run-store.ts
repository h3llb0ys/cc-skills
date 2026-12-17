import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isActive, jsonData, runSchema, type Run } from "./pipeline";
import { boardTag, historyTag } from "./contract";

export function runStore(bb: BbPluginApi) {
  const { kv } = bb.storage;
  const runs = new Map<string, Run>();
  const pages = new Map<string, { count: number; keys: string[] }>();
  let tail = Promise.resolve();
  let initialized = false;
  const prefix = "run:";

  async function load() {
    if (initialized) return;
    for (const key of await kv.list(prefix)) {
      const stored = await kv.get<Run & { pages?: string[] }>(key);
      if (!stored) continue;
      const keys = stored.pages ?? [];
      const chunks = await Promise.all(keys.map((id) => kv.get<Run["history"]>(id)));
      const history = chunks.flat();
      const row = runSchema.parse({ ...stored, history: [...history, ...stored.history] });
      // Earlier snapshots inferred the required repeat from the last receipt.
      row.needsRepeat ??= !!row.error && !row.pending && row.history.at(-1)?.report.outcome === "stale";
      pages.set(row.id, { count: history.length, keys });
      runs.set(row.id, row);
    }
    initialized = true;
  }

  // Review claims and state changes must be serialized, including across awaits.
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = tail.then(async () => {
      await load();
      return fn();
    });
    tail = next.then(
      () => {},
      () => {
        initialized = false;
        runs.clear();
        pages.clear();
      },
    );
    return next;
  }
  async function persist(r: Run) {
    const now = Date.now();
    r.updated = Math.max(now, r.updated + 1);
    if (isActive(r)) delete r.finishedAt;
    else if (r.startedAt !== undefined) r.finishedAt ??= now;
    // Keep old receipts immutable. Only switch the manifest after the page is durable.
    const archive = pages.get(r.id) ?? { count: 0, keys: [] };
    const row = jsonData({
      ...runSchema.parse({ ...r, history: r.history.slice(archive.count) }),
      pages: archive.keys,
    });
    if (Buffer.byteLength(JSON.stringify(row)) > 180000 && row.history.length) {
      const key = "history:" + r.id + ":" + archive.count;
      await kv.set(key, row.history);
      row.pages = [...row.pages, key];
      row.history = [];
    }
    if (Buffer.byteLength(JSON.stringify(row)) > 250000)
      throw Error("Слишком большой отчёт. Сохраните подробности в Work и укажите ссылки.");
    await kv.set(prefix + r.id, row);
    pages.set(r.id, { count: r.history.length - row.history.length, keys: row.pages });
    runs.set(r.id, r);
    bb.rpc.experimental_invalidate([boardTag, historyTag(r.id)]);
  }

  return { runs, serial, persist };
}
