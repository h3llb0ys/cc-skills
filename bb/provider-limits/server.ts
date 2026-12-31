import { openHistory } from "./history";
import { historySeries } from "./history-model";
import { intervalFor, nextRefresh } from "./refresh";
import { starimgStore } from "./starimg-store";
import { randomUUID } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { readKeys, updateKeys, starimgAccounts } from "./starimg-keys";
import { readCursorUsage } from "./cursor";
import { antigravityProviderId, readAntigravityUsage } from "./antigravity";
import {
  keySchema,
  publicOptions,
  saveSchema,
  optionsSchema,
  rowSchema,
  snapshotSchema,
  type Row,
  type Snapshot,
} from "./model";
export const rpcContract = defineRpcContract({
  options: { input: z.null(), output: publicOptions },
  save: { input: saveSchema, output: z.null() },
  refresh: { input: z.string().min(1).max(200), output: snapshotSchema },
  history: { input: z.string().min(1).max(200), output: z.array(historySeries) },
  snapshot: { input: z.null(), output: snapshotSchema },
});
export default function plugin(bb: BbPluginApi) {
  registerLimits(bb, readCursorUsage);
}

export function registerLimits(bb: BbPluginApi, readCursor: typeof readCursorUsage) {
  let storage: ReturnType<typeof openHistory> | undefined;
  const history = () => (storage ??= openHistory(bb));
  let historyEpoch = 0;
  let cache: Snapshot = { rows: [], updatedAt: null, error: null };
  const attempts = new Map<string, number>();
  const failures = new Set<string>();
  const lifecycle = new AbortController();
  bb.onDispose(() => lifecycle.abort());
  let flight: Promise<Snapshot> | undefined;
  // Keep the existing RPC token, but guard the entire settings draft.
  let revision = randomUUID();
  let saving = false;
  const store = starimgStore(bb, () => {
    revision = randomUUID();
    resetStarimg();
    if (!saving) bb.realtime.publish("options-changed", {});
  });
  let readStarimg = starimgAccounts(store.get);
  function resetStarimg() {
    readStarimg = starimgAccounts(store.get);
    cache.rows = cache.rows.filter((row) => !row.account);
    attempts.delete("starimg");
  }
  const options = async () => {
    const raw = await bb.storage.kv.get("options");
    const parsed = optionsSchema.safeParse(raw ?? {});
    if (parsed.success) return parsed.data;
    bb.log.warn("Invalid stored provider-limits options; falling back to defaults.");
    return optionsSchema.parse({});
  };
  async function refresh(only?: string): Promise<Snapshot> {
    const epoch = historyEpoch;
    const session = readStarimg;
    const config = await options();
    const now = Date.now();
    const dueAt = (id: string, rows: Row[]) => {
      const last = attempts.get(id);
      return last == null ? now : nextRefresh(last, intervalFor(config, id), rows, failures.has(id));
    };
    function result() {
      const groups = new Map<string, Row[]>();
      for (const row of cache.rows) {
        const id = row.account ? "starimg" : row.id;
        const group = groups.get(id) ?? [];
        group.push(row);
        groups.set(id, group);
      }
      return {
        ...cache,
        nextAt: Object.fromEntries([...groups].map(([id, group]) => [id, dueAt(id, group)])),
      };
    }
    const previous = new Map(cache.rows.map((row) => [row.id, row]));
    const accounts = cache.rows.filter((row) => row.account);
    const rows = new Map(previous);
    for (const account of accounts) rows.delete(account.id);
    const ids = new Set(rows.keys());
    for (const id of Object.keys(config.providers)) {
      if (id !== "starimg" && !id.startsWith("starimg:")) ids.add(id);
    }
    const pending = only
      ? only === "starimg"
        ? []
        : [only]
      : [...ids].filter((id) => {
          const row = rows.get(id);
          return dueAt(id, row ? [row] : []) <= now;
        });
    // Discover BB providers together, then only refresh the sources whose clocks have elapsed.
    const all =
      !only && (!attempts.has("") || (ids.size ? pending.length === ids.size : dueAt("", []) <= now));
    const starimg = config.providers.starimg?.enabled !== false;
    const pollKeys = starimg && (only ? only === "starimg" : dueAt("starimg", accounts) <= now);
    if (!all && !pending.length && !pollKeys) return result();

    const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(25_000)]);
    const changed = new Set<string>();
    async function request(providerId?: string) {
      const targets = providerId ? [providerId] : [...ids, ""];
      for (const id of targets) attempts.set(id, now);
      try {
        const usage = await bb.sdk.system.usageLimits({ providerId, refresh: true, signal });
        const fresh = new Map<string, Row>();
        for (const [id, result] of Object.entries(usage)) {
          if (providerId && id !== providerId) continue;
          fresh.set(
            id,
            rowSchema.parse({
              id,
              status: result.status,
              plan: result.status === "ok" ? result.planLabel : null,
              windows: result.status === "ok" ? result.windows : [],
            }),
          );
        }
        const grok = "acp-grok";
        const needCursor =
          (!providerId || providerId === grok) &&
          (!fresh.has(grok) || fresh.get(grok)?.status === "not_installed") &&
          !(providerId ? ids : fresh).has("acp-cursor") &&
          config.providers[grok]?.enabled !== false;
        const needGemini =
          (!providerId || providerId === antigravityProviderId) && !fresh.has(antigravityProviderId);
        const [cursor, gemini] = await Promise.all([
          needCursor ? readCursor(signal) : null,
          needGemini ? readAntigravityUsage(bb.sdk.providers, signal) : null,
        ]);
        if (cursor) fresh.set(grok, cursor);
        if (gemini) fresh.set(gemini.id, gemini);
        failures.delete("");
        for (const id of targets) {
          failures.delete(id);
          if (id && !fresh.has(id)) {
            rows.delete(id);
            changed.add(id);
          }
        }
        for (const [id, row] of fresh) {
          attempts.set(id, now);
          changed.add(id);
          rows.set(id, row);
        }
      } catch {
        for (const id of targets) {
          if (id || !ids.size) failures.add(id);
          const row = rows.get(id);
          if (row) rows.set(id, { ...row, status: "error" });
        }
        bb.log.warn("Failed to refresh provider usage limits.");
      }
    }
    const [balances] = await Promise.all([
      pollKeys
        ? session(signal).catch(() => accounts.map((row) => ({ ...row, status: "error" as const })))
        : accounts,
      ...(all ? [request()] : pending.map((id) => request(id))),
    ]);
    const next = [...rows.values()];
    if (starimg && session === readStarimg) {
      if (pollKeys) attempts.set("starimg", now);
      for (const row of balances) {
        if (!row) continue;
        if (pollKeys) changed.add(row.id);
        next.push(row);
      }
    }
    cache = {
      rows: next.map((row) => {
        if (!changed.has(row.id)) {
          return { ...row, observedAt: row.observedAt ?? cache.updatedAt };
        }
        const old = previous.get(row.id);
        if (row.status !== "error" || !old?.windows.length || old.source !== row.source) return row;
        return { ...old, status: "error", observedAt: old.observedAt ?? cache.updatedAt };
      }),
      updatedAt: changed.size || (all && !failures.size) ? Date.now() : cache.updatedAt,
      error:
        failures.size && !next.some((row) => row.status === "ok")
          ? "Не удалось обновить лимиты. Показаны последние полученные данные."
          : null,
    };
    if (config.historyEnabled && epoch === historyEpoch) {
      try {
        history().record(next, changed, config, Date.now());
      } catch {
        bb.log.warn("Could not save quota history.");
      }
    }
    return result();
  }

  function snapshot() {
    return (flight ??= refresh().finally(() => {
      flight = undefined;
    }));
  }
  const manual = new Map<string, Promise<Snapshot>>();
  function force(id: string) {
    const active = manual.get(id);
    if (active) return active;
    const run = (async () => {
      while (flight) await flight;
      flight = refresh(id).finally(() => {
        flight = undefined;
      });
      const value = await flight;
      bb.realtime.publish("limits-changed", {});
      return value;
    })().finally(() => manual.delete(id));
    manual.set(id, run);
    return run;
  }
  bb.rpc.register(rpcContract, {
    refresh: force,
    history: async (id) => ((await options()).historyEnabled ? history().read(id, Date.now()) : []),
    options: async () => {
      const keyRevision = revision;
      const config = await options();
      try {
        const keys = readKeys(await store.get());
        return { ...config, keyRevision, starimgKeys: keys.map((key) => keySchema.parse(key)) };
      } catch {
        return { ...config, keyRevision };
      }
    },
    save: async ({ keyEdits, keyRevision: expected, ...input }) => {
      if (saving) throw new Error("Настройки уже сохраняются");
      const before = revision;
      saving = true;
      try {
        const previous = await options();
        input.historyEnabled ??= previous.historyEnabled;
        const value = keyEdits ? await store.get() : undefined;
        if ((keyEdits || expected !== undefined) && expected !== revision)
          throw new Error("Настройки изменились в другом окне");
        if (keyEdits) {
          const retained = new Set(keyEdits.map((key) => key.id));
          if (input.starimgOrder) input.starimgOrder = input.starimgOrder.filter((id) => retained.has(id));
          const updated = updateKeys(value, keyEdits);
          await store.set(updated);
          if (previous.historyEnabled) {
            const nextKeys = new Map(readKeys(updated ?? undefined).map((k) => [k.id, k.accessCode]));
            for (const key of readKeys(value)) {
              if (nextKeys.get(key.id) !== key.accessCode) history().remove(key.id);
            }
          }
        }
        const toggleHistory = previous.historyEnabled !== input.historyEnabled;
        if (toggleHistory) history();
        await bb.storage.kv.set("options", input);
        if (toggleHistory) {
          historyEpoch++;
          if (!input.historyEnabled) history().clear();
        }
        revision = randomUUID();
        for (const id of Object.keys(previous.providers)) {
          if (!input.providers[id]) failures.delete(id);
        }
        const toggled = (id: string) =>
          (previous.providers[id]?.enabled !== false) !== (input.providers[id]?.enabled !== false);
        if (toggled("acp-grok")) attempts.delete("acp-grok");
        if (toggled("starimg")) resetStarimg();
        return null;
      } finally {
        saving = false;
        if (before !== revision) bb.realtime.publish("options-changed", {});
      }
    },
    snapshot,
  });
}
