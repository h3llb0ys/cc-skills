import { expect, it, vi } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin, { acceptanceCriteria } from "./server";
import { rpcContract } from "./contract";
import { sources } from "../shared-ui/tasks/task-integrations";
import { begin, settingsSchema, profileSchema, launchSchema, cardSchema, runSchema } from "./pipeline";

it("round-trips an assigned turn through BB's RPC, agent tool, storage, idle event and CLI", async () => {
  const thread = makeThreadResponse({
    id: "thr_author",
    projectId: "proj_one",
    environmentId: "env_one",
    status: "idle",
  });
  const send = vi.fn(async () => ({ ok: true, delivery: "sent", messageSequence: 1 }) as const);
  const { bb, harness } = createFakePluginHost({
    pluginId: "mr-cycle",
    sdk: { threads: { get: async () => thread, send } },
  });
  const api = harness.behavior;
  try {
    await plugin(bb);
    const run = cardSchema.parse(
      await api.callRpc("launch", {
        coordinator: thread.id,
        request: { mode: "cycle", key: "test", goal: "Check" },
        origin: { threadId: thread.id },
      }),
    );
    expect(send).toHaveBeenCalledOnce();
    expect(await api.callRpc("by_author", { keys: [thread.id] })).toMatchObject({
      thr_author: { id: run.id },
    });
    const saved = runSchema.parse(await bb.storage.kv.get("run:" + run.id));
    expect(saved.boardOrigin).toEqual({ threadId: thread.id });
    expect(run.boardOrigin).toEqual(saved.boardOrigin);
    expect(JSON.stringify(run)).not.toContain(saved.pending!.token);
    expect(await api.callRpc("row_status", { keys: [thread.id, "thr_empty"] })).toMatchObject({
      thr_author: { step: "0", kind: "work", paused: false, position: "1/12" },
      thr_empty: null,
    });
    const result = await api.callAgentTool(
      "mr_cycle_result",
      {
        token: saved.pending!.token,
        outcome: "done",
        summary: "ok",
        proof: "unit",
        rules: "testing",
        revision: "a".repeat(64),
        workspace: "/work",
        baseline: "main",
      },
      { threadId: thread.id, projectId: thread.projectId },
    );
    expect(JSON.stringify(result)).toContain("сохранён");
    expect(send).toHaveBeenCalledOnce();
    await api.emitThreadEvent("thread.idle", { thread, lastAssistantText: "done" });
    const list = await api.callRpc("runs", null);
    expect(list).toMatchObject([{ step: "1", label: "Ревью", position: "2/12", repeatable: ["0"] }]);
    expect(await api.callRpc("row_status", { keys: [thread.id] })).toMatchObject({
      thr_author: { step: "1", position: "2/12" },
    });
    expect(JSON.stringify(list)).not.toContain(saved.pending!.token);
    expect(await api.callRpc("history", { id: run.id })).toMatchObject([
      { step: "0", report: { proof: "unit" } },
    ]);
    expect(send).toHaveBeenCalledTimes(2);
    const status = await api.runCli(["status", run.id]);
    expect(JSON.parse(status.stdout!)).toMatchObject({ step: "1", awaiting: thread.id });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("reconciles an offline completion on service start and ignores a late idle event", async () => {
  const thread = makeThreadResponse({
    id: "thr_author",
    projectId: "proj_one",
    environmentId: "env_one",
    status: "idle",
  });
  const send = vi.fn(async () => ({ ok: true, delivery: "sent", messageSequence: 1 }) as const);
  const { bb, harness } = createFakePluginHost({
    pluginId: "mr-cycle",
    sdk: { threads: { get: async () => thread, send } },
  });
  const api = harness.behavior;
  try {
    const run = begin(
      "old",
      thread.projectId,
      thread.id,
      launchSchema.parse({ key: "old", goal: "resume" }),
      profileSchema.parse({}),
    );
    run.pending = {
      token: "saved",
      actor: thread.id,
      report: {
        token: "saved",
        outcome: "done",
        summary: "ok",
        proof: "unit",
        workspace: "/work",
        baseline: "main",
        revision: "a".repeat(64),
      },
    };
    await bb.storage.kv.set("run:old", JSON.parse(JSON.stringify(run)));
    await plugin(bb);
    const service = api.runService("recover");
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await api.emitThreadEvent("thread.idle", { thread, lastAssistantText: "late" });
    expect(await api.callRpc("runs", null)).toMatchObject([{ step: "1" }]);
    expect(send).toHaveBeenCalledOnce();
    service.controller.abort();
    await service.done;
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps completed results per coordinator and hides only the dismissed group", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "mr-cycle" });
  const seed = begin(
    "base",
    "proj_one",
    "thr_parent",
    launchSchema.parse({
      key: "A",
      goal: "research",
      mode: "task",
      authorThread: "thr_author",
      criteria: ["one"],
    }),
    profileSchema.parse({ stop: "research" }),
  );
  const rows = [
    { ...seed, id: "obsolete", step: "done" },
    { ...seed, id: "active", pending: { actor: seed.author, token: "private" } },
    { ...seed, id: "milestone", step: "done", request: { ...seed.request, key: "B" } },
    {
      ...seed,
      id: "finished",
      step: "done",
      profile: { ...seed.profile, stop: "local" },
      request: { ...seed.request, key: "C" },
    },
    { ...seed, id: "stopped", stopped: true, request: { ...seed.request, key: "D" } },
    {
      ...seed,
      id: "own",
      author: seed.coordinator,
      profile: { ...seed.profile, mode: "cycle" },
      request: { ...seed.request, key: "E" },
    },
    { ...seed, id: "other", coordinator: "thr_else", request: { ...seed.request, key: "C" } },
  ];
  try {
    for (const [updated, r] of rows.entries())
      await bb.storage.kv.set("run:" + r.id, JSON.parse(JSON.stringify({ ...r, updated })));
    await plugin(bb);
    const result = await harness.behavior.callRpc("by_coordinator", {
      keys: [seed.coordinator, "thr_empty"],
    });
    expect(result).toMatchObject({
      thr_parent: [
        { id: "active", position: "1/2" },
        { id: "finished" },
        { id: "milestone", position: "2/2" },
      ],
      thr_empty: [],
    });
    expect(JSON.stringify(result)).not.toContain("private");
    const group = () => harness.behavior.callRpc("by_coordinator", { keys: [seed.coordinator, "thr_else"] });
    const dismiss = (ids: string[]) =>
      harness.behavior.callRpc("dismiss_group", { coordinator: seed.coordinator, ids });
    // A delayed dismissal must never hide a newly arrived task.
    await dismiss(["milestone", "finished"]);
    expect(await group()).toMatchObject({
      thr_parent: [{ id: "active" }, { id: "finished" }, { id: "milestone" }],
    });
    await dismiss(["milestone", "finished", "active"]);
    expect(await group()).toMatchObject({ thr_parent: [], thr_else: [{ id: "other" }] });
    expect(await harness.behavior.callRpc("runs", null)).toHaveLength(rows.length);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("batches all Jira links including threads beyond the first 200", async () => {
  const ids = Array.from({ length: 201 }, (_, i) => "thr_" + i);
  const callRpc = vi.fn();
  callRpc.mockImplementation(async ({ input }) =>
    Object.fromEntries(input.threadIds.map((id: string) => [id, []])),
  );
  const { bb, harness } = createFakePluginHost({ pluginId: "mr-cycle", sdk: { plugins: { callRpc } } });
  try {
    await plugin(bb);
    const load = () => harness.behavior.callRpc("board_jira", { ids });
    expect(await load()).toEqual(Object.fromEntries(ids.map((id) => [id, []])));
    expect(callRpc.mock.calls.map(([args]) => args.input.threadIds.length)).toEqual([200, 1]);
    callRpc.mockRejectedValueOnce(Error("offline"));
    expect(await load()).toBeNull();
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps the local Jira RPC compatible with the shared board client", () => {
  const links = {
    thr_author: [
      {
        key: "DEV-1",
        url: "https://jira.example/browse/DEV-1",
        summary: "Review",
        workflowStatus: { id: "1", name: "Ready", category: "done" },
      },
    ],
  };
  const server = rpcContract.board_jira;
  const client = sources.board_jira;
  const request = { ids: ["thr_author"] };
  expect(server.input.parse(client.input.parse(request))).toEqual(request);
  for (const result of [links, null]) {
    expect(client.output.parse(server.output.parse(result))).toEqual(result);
  }
});

it("shares modes via RPC and deduplicates retries after completion without leaking prompts", async () => {
  const thread = makeThreadResponse({
    id: "thr_demo",
    projectId: "proj_one",
    environmentId: "env_one",
    status: "idle",
  });
  const send = vi.fn(async () => ({ ok: true, delivery: "sent", messageSequence: 1 }) as const);
  const { bb, harness } = createFakePluginHost({
    pluginId: "mr-cycle",
    sdk: { threads: { get: async () => thread, send } },
  });
  const api = harness.behavior;
  try {
    await plugin(bb);
    const mode = {
      id: "x-min",
      name: "Краткий",
      base: "custom",
      stages: [{ id: "x-only", role: "author", title: "Итог", prompt: "Особый контекст", refresh: false }],
    };
    await api.callRpc("save_profile", { ...profileSchema.parse({}), presets: [mode], defaultId: mode.id });
    expect(await api.callRpc("listModes", null)).toContainEqual({
      id: mode.id,
      name: mode.name,
      base: "custom",
      count: 1,
      isDefault: true,
    });
    const input = {
      coordinator: thread.id,
      request: { modeId: mode.id, requestId: "req_1", key: "test", goal: "Check" },
    };
    await expect(
      api.callRpc("startMode", { ...input, request: { ...input.request, requestId: " " } }),
    ).rejects.toThrow();
    const first = (await api.callRpc("startMode", {
      ...input,
      request: { ...input.request, requestId: " req_1 " },
    })) as { id: string };
    expect(first).toMatchObject({ step: "x-only", position: "1/1", label: "Итог" });
    expect(JSON.stringify(first)).not.toContain("Особый контекст");
    expect(await api.callRpc("route", { id: first.id })).toMatchObject({ recipe: mode });
    expect(await api.callRpc("controlRun", { id: first.id, action: "pause" })).toMatchObject({
      paused: true,
    });
    const saved = runSchema.parse(await bb.storage.kv.get("run:" + first.id));
    expect(saved.request.requestId).toBe("req_1");
    await api.callAgentTool(
      "mr_cycle_result",
      { token: saved.pending!.token, outcome: "done", summary: "ok", proof: "ok" },
      { threadId: thread.id, projectId: thread.projectId },
    );
    await api.emitThreadEvent("thread.idle", { thread, lastAssistantText: "done" });
    expect(await api.callRpc("getRun", { id: first.id })).toMatchObject({ step: "done" });
    expect(await api.callRpc("startMode", input)).toMatchObject({ id: first.id, step: "done" });
    expect(send).toHaveBeenCalledOnce();
    expect((await api.runCli(["modes"])).stdout).toContain(mode.name);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("reads acceptance criteria without carrying over the next step or decisions", () => {
  expect(
    acceptanceCriteria(
      "# Task\n## Критерии приёмки\n- [ ] First\n  continuation\n2. Second\n## Решения\n- Private",
    ),
  ).toBe("First continuation\nSecond");
  expect(acceptanceCriteria("## Следующий шаг\n- Запросить согласование")).toBe("");
});

it("shares template edits and undo between registered BB commands and settings", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "mr-cycle" });
  const api = harness.behavior;
  try {
    await plugin(bb);
    const read = async () => JSON.parse((await api.runCli(["modes", "--source", "cycle"])).stdout!);
    const source = await read();
    expect(source.version).toBe(0);
    const original = source.templates[0];
    expect(original.stages).toContainEqual(expect.objectContaining({ include: "pyramid" }));
    const copy = structuredClone(original);
    copy.stages[0].prompt = "Исправь дефект";
    const command = ["mode", JSON.stringify({ action: "apply", expected: 0, upsert: [copy] })];
    expect((await api.runCli(command)).exitCode).toBe(1);
    const ctx = { threadId: "thr_test" };
    expect((await api.runCli(command, ctx)).exitCode).toBe(0);
    const saved = await api.callRpc("profile", null);
    expect(saved).toMatchObject({ version: 1, overrides: { cycle: copy.stages } });
    expect(saved).not.toHaveProperty("previous");
    await api.callRpc("save_profile", { ...settingsSchema.parse(saved), overrides: {} });
    expect((await read()).templates[0]).toEqual(original);
    const undo = ["mode", JSON.stringify({ action: "undo", expected: 2, id: "cycle" })];
    expect((await api.runCli(undo, ctx)).exitCode).toBe(0);
    expect((await read()).templates[0]).toEqual(copy);
  } finally {
    await harness.lifecycle.dispose();
  }
});
