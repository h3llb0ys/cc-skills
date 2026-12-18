import { expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { runner } from "./runner";
import { execute } from "./commands";
import type { Template } from "./routes";
import type { CycleStore } from "./store";
import { catalog, configuredMode } from "./pipeline";

function setup() {
  const values = new Map<string, unknown>();
  const kv = {
    get: async (key: string) => structuredClone(values.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      values.set(key, structuredClone(value));
    }),
    delete: async (key: string) => values.delete(key),
    list: async (prefix: string) => [...values.keys()].filter((k) => k.startsWith(prefix)),
  };
  const make = () =>
    runner({ storage: { kv }, sdk: {}, rpc: { experimental_invalidate: vi.fn() } } as unknown as BbPluginApi);
  const engine = make();
  const cli = (...args: string[]) => execute(engine, {} as CycleStore, args, "thread");
  const apply = (expected: number, patch: object) =>
    cli("mode", JSON.stringify({ action: "apply", expected, ...patch }));
  return { engine, cli, apply, make, kv, values };
}
const child: Template = {
  id: "x-check",
  name: "Проверка",
  base: "custom",
  stages: [{ id: "x-a", title: "Тесты", role: "author", prompt: "Проверь", refresh: true }],
};
const outer: Template = {
  id: "x-parent",
  name: "Обёртка",
  base: "custom",
  stages: [{ id: "x-use", include: child.id }],
};

it("applies linked templates together, preserves existing commands and detects stale writes", async () => {
  const { cli, apply, engine } = setup();
  const result = await apply(0, { upsert: [outer, child], defaultId: outer.id });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse((await cli("modes", "--source", outer.id)).stdout!)).toMatchObject({
    version: 1,
    templates: [outer],
    defaultId: outer.id,
  });
  expect(JSON.parse((await cli("modes", outer.id)).stdout!).stages[0].prompt).toBe("Проверь");
  expect((await apply(0, { delete: [outer.id] })).exitCode).toBe(1);
  expect((await apply(1, { delete: [child.id] })).stderr).toContain(outer.name);
  expect((await engine.profile()).version).toBe(1);
  const changed = await apply(1, { upsert: [{ ...child, name: "Новый" }] });
  expect(JSON.parse(changed.stdout!).affected.map((m: { id: string }) => m.id)).toEqual([outer.id]);
  expect((await apply(2, { delete: [child.id, outer.id] })).exitCode).toBe(0);
  expect((await engine.profile()).defaultId).toBeUndefined();
});

it("shares one undo slot between the editor and CLI, surviving reload and unrelated edits", async () => {
  const { engine, apply, make, values } = setup();
  const first = await engine.save({ ...(await engine.profile()), presets: [child] });
  await apply(1, { upsert: [{ ...child, name: "B" }] });
  await expect(engine.save(first)).rejects.toThrow("изменились");
  await engine.save({ ...(await engine.profile()), presets: [{ ...child, name: "C" }] });
  await apply(3, { defaultId: "task" });
  const fresh = make();
  await fresh.mode({ action: "undo", expected: 4, id: child.id });
  expect((await fresh.profile()).presets?.[0].name).toBe("B");
  await fresh.mode({ action: "undo", expected: 5, id: child.id });
  expect((await fresh.profile()).presets?.[0].name).toBe("C");
  expect(values.size).toBe(2);
});

it("keeps built-in references and rollback intact after a failed profile write", async () => {
  const { engine, apply, kv, values } = setup();
  const original = catalog(await engine.profile()).find((m) => m.id === "pyramid")!;
  const changed = { ...original, stages: original.stages.slice(0, 1) };
  const result = await apply(0, { upsert: [changed] });
  expect(
    JSON.parse(result.stdout!)
      .affected.map((m: { id: string }) => m.id)
      .sort(),
  ).toEqual(["cycle", "task"]);
  const set = kv.set.getMockImplementation()!;
  kv.set.mockImplementation(async (k, v) => {
    if (k === "profile") throw Error("disk");
    await set(k, v);
  });
  expect((await apply(1, { restore: ["pyramid"] })).stderr).toContain("disk");
  expect(values.size).toBe(1);
  kv.set.mockImplementation(set);
  await engine.mode({ action: "undo", expected: 1, id: "pyramid" });
  expect((await engine.profile()).overrides?.pyramid).toBeUndefined();
  expect(configuredMode(await engine.profile(), "pyramid").stages).toHaveLength(3);
  expect(values.size).toBe(2);
});

it("preserves stop and other settings across CLI edits and rejects expanded templates", async () => {
  const { engine, apply, cli } = setup();
  await engine.save({ ...(await engine.profile()), stop: "plan", companion: "/work" });
  await apply(1, { upsert: [child] });
  expect(await engine.profile()).toMatchObject({ stop: "plan", companion: "/work" });
  const expanded = JSON.parse((await cli("modes", "task")).stdout!);
  expect((await apply(2, { upsert: [expanded] })).exitCode).toBe(1);
  expect((await apply(2, { upsert: [child, child] })).exitCode).toBe(1);
  expect((await engine.profile()).version).toBe(2);
});

