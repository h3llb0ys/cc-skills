// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { fireEvent } from "@testing-library/react";
import { begin, card, launchSchema, profileSchema } from "./pipeline";

it("registers the plugin app and mounts the empty task board using BB's app runtime", async () => {
  const app = await loadPluginApp(() => import("./app"));
  expect(app.settingsSections).toHaveLength(1);
  expect(app.navPanels).toHaveLength(1);
  expect(app.fileOpeners).toMatchObject([{id:"pipeline-plan",extensions:[]}]);
  const slot = renderSlot(
    app.navPanels[0],
    { subPath: "" },
    {
      rpc: {
        pins: () => [],
        runs: () => [],
        profile: () => profileSchema.parse({}),
      },
    },
  );
  try {
    await slot.findByText("Нет открытых задач");
    expect(slot.queryByText("Очередь ревью")).toBeNull();
    slot.getByText("Запуски");
    slot.getByLabelText("История запусков · 0");
  } finally {
    slot.lifecycle.unmount();
  }
});

it("loads evidence from BB only when a task's details are opened", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const profile = profileSchema.parse({});
  const run = begin("one", "proj", "thr_a", launchSchema.parse({ key: "Demo", goal: "Agreement" }), profile);
  const slot = renderSlot(
    app.navPanels[0],
    { subPath: "" },
    {
      rpc: {
        pins: () => [],
        runs: () => [card(run)],
        profile: () => profile,
        history: () => [
          {
            step: "0",
            kind: "work",
            actor: "thr_a",
            round: 0,
            report: { token: "past", outcome: "done", summary: "checked", proof: "unit evidence" },
          },
        ],
      },
    },
  );
  try {
    const row = await slot.findByText("Код 1/12");
    expect(slot.inspection.rpcCalls.some((call) => call.method === "history")).toBe(false);
    fireEvent.click(row);
    await slot.findByText("unit evidence");
    expect(slot.inspection.rpcCalls.filter((call) => call.method === "history")).toHaveLength(1);
  } finally {
    slot.lifecycle.unmount();
  }
});

it("exposes one Tasks submenu, routes each mode and never pins a known run again", async () => {
  const app = await loadPluginApp(() => import("./app"));
  expect(app.threadActions).toHaveLength(1);
  const action = app.threadActions[0];
  const call = vi.fn();
  const toPluginPanel = vi.fn();
  const menu = (rows: unknown[]) =>
    action.item({
      thread: { id: "thr_a", projectId: "proj" },
      data: { rows, project: "proj", rpc: { call }, solo: { canFocus: () => true } },
      navigate: { toPluginPanel },
    } as unknown as Parameters<typeof action.item>[0])!;
  const choose = (item: ReturnType<typeof menu>, value: string) =>
    item.run({ value, requestRename: vi.fn() });
  const fresh = menu([]);
  expect(fresh.choices?.items.map((i) => i.id)).toEqual(["board", "add", "task", "cycle"]);
  await choose(fresh, "task");
  expect(toPluginPanel).toHaveBeenLastCalledWith("pipeline", { subPath: "task/thr_a" });
  await choose(fresh, "cycle");
  expect(toPluginPanel).toHaveBeenLastCalledWith("pipeline", { subPath: "cycle/thr_a" });
  const bound = menu([{ ids: ["thr_a"], temporary: false, run: { id: "run1" } }]);
  expect(bound.choices?.items.map((i) => i.id)).toEqual(["board", "run/run1", "solo"]);
  await choose(bound, "run/run1");
  expect(toPluginPanel).toHaveBeenLastCalledWith("pipeline", { subPath: "run/run1" });
  await choose(bound, "board");
  expect(call).not.toHaveBeenCalled();
  await choose(fresh, "board");
  expect(call).toHaveBeenCalledWith("pin", { action: "pin", threadId: "thr_a" });
});
