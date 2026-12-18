import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { boardTag } from "./contract";
import { catalog, jsonData, settingsSchema, upgradeSettings, type SettingsData } from "./pipeline";
import {
  builtIn,
  builtinTemplate,
  builtins,
  customId,
  dependents,
  expand,
  isBuiltin,
  templateSchema,
  validateRoute,
  type Template,
} from "./routes";
import type { runStore } from "./run-store";

const PROFILE = "profile";
const PREFIX = "mode-prev:";
const expected = settingsSchema.shape.version.unwrap();
const id = templateSchema.shape.id;
const editSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("undo"), expected, id }),
  z.strictObject({
    action: z.literal("apply"),
    expected,
    upsert: z.array(templateSchema).default([]),
    delete: z.array(customId).default([]),
    restore: z.array(z.enum(builtins)).default([]),
    defaultId: id.optional(),
    stop: settingsSchema.shape.stop.unwrap().optional(),
  }),
]);

function summary({ version = 0, defaultId, mode, stop }: SettingsData) {
  return { version, defaultId: defaultId ?? mode, stop };
}

function validate(cfg: SettingsData, removedDefault?: string) {
  const all = catalog(cfg);
  const byId = new Map(all.map((m) => [m.id, m]));
  const names = all.flatMap((m) => [m.id, m.name.toLowerCase()]);
  if (new Set(names).size !== names.length || all.some((m) => byId.has(m.name)))
    throw Error("Названия и идентификаторы режимов должны быть уникальными.");
  const main = cfg.defaultId ?? cfg.mode;
  if (!byId.has(main)) throw Error("Режим по умолчанию не найден.");
  const missing = all.filter((m) => m.stages.some((s) => "include" in s && !byId.has(s.include)));
  if (missing.length)
    throw Error("Ссылка на удалённый режим осталась в " + missing.map((m) => m.name).join(", "));
  const counts = new Map<string, number>();
  for (const mode of all) {
    const recipe = expand(mode, all);
    validateRoute(recipe);
    if (
      mode.id === main &&
      mode.base === "task" &&
      cfg.stop !== "local" &&
      !recipe.stages.some((s) => s.id === cfg.stop)
    ) {
      if (!removedDefault || byId.has(removedDefault))
        throw Error("В основном режиме нет выбранной точки остановки.");
      cfg.stop = "local";
    }
    if (Buffer.byteLength(JSON.stringify(recipe)) > 220000)
      throw Error(`Сценарий «${mode.name}» слишком большой после вставки. Сократите промпты.`);
    counts.set(mode.id, recipe.stages.length);
  }
  if (Buffer.byteLength(JSON.stringify(cfg)) > 220000)
    throw Error("Слишком большой список режимов. Сократите промпты или сошлитесь на скил.");
  return { all, byId, counts };
}