it("undo of extraction leaves the child intact, undo of a broken link fails atomically", async () => {
  const { engine, apply, values } = setup();
  const flat = { ...child, id: outer.id, name: outer.name };
  await apply(0, { upsert: [flat] });
  await apply(1, { upsert: [child, outer] });
  await engine.mode({ action: "undo", expected: 2, id: outer.id });
  expect((await engine.profile()).presets).toEqual([flat, child]);
  await apply(3, { delete: [child.id] });
  await expect(engine.mode({ action: "undo", expected: 4, id: outer.id })).rejects.toThrow("удалённый");
  expect((await engine.profile()).version).toBe(4);
  expect(values.size).toBe(2);
});

it("refuses a concurrent write and leaves one revision after restoring an override", async () => {
  const { engine, apply, values } = setup();
  const pyramid = catalog(await engine.profile()).find((m) => m.id === "pyramid")!;
  const edit = { ...pyramid, stages: pyramid.stages.slice(0, 1) };
  const result = await Promise.all([apply(0, { upsert: [edit] }), apply(0, { defaultId: "task" })]);
  expect(result.map((r) => r.exitCode)).toEqual([0, 1]);
  await apply(1, { restore: ["pyramid"] });
  await engine.mode({ action: "undo", id: "pyramid", expected: 2 });
  expect((await engine.profile()).overrides?.pyramid).toEqual(edit.stages);
  expect(values.size).toBe(1);
});

it("does not invalidate an open editor when CLI saves an unchanged source", async () => {
  const { engine, apply, kv } = setup();
  const original = await engine.sources("cycle");
  expect((await apply(0, { upsert: original.templates })).exitCode).toBe(0);
  expect(kv.set).not.toHaveBeenCalled();
  expect(await engine.sources("cycle")).toEqual(original);
});

it("rejects a default task that cannot start at the requested milestone", async () => {
  const { engine, apply } = setup();
  const [task] = (await engine.sources("task")).templates;
  task.stages = task.stages.filter((s) => s.id !== "research");
  expect((await apply(0, { upsert: [task], defaultId: "task", stop: "research" })).stderr).toContain(
    "точки остановки",
  );
  expect((await engine.sources()).version).toBe(0);
});

it("does not replace links in a saved mixed template with expanded steps", async () => {
  const { engine, apply } = setup();
  const mixed: Template = {
    ...outer,
    stages: [{ ...child.stages[0], trail: "Старый запуск" }, ...outer.stages],
  };
  await engine.save({ ...(await engine.profile()), presets: [child, mixed] });
  const expanded = configuredMode(await engine.profile(), outer.id);
  expect((await apply(1, { upsert: [expanded] })).exitCode).toBe(1);
  expect((await engine.sources(outer.id)).templates).toEqual([mixed]);
});

it("rejects a name that would shadow another mode's mixed-case ID", async () => {
  const { apply, engine } = setup();
  const named = { ...child, name: "x-Other" };
  const target = { ...child, id: named.name };
  expect((await apply(0, { upsert: [named, target] })).stderr).toContain("уникальными");
  expect((await engine.profile()).presets).toBeUndefined();
});

it("copies and extracts saved run steps and edits flat built-in overrides", async () => {
  const { engine, apply } = setup();
  const cfg = await engine.profile();
  const flat = configuredMode(cfg, "cycle");
  await engine.save({ ...cfg, overrides: { cycle: flat.stages } });
  const [saved] = (await engine.sources("cycle")).templates;
  const copy = { ...saved, id: "x-copy", name: "Копия" };
  const extracted = { ...child, stages: saved.stages.filter((s) => !("include" in s) && s.trail) };
  expect(extracted.stages.length).toBeGreaterThan(0);
  expect((await apply(1, { upsert: [copy, extracted, saved] })).exitCode).toBe(0);
  expect((await engine.profile()).presets).toEqual([copy, extracted]);
});

it("resets only an unavailable inherited stop when deleting the default", async () => {
  const { engine, apply } = setup();
  await apply(0, { defaultId: "task", stop: "research" });
  const [task] = (await engine.sources("task")).templates;
  task.stages = task.stages.filter((s) => s.id !== "research");
  await apply(1, { upsert: [child, task], defaultId: child.id });
  expect((await apply(2, { delete: [child.id], stop: "research" })).exitCode).toBe(1);
  const result = await apply(2, { delete: [child.id] });
  expect(JSON.parse(result.stdout!)).toMatchObject({ defaultId: "task", stop: "local" });
  await apply(3, { upsert: [child], defaultId: child.id, stop: "plan" });
  await apply(4, { delete: [child.id] });
  expect(await engine.sources()).toMatchObject({ version: 5, defaultId: "task", stop: "plan" });
});

it("reports an unavailable undo without overwriting the profile", async () => {
  const { engine, apply, values } = setup();
  await apply(0, { upsert: [child] });
  await apply(1, { upsert: [{ ...child, name: "B" }] });
  values.delete([...values.keys()].find((key) => key.startsWith("mode-prev:"))!);
  await expect(engine.mode({ action: "undo", expected: 2, id: child.id })).rejects.toThrow("недоступна");
  expect((await engine.profile()).version).toBe(2);
});
