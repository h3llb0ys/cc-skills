import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { cycleTag } from "./contract";
import { cycleSchema, type Cycle } from "./model";

const KEY = "cycle";
const LIST_BATCH = 200;

export interface CycleMutation<T> {
  next: Cycle | null;
  write: boolean;
  result: T;
}

export interface CycleStore {
  read(threadId: string): Promise<Cycle | null>;
  readMany(threadIds: readonly string[]): Promise<Record<string, Cycle | null>>;
  write(threadId: string, cycle: Cycle): Promise<void>;
  clear(threadId: string): Promise<void>;
  update<T>(threadId: string, fn: (cycle: Cycle | null) => CycleMutation<T>): Promise<T>;
}

// Unreadable state (an older or hand-edited namespace) shows as no cycle rather than an error.
const parse = (metadata: Record<string, unknown>): Cycle | null => cycleSchema.safeParse(metadata[KEY]).data ?? null;

export function metadataStore(bb: BbPluginApi): CycleStore {
  const threads = bb.sdk.threads;
  const queues = new Map<string, Promise<unknown>>();

  function serialize<T>(threadId: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(threadId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(() => undefined, () => undefined);
    queues.set(threadId, tail);
    void tail.finally(() => {
      if (queues.get(threadId) === tail) queues.delete(threadId);
    });

    return run;
  }

  async function writeRaw(threadId: string, cycle: Cycle) {
    await threads.updatePluginMetadata({ threadId, set: { [KEY]: cycle } });
    bb.rpc.experimental_invalidate([cycleTag(threadId)]);
  }

  async function clearRaw(threadId: string) {
    await threads.updatePluginMetadata({ threadId, remove: [KEY] });
    bb.rpc.experimental_invalidate([cycleTag(threadId)]);
  }

  return {
    async read(threadId) {
      return parse(await threads.getPluginMetadata({ threadId }));
    },
    async readMany(threadIds) {
      const result: Record<string, Cycle | null> = Object.fromEntries(threadIds.map((id) => [id, null]));
      for (let start = 0; start < threadIds.length; start += LIST_BATCH) {
        const batch = threadIds.slice(start, start + LIST_BATCH);
        const { threads: rows } = await threads.experimental_listPluginMetadata({ threadIds: batch });
        rows.forEach((row) => (result[row.threadId] = parse(row.metadata)));
      }

      return result;
    },
    write(threadId, cycle) {
      return serialize(threadId, () => writeRaw(threadId, cycle));
    },
    clear(threadId) {
      return serialize(threadId, () => clearRaw(threadId));
    },
    update(threadId, fn) {
      return serialize(threadId, async () => {
        const current = parse(await threads.getPluginMetadata({ threadId }));
        const { next, write, result } = fn(current);
        if (write) {
          if (next === null) await clearRaw(threadId);
          else await writeRaw(threadId, next);
        }

        return result;
      });
    },
  };
}
