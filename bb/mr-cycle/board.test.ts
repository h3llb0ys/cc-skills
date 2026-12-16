import { expect, it, vi } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { unite, type Pin } from "../shared-ui/tasks/board-feed";
import type { PipelineRun } from "../shared-ui/tasks/task-integrations";
import { boardPins } from "./board-pins";

const project = "proj_one";
const scope = "work";
const threadId = "thr_author";
const pin = { threadId, project, title: "Задача без Jira" };
const run: PipelineRun = {
  project,
  id: "run",
  request: { key: "DEV-1", goal: "Goal" },
  profile: { mode: "task" },
  coordinator: "thr_coord",
  author: threadId,
  step: "setup",
  paused: false,
  stopped: false,
};
function work(name = "api", roots: string[] = [], detached: string[] = []) {
  return {
    task: {
      id: name + "/DEV-1",
      project: name,
      key: "DEV-1",
      title: name,
      summary: "",
      next: "",
      stage: "",
      parent: "",
      updated: "",
      problem: "",
      version: "",
      documentHash: "",
      file: "",
      docs: [],
      links: [],
      suggestions: [],
    },
    detached,
    roots,
    source: new Map<string, string>(),
  };
}
function list(tasks: ReturnType<typeof work>[], runs: PipelineRun[], pins: Pin[] = []) {
  return unite(tasks, { scope, project }, { pins, runs }, [], []);
}

it("keeps the pin across launch, registration and completion, with no synthetic Work entry", () => {
  const launched = { ...run, boardOrigin: { threadId } };
  expect(list([], [launched], [pin]).map((r) => r.task.id)).toEqual(["thread:" + threadId]);
  const task = work("api", [threadId]);
  const merged = list([task], [launched], [pin]);
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({
    pin,
    run: launched,
    temporary: false,
    roots: [threadId, run.coordinator],
  });
  expect(task.roots).toEqual([threadId]);
  const done = { ...launched, step: "done" };
  expect(list([task], [done], [pin])[0].last).toEqual(done);
  expect(list([], [done], [pin])[0].pin).toEqual(pin);
  expect(list([], [done])).toEqual([]);
});
it("never guesses across BB projects, detached threads, duplicate keys or a different Work root", () => {
  const other = { ...run, project: "other" };
  expect(list([work()], [other])).toHaveLength(2);
  expect(list([work("api", [], [threadId])], [run])[1].conflict).toBeTruthy();
  expect(list([work(), work("other")], [run])[2].conflict).toBeTruthy();
  const origin = { scope, taskId: "api/DEV-1" };
  expect(list([work(), work("other")], [{ ...run, boardOrigin: origin }])[0].run?.id).toBe(run.id);
  expect(list([work()], [{ ...run, boardOrigin: { ...origin, scope: "elsewhere" } }])).toHaveLength(2);
});
it("does not claim another cycle through its coordinator or revive an old milestone", () => {
  const cycle = { ...run, profile: { mode: "cycle" }, request: { ...run.request, key: "DEV-2" } };
  const rows = list([work("api", [run.coordinator])], [cycle]);
  expect(rows).toHaveLength(2);
  expect(rows[1].run).toBe(cycle);
  const old = { ...cycle, step: "done", continuable: true };
  expect(list([], [old])[0].last).toBe(old);
  expect(list([], [{ ...old, id: "latest", continuable: false }, old])).toEqual([]);
});
it("does not adopt a pinned author through a shared coordinator or attach old history by key alone", () => {
  const task = work("api", [run.coordinator]);
  const rows = list([task], [{ ...run, boardOrigin: { threadId } }], [pin]);
  expect(rows).toHaveLength(2);
  expect(rows[0].run).toBeUndefined();
  expect(rows[1].run?.id).toBe(run.id);
  expect(list([work()], [{ ...run, step: "done" }])[0].last).toBeUndefined();
});

it("stores only a reference for an existing thread and sends once when spawning a child", async () => {
  const parent = makeThreadResponse({ id: threadId, projectId: project, environmentId: "env_1" });
  const spawn = vi.fn(async () => makeThreadResponse({ id: "thr_child", projectId: project }));
  const send = vi.fn();
  const { bb, harness } = createFakePluginHost({
    pluginId: "mr-cycle",
    sdk: { threads: { get: async () => parent, spawn, send } },
  });
  try {
    const store = boardPins(bb);
    await store.pin({ action: "pin", threadId, title: pin.title });
    await store.pin({ action: "pin", threadId });
    expect(await boardPins(bb).pins()).toEqual([pin]);
    expect(send).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    const input = {
      action: "spawn" as const,
      project,
      base: threadId,
      requestId: crypto.randomUUID(),
      child: true,
      title: "Tests",
      message: "Check",
    };
    await expect(store.pin({ ...input, project: "elsewhere" })).rejects.toThrow("проекте");
    expect(await Promise.all([store.pin(input), store.pin(input)])).toEqual(["thr_child", "thr_child"]);
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        parentThreadId: threadId,
        environment: { type: "reuse", environmentId: "env_1" },
      }),
    );
    await store.pin({ action: "remove", threadId });
    expect(await store.pins()).toEqual([{ threadId: "thr_child", project, title: "Tests" }]);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("retains a separate author at an intermediate stop for both pins and Work", () => {
  const stopped = { ...run, step: "done", continuable: true };
  const coordinator = { ...pin, threadId: run.coordinator };
  for (const tasks of [[], [work("api", [run.coordinator])]]) {
    const rows = list(tasks, [{ ...stopped, boardOrigin: { threadId: run.coordinator } }], [coordinator]);
    expect(rows).toHaveLength(1);
    expect(rows[0].roots).toEqual([run.coordinator, threadId]);
    expect(rows[0].source.get(threadId)).toBe("Автор");
    expect(rows[0].run).toBeUndefined();
  }
});
