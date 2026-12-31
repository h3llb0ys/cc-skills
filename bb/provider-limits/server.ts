import { starimgStore } from "./starimg-store";
import { randomUUID } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { readKeys, updateKeys, starimgAccounts } from "./starimg-keys";
import { readCursorUsage } from "./cursor";
import { antigravityProviderId, readAntigravityUsage } from "./antigravity";
import { keySchema, publicOptions, saveSchema, optionsSchema, rowSchema, snapshotSchema, type Snapshot } from "./model";
export const rpcContract = defineRpcContract({
  options: { input: z.null(), output: publicOptions },
  save: { input: saveSchema, output: z.null() },
  snapshot: { input: z.null(), output: snapshotSchema },
});
export default function plugin(bb: BbPluginApi) {
  registerLimits(bb, readCursorUsage);
}

export function registerLimits(bb: BbPluginApi, readCursor: typeof readCursorUsage) {
  let cache: Snapshot = { rows: [], updatedAt: null, error: null };
  let lastAttempt: number | null = null;
  const lifecycle = new AbortController();
  bb.onDispose(() => lifecycle.abort());
  let flight: Promise<Snapshot> | undefined;
  let keyRevision = randomUUID();
  let saving = false;
  const store = starimgStore(bb, () => {
    keyRevision = randomUUID();
    readStarimg = starimgAccounts(store.get);
    cache.rows = cache.rows.filter(row => !row.account);
    lastAttempt = null;
    if (!saving) bb.realtime.publish("options-changed", {});
  });
  let readStarimg = starimgAccounts(store.get);
  const options = async () => {
    const raw = await bb.storage.kv.get("options");
    const parsed = optionsSchema.safeParse(raw ?? {});
    if (parsed.success) return parsed.data;
    bb.log.warn("Invalid stored provider-limits options; falling back to defaults.");
    return optionsSchema.parse({});
  };
  async function snapshot(): Promise<Snapshot> {
    if (flight) return flight;
    const config = await options();
    if (flight) return flight;
    const now = Date.now();
    const expired = cache.rows.flatMap(row =>
      row.windows.map(w => Date.parse(w.resetsAt ?? "")).filter(reset => reset <= now),
    );
    const retryMs =
      cache.error ||
      cache.rows.some((row) => row.status === "error") ||
      expired.length > 0
        ? Math.min(config.refreshSeconds * 1000, 60_000)
        : config.refreshSeconds * 1000;
    const resetDue = expired.some(reset => reset > (lastAttempt ?? 0));
    if (lastAttempt !== null && now - lastAttempt < retryMs && !resetDue)
      return cache;
    lastAttempt = now;
    flight = (async () => {
      try {
        const signal = AbortSignal.any([
          lifecycle.signal,
          AbortSignal.timeout(25_000),
        ]);
        const usage = await bb.sdk.system.usageLimits({ refresh: true, signal });
        const rows = Object.entries(usage).map(([id, result]) =>
          rowSchema.parse({
            id,
            status: result.status,
            plan: result.status === "ok" ? result.planLabel : null,
            windows: result.status === "ok" ? result.windows : [],
          }),
        );
        const grok = rows.findIndex(({ id }) => id === "acp-grok");
        const needsCursor =
          (grok < 0 || rows[grok].status === "not_installed") &&
          !Object.hasOwn(usage, "acp-cursor") &&
          config.providers["acp-grok"]?.enabled !== false;
        const session = readStarimg;
        const [balances, cursor, gemini] = await Promise.all([
          config.providers.starimg?.enabled === false ? [] : session(signal).catch(() => []),
          needsCursor ? readCursor(signal) : null,
          Object.hasOwn(usage, antigravityProviderId)
            ? null : readAntigravityUsage(bb.sdk.providers, signal),
        ]);
        if (cursor) rows[grok < 0 ? rows.length : grok] = cursor;
        if (gemini) rows.push(gemini);
        if (session === readStarimg) {
          for (const balance of balances) if (balance) rows.push(balance);
        }
        cache = {
          rows: rows.map((row) => {
            if (row.status !== "error") return row;
            const previous = cache.rows.find(({ id }) => id === row.id);
            if (!previous?.windows.length || previous.source !== row.source) return row;
            return {
              ...previous,
              status: "error",
              observedAt: previous.observedAt ?? cache.updatedAt,
            };
          }),
          updatedAt: Date.now(),
          error: null,
        };
      } catch (error) {
        const reason = error instanceof Error ? error.name : "Error";
        bb.log.warn(`Failed to refresh provider usage limits (${reason}).`);
        cache = {
          ...cache,
          error:
            "Не удалось обновить лимиты. Показаны последние полученные данные.",
        };
      }
      return cache;
    })().finally(() => {
      flight = undefined;
    });
    return flight;
  }
  bb.rpc.register(rpcContract, {
    options: async () => {
      const config = await options();
      try {
        const revision = keyRevision;
        const keys = readKeys(await store.get());
        return { ...config, keyRevision: revision, starimgKeys: keys.map(key => keySchema.parse(key)) };
      } catch {
        return config;
      }
    },
    save: async ({ keyEdits, keyRevision: expected, ...input }) => {
      if (saving) throw new Error("Настройки уже сохраняются");
      const revision = keyRevision;
      saving = true;
      let saved = false;
      try {
        const previous = await options();
        if (keyEdits) {
          const value = await store.get();
          if (expected !== keyRevision) throw new Error("Список ключей Starimg изменился");
          await store.set(updateKeys(value, keyEdits));
        }
        await bb.storage.kv.set("options", input);
        saved = true;
        if (["acp-grok", "starimg"].some(id =>
          previous.providers[id]?.enabled !== input.providers[id]?.enabled
        )) lastAttempt = null;
        return null;
      } finally {
        saving = false;
        if (saved || revision !== keyRevision) bb.realtime.publish("options-changed", {});
      }
    },
    snapshot,
  });
}