export function modeStore(bb: BbPluginApi, serial: ReturnType<typeof runStore>["serial"]) {
  const { kv } = bb.storage;
  async function load() {
    const stored = await kv.get<SettingsData & { format?: number; previous?: Record<string, string> }>(
      PROFILE,
    );
    const cfg = upgradeSettings(settingsSchema.parse(stored ?? {}), stored?.format !== 2);
    // Before 1.17 a customized MR Cycle could include the flat Task Pipeline.
    // Only migrate stored profiles. Newly introduced cycles still fail on save.
    if (cfg.overrides?.cycle && !cfg.overrides.task && dependents(catalog(cfg), "task").has("cycle"))
      cfg.overrides.task = builtIn("task", cfg.refresh).stages;
    return { cfg, previous: stored?.previous ?? {} };
  }
  type State = Awaited<ReturnType<typeof load>>;
  async function sources(key?: string) {
    const { cfg, previous } = await load();
    const all = catalog(cfg);
    const templates = key ? all.filter((m) => m.id === key || m.name === key) : all;
    if (!templates.length) throw Error("Режим не найден.");
    return {
      ...summary(cfg),
      templates,
      info: templates.map(({ id }) => ({
        id,
        builtin: isBuiltin(id),
        modified: isBuiltin(id) && !!cfg.overrides?.[id],
        hasUndo: !!previous[id],
        usedBy: [...dependents(all, id)].filter((x) => x !== id),
      })),
    };
  }

  async function collect(previous: State["previous"]) {
    const live = new Set(Object.values(previous));
    for (const key of await kv.list(PREFIX)) if (!live.has(key)) await kv.delete(key);
  }

  // Publish the new pointers with the profile. A failed write must never overwrite a live undo slot.
  async function save({ cfg: current, previous }: State, next: SettingsData, explicitStop = false) {
    if (current.version !== next.version) throw Error("Настройки изменились. Обновите список режимов.");
    const cfg = jsonData(upgradeSettings(settingsSchema.parse(next)));
    for (const id of builtins) {
      if (
        cfg.overrides?.[id] &&
        isDeepStrictEqual(cfg.overrides[id], builtinTemplate(id, cfg.refresh).stages)
      )
        delete cfg.overrides[id];
    }
    if (!Object.keys(cfg.overrides ?? {}).length) delete cfg.overrides;
    if (isDeepStrictEqual(cfg, current)) return { cfg: current, changed: [], affected: [] };
    cfg.version = (current.version ?? 0) + 1;
    const fallback =
      !explicitStop && !cfg.defaultId && cfg.mode === current.mode && cfg.stop === current.stop;
    const { all, byId: after, counts } = validate(cfg, fallback ? current.defaultId : undefined);
    const before = new Map(catalog(current).map((m) => [m.id, m]));
    const changed = [];
    const affected = new Set<string>();
    try {
      for (const id of new Set([...before.keys(), ...after.keys()])) {
        const old = before.get(id),
          mode = after.get(id);
        if (isDeepStrictEqual(old, mode)) continue;
        changed.push({ id, name: (mode ?? old!).name, op: !old ? "create" : !mode ? "delete" : "edit" });
        for (const parent of dependents(all, id)) if (parent !== id) affected.add(parent);
        if (!mode || !old) delete previous[id];
        else if (isBuiltin(id) && !current.overrides?.[id]) previous[id] = "builtin";
        else {
          previous[id] = PREFIX + randomUUID();
          await kv.set(previous[id], old);
        }
      }
      await kv.set(PROFILE, { ...cfg, format: 2, previous });
    } catch (error) {
      // If the write outcome is uncertain, only remove keys absent from the persisted profile.
      await load()
        .then((state) => collect(state.previous))
        .catch(() => {});
      throw error;
    }
    bb.rpc.experimental_invalidate([boardTag]);
    await collect(previous).catch(() => {}); // Retry orphan cleanup on the next save.
    return {
      cfg,
      changed,
      affected: all
        .filter((m) => affected.has(m.id))
        .map((m) => ({ id: m.id, name: m.name, count: counts.get(m.id) })),
    };
  }

  async function edit(input: unknown) {
    const cmd = editSchema.parse(input);
    const state = await load();
    if (cmd.expected !== (state.cfg.version ?? 0))
      throw Error("Настройки изменились. Обновите список режимов.");
    const next = { ...state.cfg };
    const presets = new Map(next.presets?.map((m) => [m.id, m]));
    const overrides = { ...next.overrides };
    function put(m: Template) {
      if (!isBuiltin(m.id)) {
        presets.set(m.id, m);
        return;
      }
      const original = builtinTemplate(m.id, next.refresh);
      if (m.base !== original.base || m.name !== original.name)
        throw Error("У встроенного режима можно менять только шаги.");
      overrides[m.id] = m.stages;
    }
    if (cmd.action === "undo") {
      const key = state.previous[cmd.id];
      if (!key) throw Error("Нет предыдущей редакции режима.");
      if (key === "builtin" && isBuiltin(cmd.id)) delete overrides[cmd.id];
      else {
        const old = templateSchema.safeParse(await kv.get(key));
        if (!old.success || old.data.id !== cmd.id) throw Error("Предыдущая редакция недоступна.");
        put(old.data);
      }
    } else {
      const ids = [...cmd.upsert.map((m) => m.id), ...cmd.delete, ...cmd.restore];
      if (!ids.length && !cmd.stop && !cmd.defaultId) throw Error("Укажите изменения режима.");
      if (new Set(ids).size !== ids.length) throw Error("Укажите каждый режим один раз.");
      const sources = catalog(state.cfg);
      for (const m of cmd.upsert) {
        // Existing flat steps are editable. New modes can copy them verbatim from saved sources.
        const old = sources.find((source) => source.id === m.id);
        for (const s of m.stages) {
          if ("include" in s || (!s.trail && !s.id.includes(":"))) continue;
          const saved = old
            ? old.stages.some((t) => !("include" in t) && t.id === s.id && t.trail === s.trail)
            : sources.some((source) => source.stages.some((t) => isDeepStrictEqual(t, s)));
          if (!saved) throw Error("Нужен исходный шаблон из modes --source.");
        }
        put(m);
      }
      for (const id of cmd.restore) delete overrides[id];
      for (const id of cmd.delete) {
        if (!presets.delete(id)) throw Error("Режим не найден: " + id);
        if (next.defaultId === id) delete next.defaultId;
      }
      if (cmd.defaultId === "task" || cmd.defaultId === "cycle") {
        next.mode = cmd.defaultId;
        delete next.defaultId;
      } else if (cmd.defaultId) next.defaultId = cmd.defaultId;
      if (cmd.stop) next.stop = cmd.stop;
    }
    if (presets.size || next.presets) next.presets = [...presets.values()];
    next.overrides = overrides;
    const { cfg, changed, affected } = await save(state, next, cmd.action === "apply" && !!cmd.stop);
    return { ...summary(cfg), changed, affected };
  }
  return {
    profile: async () => (await load()).cfg,
    sources,
    mode: (input: unknown) => serial(() => edit(input)),
    save: (cfg: SettingsData) => serial(async () => (await save(await load(), cfg)).cfg),
  };
}
