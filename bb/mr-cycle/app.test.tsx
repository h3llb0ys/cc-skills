// @vitest-environment jsdom
import { expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { fireEvent } from "@testing-library/react";
import { begin, card, launchSchema, profileSchema } from "./pipeline";

it("registers the plugin app and mounts the empty task board using BB's app runtime", async () => {
  const app = await loadPluginApp(() => import("./app"));
  expect(app.settingsSections).toHaveLength(1);
  expect(app.navPanels).toHaveLength(1);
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
    fireEvent.click(slot.getByLabelText("Другие фильтры"));
    expect(slot.getByText("Очередь ревью").textContent).toContain("0");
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
    const row = await slot.findByText("Код и юнит-тесты 1/12");
    expect(slot.inspection.rpcCalls.some((call) => call.method === "history")).toBe(false);
    fireEvent.click(row);
    await slot.findByText("unit evidence");
    expect(slot.inspection.rpcCalls.filter((call) => call.method === "history")).toHaveLength(1);
  } finally {
    slot.lifecycle.unmount();
  }
});
