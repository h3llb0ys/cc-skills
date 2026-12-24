import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BbPluginApi, PluginCliContext, PluginCliRegistration } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { AddRequest, BoardData, BoardAction, CloseRequest } from "../../shared-ui/tasks/task-contract";
import plugin from "../server";
import { addRequest } from "../../shared-ui/tasks/task-contract";
import { draftTask } from "../../shared-ui/tasks/task-draft";
import { action, board, ruleStatus, ruleTag, scopeTag, tag } from "../contract";
import { type Event } from "../model";

type Board = z.infer<typeof board>;
type ThreadSendArgs = Parameters<BbPluginApi["sdk"]["threads"]["send"]>[0];
type Handler = (...args: never[]) => unknown;

async function harness(providerId = "claude") {
  const thread = { id: "thread", projectId: "project", status: "idle", providerId, archivedAt: null as number | null };
  const events: Event[] = [];
  const tries: ThreadSendArgs[] = [];
  const storage = new Map<string, unknown>();
  const listeners = new Map<string, Handler>();
  let close: () => void | Promise<void> = () => {};
  const config = { companionRoot: "/example/companion", project: "project" as string | undefined, handoffDirectory: "", ruleMode: "adaptive" };
  let resolveEnv!: Parameters<BbPluginApi["providers"]["experimental_contributeEnv"]>[1];
  let onChange!: (next: typeof config, prior: typeof config) => void;
  let agentConfig!: (ctx: { project: { id: string } }) => { tools: string[] };
  let operations!: {
    tasks_add(input: AddRequest): Promise<{threadId: string}>;
    tasks_issue(input: {scope: string; key: string}): Promise<{summary?: string} | null>;
    tasks_appearance(): Promise<{ mrEnabled: boolean }>;
    tasks_status(input: {
      scope: string;
      keys: string[];
    }): Promise<Record<string, { workflowStatus?: { name: string } }>>;
    tasks_jira(input: {scope: string; ids: string[]}): Promise<unknown>;
    tasks_worktrees(input: {scope: string; ids: string[]}): Promise<Record<string, string>>;
    tasks_preview(input: {scope: string; id: string; file: string}): Promise<unknown>;
    tasks_context(input: null): Promise<{ project: string; root: string }>;
    tasks_get(input: null): Promise<BoardData>;
    tasks_closed(input: {scope: string; keys: string[]}): Promise<string[]>;
    tasks_action(args: BoardAction): Promise<void>;
    tasks_close(args: CloseRequest): Promise<void>;
    board_action(args: { threadId: string; action: z.infer<typeof action> }): Promise<Board>;
    board_get(args: { keys: string[] }): Promise<Record<string, Board>>;
    rules_get(args: { keys: string[] }): Promise<Record<string, z.infer<typeof ruleStatus> | null>>;
  };
  let taskTool!: typeof tool;
  let cli!: PluginCliRegistration;
  let tool!: { execute(args: object, context: object): Promise<string | { isError: boolean }> };
  const invalidated: string[][] = [];
  let onSend: (() => void) | undefined;
  let onStoreJob: (() => void) | undefined;
  const api = {
    pluginId: "companion",
    cli: { register(command: PluginCliRegistration) { cli = command; } },
    providers: {
      experimental_contributeEnv(id: string, resolve: typeof resolveEnv) {
        assert.equal(id, "codex");
        resolveEnv = resolve;
      },
    },
    settings: { define: () => ({ get: async () => ({ ...config }), onChange: (fn: typeof onChange) => { onChange = fn; } }) },
    storage: { kv: {
      get: async (key: string) => structuredClone(storage.get(key)),
      set: async (key: string, value: unknown) => {
        storage.set(key, structuredClone(value));
        if ((value as { job?: unknown })?.job) onStoreJob?.();
      },
      delete: async (key: string) => { storage.delete(key); },
      list: async (prefix: string) => [...storage.keys()].filter(key => key.startsWith(prefix)),
    }},
    events: { on: (event: string, listener: Handler) => { listeners.set(event, listener); } },
    rpc: {
      register: (_: unknown, handlers: typeof operations) => { operations = handlers; },
      experimental_invalidate(tags: string[]) { invalidated.push(tags); },
    },
    agents: {
      registerTool: (item: typeof tool & { name: string }) => {
        if (item.name === "companion_task") taskTool = item;
        else tool = item;
      },
      configure: (fn: typeof agentConfig) => { agentConfig = fn; },
    },
    onDispose: (hook: () => void) => { close = hook; },
    sdk: {
      plugins: { getSettings: async () => null, callRpc: async () => { throw Error("offline"); } },
      hosts: {
        list: async () => [{ id: "local", machineProviderId: null, status: "connected" }],
        pathsExist: async ({ paths }: { hostId: string; paths: string[] }) => ({ existence: { [paths[0]]: true } }),
      },
      threads: {
        get: async () => thread,
        list: async ({ archived }: { archived?: boolean }) => thread.archivedAt && !archived ? [] : [thread],
        events: { list: async (q: {types: string[]; afterSeq?: string; beforeSeq?: string; order: string; limit: string}) => {
          assert.ok(Number(q.limit) <= 100, "BB rejects more than 100 events per request");
          const matches = events.filter(e => q.types.includes(e.type) && e.seq > Number(q.afterSeq ?? 0) && e.seq < Number(q.beforeSeq ?? Infinity));
          if (q.order === "desc") matches.reverse();
          return matches.slice(0, Number(q.limit));
        }},
        send: async (arg: ThreadSendArgs) => {
          onSend?.();
          tries.push(arg);
          return { ok: true, delivery: "queued", queuedMessage: { id: "queued" } };
        },
      },
    },
  } as unknown as BbPluginApi;
  await plugin(api);
  function event(type: string, data: unknown, turn?: string) {
    events.push({ type, data, scope: turn ? { kind: "turn", turnId: turn } : { kind: "thread" },
      seq: events.length + 1, createdAt: Date.now() + 1 });
  }
  async function idle() {
    await (listeners.get("thread.idle") as (args: { thread: typeof thread }) => unknown)({ thread });
  }
  async function emit(name: string, payload: unknown = { thread }) {
    await (listeners.get(name) as ((arg: unknown) => unknown) | undefined)?.(payload);
  }
  function jobId() {
    const input = tries.at(-1)?.input[0];
    assert.ok(input?.type === "text");
    return input.text.match(/^COMPANION_JOB ([a-f0-9-]+)/)?.[1];
  }
  return {
    close: () => close(), config, event, idle, emit, jobId, tries, thread, storage, invalidated,
    setOnSend: (fn: (() => void) | undefined) => { onSend = fn; },
    setOnStoreJob: (fn: () => void) => { onStoreJob = fn; },
    selectProject(project: typeof config.project) {
      const prior = { ...config };
      config.project = project;
      onChange({ ...config }, prior);
    },
    setMode(ruleMode: string) {
      const prior = { ...config };
      config.ruleMode = ruleMode;
      onChange({ ...config }, prior);
    },
    env: (projectId: string | null, threadId: string | null = thread.id) =>
      resolveEnv({ threadId, projectId, hostId: "host" }),
    tools: (id: string) => agentConfig({ project: { id } }).tools,
    tasks: async () => {
      const board = await operations.tasks_get(null);
      // BB rejects non-JSON values even for optional RPC fields.
      assert.deepEqual(board, JSON.parse(JSON.stringify(board)));
      return board;
    },
    operations,
    threads: api.sdk.threads,
    plugins: api.sdk.plugins,
    hosts: api.sdk.hosts,
    change: (input: BoardAction) => operations.tasks_action(input),
    sendClose: (input: CloseRequest) => operations.tasks_close(input),
    cli: async (input: object, ctx: PluginCliContext = { threadId: thread.id, projectId: thread.projectId }) => {
      assert.equal(cli.name, "companion");
      const result = await cli.run(["task", "--input", JSON.stringify(input)], ctx);
      if (result.exitCode !== 0) throw Error(result.stderr);
      return JSON.parse(result.stdout!);
    },
    task: async (input: object, id = thread.id) => {
      const out = await taskTool.execute(input, { threadId: id, projectId: thread.projectId });
      if (typeof out !== "string") throw Error("Rejected");
      return JSON.parse(out);
    },
    current: async () => (await operations.board_get({ keys: [thread.id] }))[thread.id],
    rules: async () => (await operations.rules_get({ keys: [thread.id] }))[thread.id],
    action: (input: z.infer<typeof action>) => operations.board_action({ threadId: thread.id, action: input }),
    result: (arg: object) => tool.execute({ proposals: [], appliedIds: [], phase: "finish", incomplete: false, ...arg },
      { threadId: thread.id, projectId: thread.projectId }),
  };
}

test("project context needs no Work checkout and follows project changes", async t => {
  const h = await harness();
  t.after(h.close);
  assert.deepEqual(await h.operations.tasks_context(null), { project: "project", root: "/example/companion" });
  h.selectProject(undefined);
  await assert.rejects(h.operations.tasks_context(null), /Настрой проект/);
});

test("only scoped Codex sessions receive the chosen mode, with no change to hook activation", async t => {
  const h = await harness("codex");
  t.after(h.close);
  assert.deepEqual(await h.env("project", null), []);
  assert.deepEqual(await h.env("elsewhere"), []);
  for (const mode of ["adaptive", "minimal", "full"]) {
    h.setMode(mode);
    const env = await h.env("project");
    assert.deepEqual(env.map(({ name, value }) => [name, value]), [["COMPANION_RULE_MODE", mode]]);
  }
  h.selectProject(undefined);
  assert.deepEqual(await h.env("project"), []);
});

test("rule status reports only the latest Codex session's refresh, independently of proposals", async t => {
  const h = await harness("codex");
  t.after(h.close);
  const root = mkdtempSync(join(tmpdir(), "companion-status-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  h.config.companionRoot = root;
  const dir = join(root, "tmp", "agent-hooks");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, createHash("sha256").update("session").digest("hex") + ".json");
  const refresh = {
    at: 1700000000, source: "compact", mode: "adaptive", bytes: 47178,
    files: ["AGENTS.md", "CLAUDE.md", "rules/permissions.md", "rules/code.md"], omitted: ["rules/testing.md"],
  };
  writeFileSync(path, JSON.stringify({ private: "hidden", rule_refresh: { ...refresh, extra: "hidden" } }));
  assert.deepEqual(await h.rules(), { mode: "adaptive", refresh: null });

  h.event("thread/identity", { providerThreadId: "session" });
  h.event("turn/started", { providerThreadId: "child", parentToolCallId: "tool" }, "subagent");
  await h.idle();
  assert.ok(h.invalidated.some(tags => tags.includes(ruleTag(h.thread.id))));
  assert.deepEqual(await h.rules(), { mode: "adaptive", refresh });
  assert.equal(h.tries.length, 0);

  h.setMode("full");
  assert.deepEqual(h.invalidated.at(-1), [scopeTag]);
  assert.deepEqual(await h.rules(), { mode: "full", refresh });
  h.event("thread/identity", { providerThreadId: "new-session" });
  assert.deepEqual(await h.rules(), { mode: "full", refresh: null });

  h.event("thread/identity", { providerThreadId: "session" });
  for (const bad of ["{", JSON.stringify({ rule_refresh: { ...refresh, files: ["../private"] } })]) {
    writeFileSync(path, bad);
    assert.deepEqual(await h.rules(), { mode: "full", refresh: null });
  }
});

test("rule status is hidden outside active Codex threads in the selected project", async t => {
  const h = await harness();
  t.after(h.close);
  assert.equal(await h.rules(), null);
  h.thread.providerId = "codex";
  h.thread.archivedAt = Date.now();
  assert.equal(await h.rules(), null);
  h.thread.archivedAt = null;
  h.selectProject("another-project");
  assert.equal(await h.rules(), null);
});

test("runs only in the selected BB project and hides its board after scope changes", async () => {
  const h = await harness();
  try {
    await h.action({ kind: "add", text: "Предложение Companion" });
    assert.equal((await h.current()).proposals.length, 1);
    h.event("client/turn/requested", { requestId: "r", initiator: "user",
      input: [{ type: "text", text: "Запомни важное правило для будущей работы" }] });
    h.event("turn/input/accepted", { clientRequestId: "r" }, "main");
    h.event("turn/completed", { status: "completed" }, "main");
    assert.deepEqual(h.tools("project"), ["companion_checkpoint_result", "companion_task"]);
    for (const project of [undefined, "other-project"]) {
      h.selectProject(project);
      assert.deepEqual(h.invalidated.at(-1), [scopeTag]);
      assert.deepEqual(h.tools("project"), []);
      await h.idle();
      assert.equal(h.tries.length, 0);
      assert.equal((await h.current()).proposals.length, 0);
      await assert.rejects(h.action({ kind: "add", text: "Постороннее предложение" }), /выключен/);
    }
    h.selectProject("project");
    assert.equal((await h.current()).proposals.length, 1);
    h.thread.id = "outside";
    h.thread.projectId = "other-project";
    await h.emit("thread.archived");
    assert.equal(h.storage.has("thread:outside"), false);
  } finally { await h.close(); }
});

test("changing the project while persisting a job cancels it before dispatch", async () => {
  const h = await harness();
  try {
    const { proposals: [proposal] } = await h.action({ kind: "add", text: "Сохрани это улучшение" });
    h.setOnStoreJob(() => h.selectProject("other-project"));
    await h.action({ kind: "apply", ids: [proposal.id] });
    assert.equal(h.tries.length, 0);
    h.selectProject("project");
    const current = await h.current();
    assert.deepEqual(current.applying, []);
    assert.deepEqual(current.proposals, [proposal]);
  } finally { await h.close(); }
});

test("archive and restore invalidate a board with no running job", async () => {
  const h = await harness();
  try {
    await h.action({ kind: "add", text: "Предложение для треда" });
    const before = h.invalidated.length;
    await h.emit("thread.archived");
    await h.emit("thread.unarchived");
    assert.deepEqual(h.invalidated.slice(before), [[tag(h.thread.id)], [tag(h.thread.id)]]);
  } finally { await h.close(); }
});

test("a long turn keeps its early correction; child and service completions do not launch another scan", async () => {
  const h = await harness();
  try {
    // The request ends page one and its acceptance starts page two.
    for (let i = 0; i < 99; i++) h.event("provider/unhandled", {});
    h.event("client/turn/requested", { requestId: "r", initiator: "user",
      input: [{ type: "text", text: "Запомни важное новое правило" }] });
    h.event("turn/input/accepted", { clientRequestId: "r" }, "primary");
    for (let i = 0; i < 451; i++) h.event("item/completed", { item: { type: "reasoning" } }, "primary");
    h.event("turn/started", { parentToolCallId: "nested" }, "child");
    h.event("turn/completed", { status: "completed" }, "child");
    await h.idle();
    assert.equal(h.tries.length, 0);
    h.event("turn/completed", { status: "completed" }, "primary");
    await h.idle();
    assert.equal(h.tries.length, 1);
    const id = h.jobId();
    assert.ok(id);
    const promptInput = h.tries[0].input[0];
    assert.ok(promptInput.type === "text" && !promptInput.text.includes(h.config.companionRoot));
    const scanBegin = await h.result({ jobId: id, phase: "begin" });
    assert.deepEqual(JSON.parse(scanBegin as string), { root: h.config.companionRoot });
    await h.result({ jobId: id, proposals: [{ title: "Проверять контракт", description: "Первичный источник", destination: "rules" }] });
    h.event("client/turn/requested", { requestId: "svc", initiator: "agent", originPluginId: "companion", input: h.tries[0].input });
    h.event("turn/input/accepted", { clientRequestId: "svc" }, "scan");
    h.event("turn/started", { parentToolCallId: "nested" }, "other-child");
    h.event("turn/completed", { status: "completed" }, "other-child");
    h.event("turn/completed", { status: "completed" }, "scan");
    await h.idle();
    assert.equal(h.tries.length, 1);
    assert.equal((await h.current()).proposals.length, 1);
  } finally { await h.close(); }
});

test("a queued Apply cannot write once the configured Companion path has changed", async () => {
  const h = await harness();
  try {
    const { proposals: [one] } = await h.action({ kind: "add", text: "Проверка пути" });
    await h.action({ kind: "apply", ids: [one.id] });
    h.config.companionRoot = "/example/other-companion";
    const denied = await h.result({ jobId: h.jobId(), phase: "begin" });
    assert.equal(typeof denied !== "string" && denied.isError, true);
    assert.deepEqual((await h.current()).proposals, [one]);
  } finally { await h.close(); }
});

test("Apply retains pending proposals until a current job returns verified applied IDs", async () => {
  const h = await harness();
  try {
    const { proposals: [one, two] } = await h.action({ kind: "add", text: "Первый пункт" })
      .then(() => h.action({ kind: "add", text: "Второй пункт" }));
    await h.action({ kind: "defer", ids: [one.id] });
    assert.deepEqual((await h.current()).selected, [one.id]);
    const board = await h.action({ kind: "apply", ids: [one.id] });
    assert.deepEqual(board.applying, [one.id]);
    const id = h.jobId();
    const stale = await h.result({ jobId: id, appliedIds: [one.id], phase: "finish" });
    assert.equal(typeof stale !== "string" && stale.isError, true);
    const started = await h.result({ jobId: id, phase: "begin" });
    assert.deepEqual(JSON.parse(started as string), [one]);
    await h.result({ jobId: id, appliedIds: [one.id, two.id] });
    assert.deepEqual((await h.current()).proposals, [two]);
    assert.deepEqual((await h.action({ kind: "clear" })).proposals, []);
  } finally { await h.close(); }
});

test("Codex without a confirmed handoff keeps native Stop as the only automatic path", async () => {
  const h = await harness("codex");
  try {
    h.event("client/turn/requested", { requestId: "r", initiator: "user",
      input: [{ type: "text", text: "Запомни важное новое правило" }] });
    h.event("turn/input/accepted", { clientRequestId: "r" }, "one");
    h.event("turn/completed", { status: "completed", providerCheckpointId: "raw-turn" }, "one");
    await h.idle();
    assert.equal(h.tries.length, 0);
  } finally { await h.close(); }
});

test("scan.finish rejects expired jobs while already-opened apply.finish still commits after TTL", async () => {
  const realNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  const h = await harness();
  try {
    h.event("client/turn/requested", {
      requestId: "r1", initiator: "user",
      input: [{ type: "text", text: "Запомни важное правило" }],
    });
    h.event("turn/input/accepted", { clientRequestId: "r1" }, "t1");
    h.event("turn/completed", { status: "completed" }, "t1");
    await h.idle();
    const scanId = h.jobId();
    assert.ok(scanId);
    assert.deepEqual(JSON.parse(await h.result({ jobId: scanId, phase: "begin" }) as string), { root: h.config.companionRoot });
    now += 31 * 60_000;
    const expiredScan = await h.result({
      jobId: scanId,
      proposals: [{ title: "Поздно", description: "Истекло", destination: "rules" }],
    });
    assert.equal(typeof expiredScan !== "string" && expiredScan.isError, true);

    await h.idle();
    const { proposals: [one] } = await h.action({ kind: "add", text: "Долгая запись" });
    await h.action({ kind: "apply", ids: [one.id] });
    const applyId = h.jobId();
    assert.ok(applyId);
    assert.deepEqual(JSON.parse(await h.result({ jobId: applyId, phase: "begin" }) as string), [one]);
    now += 31 * 60_000;
    const applied = await h.result({ jobId: applyId, appliedIds: [one.id] });
    assert.equal(applied, "Результат записан.");
    assert.deepEqual((await h.current()).proposals, []);
  } finally {
    Date.now = realNow;
    await h.close();
  }
});

test("thread.deleted clears stored state and invalidates thread tag", async () => {
  const h = await harness();
  try {
    await h.action({ kind: "add", text: "Удалить тред" });
    h.invalidated.length = 0;
    await h.emit("thread.deleted");
    assert.equal(h.storage.has("thread:thread"), false);
    assert.ok(h.invalidated.some(tags => tags.includes("companion:thread")));
  } finally {
    await h.close();
  }
});

test("deferred Codex pendingScan releases lease after accepting receipt and runs once cooldown elapses", async t => {
  const handoffDir = mkdtempSync(join(tmpdir(), "companion-lease-"));
  t.after(() => rmSync(handoffDir, { recursive: true, force: true }));
  const realNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  const h = await harness("codex");
  h.config.handoffDirectory = handoffDir;
  const sessionId = "codex-session-1";
  const markerBase = join(handoffDir, createHash("sha256").update(sessionId).digest("hex") + ".json");
  try {
    // Run an initial urgent scan to populate lastScan so a non-urgent trigger hits COOLDOWN.
    h.thread.status = "active";
    h.event("turn/started", { providerThreadId: sessionId }, "turn-1");
    await h.emit("experimental_thread.events");
    assert.equal(existsSync(markerBase), true);
    h.event("client/turn/requested", {
      requestId: "r1", initiator: "user",
      input: [{ type: "text", text: "Запомни важное правило" }],
    });
    h.event("turn/input/accepted", { clientRequestId: "r1" }, "turn-1");
    h.event("turn/completed", { status: "completed", providerCheckpointId: "cp-1" }, "turn-1");
    writeFileSync(markerBase + ".ack", "cp-1");
    h.thread.status = "idle";
    await h.idle();
    assert.equal(h.tries.length, 1);
    const firstJob = h.jobId();
    assert.ok(firstJob);
    await h.result({ jobId: firstJob, phase: "begin" });
    await h.result({ jobId: firstJob, proposals: [] });
    await h.idle();
    assert.equal(existsSync(markerBase), false);

    // Next turn triggers non-urgent scan (compaction) inside COOLDOWN: receipt accepted, lease released, scan deferred.
    now += 60_000;
    h.thread.status = "active";
    h.event("turn/started", { providerThreadId: sessionId }, "turn-2");
    await h.emit("experimental_thread.events");
    assert.equal(existsSync(markerBase), true);
    h.event("client/turn/requested", {
      requestId: "r2", initiator: "user",
      input: [{ type: "text", text: "Продолжаем задачу по архитектуре" }],
    });
    h.event("turn/input/accepted", { clientRequestId: "r2" }, "turn-2");
    h.event("thread/compacted", {}, "turn-2");
    h.event("turn/completed", { status: "completed", providerCheckpointId: "cp-2" }, "turn-2");
    writeFileSync(markerBase + ".ack", "cp-2");
    h.thread.status = "idle";
    await h.idle();
    assert.equal(h.tries.length, 1);
    assert.equal(existsSync(markerBase), false, "lease marker must be released while scan is deferred");
    assert.equal(existsSync(markerBase + ".ack"), false, "accepted receipt must be cleaned up");

    // Once COOLDOWN passes, deferred pendingScan reacquires the lease right before dispatch.
    let markerDuringDispatch = false;
    h.setOnSend(() => { markerDuringDispatch = existsSync(markerBase); });
    now += 10 * 60_000;
    await h.idle();
    assert.equal(h.tries.length, 2);
    assert.equal(markerDuringDispatch, true, "lease marker must be held during deferred scan dispatch");

    // Failed Codex turn clears handoff state so the thread does not remain in periodic reconcile.
    const secondJob = h.jobId();
    assert.ok(secondJob);
    await h.result({ jobId: secondJob, phase: "begin" });
    await h.result({ jobId: secondJob, proposals: [] });
    await h.idle();
    assert.equal(existsSync(markerBase), false);

    h.thread.status = "active";
    h.event("turn/started", { providerThreadId: sessionId }, "turn-3");
    await h.emit("experimental_thread.events");
    assert.equal(existsSync(markerBase), true);
    h.thread.status = "error";
    await h.emit("thread.failed");
    assert.equal(existsSync(markerBase), false);
    const saved = h.storage.get("thread:thread") as { handoffSession?: string } | undefined;
    assert.equal(saved?.handoffSession, undefined);
  } finally {
    Date.now = realNow;
    await h.close();
  }
});

async function taskFixture(t: import("node:test").TestContext) {
  const h = await harness();
  const root = mkdtempSync(join(tmpdir(), "board-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    return h.close();
  });
  h.config.companionRoot = root;
  Object.assign(h.thread, { environmentPath: root, environmentId: "env", environmentHostId: "local", queuedWork: "none", hasPendingInteraction: false });
  const index = join(root, "Work/TASKS.md"),
    file = join(root, "Work/api/A/TASK.md");
  mkdirSync(join(root, "Work/api/A"), { recursive: true });
  writeFileSync(file, "# Тест");
  writeFileSync(index, "## api\n- [A](api/A/) — Тест");
  return { h, index, file };
}

test("task registration is explicit, scoped and idempotent", async t => {
  const { h, index } = await taskFixture(t);
  const { scope } = await h.task({ action: "context" });
  assert.deepEqual((await h.tasks()).bindings, {});
  const sync = { action: "sync", scope, project: "api", key: "A" };
  await Promise.all([h.task(sync), h.task(sync)]);
  assert.deepEqual((await h.tasks()).bindings, { "api/A": ["thread"] });
  await assert.rejects(h.task({ ...sync, scope: "old" }));
  writeFileSync(index, "## api\n");
  assert.deepEqual((await h.tasks()).tasks, []);
  assert.equal((await h.task(sync)).status, "unconfirmed");
  rmSync(index);
  await assert.rejects(h.tasks());
});

test("one dispatch, one executor and evidence for each closed task", async t => {
  const { h, index, file } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  const args = { scope, threadId, items };
  const results = await Promise.allSettled([h.sendClose(args), h.sendClose(args)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(h.tries.length, 1);
  const jobId = h.jobId();
  const begin = { action: "begin_close", jobId };
  await assert.rejects(h.task(begin, "other"));
  assert.equal((await h.task(begin)).items[0].id, "api/A");
  await assert.rejects(h.task(begin));
  writeFileSync(index, "## api\n");
  writeFileSync(file, "# Тест\nГотово\nЗакрыта в Companion: 2026-12-15");
  const finish = { action: "finish_close", jobId, results: [{ id: "api/A", closed: true, note: "Проверено" }] };
  await h.task(finish);
  assert.match((await h.tasks()).results[0], /закрыта/);
  await assert.rejects(h.task(finish));
});

function initHistory(cwd: string) {
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.org",
      "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args,
    ], { cwd, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("add", "Work");
  git("commit", "-qm", "A: open task");
  return git;
}

for (const mode of ["combined", "split", "other branch", "uncommitted", "stale document"] as const) {
  test("board checks local main history on close: " + mode, async t => {
    const { h, index, file } = await taskFixture(t);
    const cwd = h.config.companionRoot;
    const git = initHistory(cwd);
    const { scope, tasks: items } = await h.tasks();
    await h.sendClose({ scope, threadId: h.thread.id, items });
    const jobId = h.jobId();
    await h.task({ action: "begin_close", jobId });
    if (mode === "other branch") git("switch", "-qc", "feature");
    writeFileSync(index, "## api\n");
    if (mode === "split") git("commit", "-qam", "A: registry only");
    writeFileSync(file, "# A\nЗакрыта в Companion: 2026-12-16");
    if (mode !== "uncommitted") git("commit", "-qam", "A: close task");
    const sha = git("rev-parse", "HEAD").slice(0, 10);
    if (mode === "stale document") writeFileSync(file, "# Changed\nЗакрыта в Companion: 2026-12-16");
    if (mode === "combined") {
      writeFileSync(join(cwd, "rules.md"), "Updated rule");
      git("add", "rules.md");
      git("commit", "-qm", "fix(companion): update rule");
    }
    const note = mode === "uncommitted" ? "Чужая правка реестра" : "Проверено";
    await h.task({ action: "finish_close", jobId, results: [{ id: "api/A", closed: true, note }] });
    const [result] = (await h.tasks()).results;
    const proof = mode === "combined" ? "main · " + sha : "коммит в main не подтверждён";
    assert.equal(result, `api/A · закрыта · ${proof} · ${note}`);
  });
}

test("batch closure only confirms documents included with the registry", async t => {
  const { h, index, file } = await taskFixture(t);
  const second = join(file, "../../B/TASK.md");
  mkdirSync(join(second, ".."), { recursive: true });
  writeFileSync(second, "# B");
  writeFileSync(index, "## api\n- [A](api/A/)\n- [B](api/B/)");
  const git = initHistory(h.config.companionRoot);
  const { scope, tasks: items } = await h.tasks();
  await h.sendClose({ scope, threadId: h.thread.id, items });
  const jobId = h.jobId();
  await h.cli({ action: "begin_close", jobId });
  writeFileSync(index, "## api\n");
  for (const path of [file, second]) writeFileSync(path, "Закрыта в Companion: 2026-12-16");
  git("commit", "-qm", "A: close task", "--", index, file);
  const results = items.map(({ id }) => ({ id, closed: true, note: "" }));
  await h.cli({ action: "finish_close", jobId, results });
  assert.deepEqual((await h.tasks()).results, [
    "api/A · закрыта · main · " + git("rev-parse", "HEAD").slice(0, 10),
    "api/B · закрыта · коммит в main не подтверждён",
  ]);
});

test("an old session can claim and finish the board job by CLI exactly once", async t => {
  const { h, index, file } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  assert.deepEqual(await h.cli({ action: "context" }, { threadId }), await h.task({ action: "context" }));
  await h.sendClose({ scope, threadId, items });
  const message = h.tries[0].input[0];
  assert.ok(message.type === "text");
  const begin = JSON.parse(message.text.match(/bb companion task --input '([^']+)'/)![1]);
  assert.deepEqual(begin, { action: "begin_close", jobId: h.jobId() });
  assert.match(message.text, /bb companion task --input-stdin/);
  assert.match(message.text, /scripts\/companion_git\.py/);
  assert.match(message.text, /Companion-Improvement/);
  assert.doesNotMatch(message.text, /Не делай коммитов/);
  await assert.rejects(h.cli(begin, {}));
  await assert.rejects(h.cli(begin, { threadId, projectId: "elsewhere" }));
  await assert.rejects(h.cli(begin, { threadId: "other" }));
  await assert.rejects(h.cli({ ...begin, threadId }));
  await assert.rejects(h.cli({ ...begin, jobId: "not-an-id" }));
  const batch = await h.cli(begin);
  assert.equal(batch.root, h.config.companionRoot);
  assert.equal(batch.items[0].id, "api/A");
  await assert.rejects(h.task(begin));
  const finish = { action: "finish_close", jobId: begin.jobId, results: [{ id: "api/A", closed: true, note: "ok" }] };
  await assert.rejects(h.cli({ ...finish, results: [] }));
  await assert.rejects(h.cli(finish, { threadId: "other" }));
  writeFileSync(file, "# A\nЗакрыта в Companion: 2026-12-16");
  writeFileSync(index, "## api\n");
  assert.equal((await h.cli(finish))[0].closed, true);
  await assert.rejects(h.cli(finish));
  assert.equal((await h.tasks()).retry, undefined);
});

test("CLI cannot reclaim a tool job or close it without file evidence", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  await h.sendClose({ scope, threadId: h.thread.id, items });
  const jobId = h.jobId();
  const begin = { action: "begin_close", jobId };
  await h.task(begin);
  await assert.rejects(h.cli(begin));
  const checked = await h.cli({ action: "finish_close", jobId, results: [{ id: "api/A", closed: true, note: "" }] });
  assert.equal(checked[0].closed, false);
  assert.equal((await h.tasks()).retry, undefined);
});

test("only unclaimed, unchanged batches can be selected again, never resent automatically", async t => {
  const { h, file } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const request = { scope, threadId: h.thread.id, items: items.map(({ id, version }) => ({ id, version })) };
  await h.sendClose(request);
  const old = h.jobId();
  await h.idle();
  const result = await h.tasks();
  assert.match(result.results[0], /не получил список задач/);
  assert.deepEqual(result.retry, request.items);
  assert.equal(h.tries.length, 1);
  await h.sendClose(request);
  assert.equal((await h.tasks()).retry, undefined);
  await assert.rejects(h.cli({ action: "begin_close", jobId: old }));
  await h.idle();
  writeFileSync(file, "# Изменённая задача");
  assert.equal((await h.tasks()).retry, undefined);
});

test("reject changed version, active child and busy destination before dispatch", async t => {
  const { h, index, file } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  const args = { scope, threadId, items };
  h.thread.status = "active";
  await assert.rejects(h.sendClose(args));
  h.thread.status = "idle";
  writeFileSync(file, "# Правка");
  await assert.rejects(h.sendClose(args));
  writeFileSync(index, "## api\n- [A](api/A/)\n  - [B](api/B/)");
  await assert.rejects(h.sendClose({ ...args, items: [(await h.tasks()).tasks[0]] }));
  assert.equal(h.tries.length, 0);
});

test("conflict after dispatch skips only that entry, disappearance alone is not proof", async t => {
  const { h, index, file } = await taskFixture(t);
  const second = join(file, "../../B/TASK.md");
  mkdirSync(join(second, ".."), { recursive: true });
  writeFileSync(second, "# B");
  writeFileSync(index, "## api\n- [A](api/A/)\n- [B](api/B/)");
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  await h.sendClose({ scope, threadId, items });
  writeFileSync(file, "changed");
  const jobId = h.jobId();
  const batch = await h.task({ action: "begin_close", jobId });
  assert.deepEqual(
    batch.items.map((row: { id: string }) => row.id),
    ["api/B"],
  );
  writeFileSync(index, "## api\n- [A](api/A/)");
  await h.task({ action: "finish_close", jobId, results: [{ id: "api/B", closed: true, note: "ok" }] });
  const data = await h.tasks();
  assert.equal(data.results.length, 2);
  assert.ok(data.results.every(s => s.includes("не подтверждено")));
  assert.deepEqual(data.closing, []);
});

test("manually detaching keeps Work and clears only this thread", async t => {
  const { h } = await taskFixture(t);
  const { scope } = await h.tasks();
  const sync = { action: "sync", scope, project: "api", key: "A" };
  await h.task(sync);
  await h.task(sync, "second");
  await h.change({ action: "detach", id: "api/A", threadId: h.thread.id, scope });
  const data = await h.tasks();
  assert.deepEqual(data.bindings, { "api/A": ["second"] });
  assert.equal(data.tasks.length, 1);
});

test("changing root during close persistence prevents dispatch", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  h.setOnStoreJob(() => {
    h.config.companionRoot = "/changed";
  });
  await assert.rejects(h.sendClose({ scope, threadId, items }));
  assert.equal(h.tries.length, 0);
});

test("deleted executor releases the selection, with no silent retry", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  await h.sendClose({ scope, threadId, items });
  await h.emit("thread.deleted");
  assert.deepEqual((await h.tasks()).closing, []);
  assert.equal(h.tries.length, 1);
});

test("recovery keeps live queued work and unlocks interrupted work without resending", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  await h.sendClose({ scope, threadId, items });
  const persisted = h.storage.get("tasks:" + scope) as { job: { created: number } };
  persisted.job.created -= 120000;
  Object.assign(h.thread, { queuedWork: "waiting" });
  assert.deepEqual((await h.tasks()).closing, ["api/A"]);
  Object.assign(h.thread, { queuedWork: "none" });
  const recovered = await h.tasks();
  assert.deepEqual(recovered.closing, []);
  assert.match(recovered.results[0], /не подтверждено/);
  assert.equal(h.tries.length, 1);
});

test("an executor without a pending job cannot sync a task outside its project", async t => {
  const { h } = await taskFixture(t);
  const { scope } = await h.tasks();
  h.thread.projectId = "unrelated";
  await assert.rejects(h.task({ action: "sync", scope, project: "api", key: "A" }));
  assert.deepEqual((await h.tasks()).bindings, {});
});

test("recovery and stale completion events preserve transitional executor states", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  await h.sendClose({ scope, threadId, items });
  const persisted = h.storage.get("tasks:" + scope) as { job: { created: number } };
  persisted.job.created -= 120000;
  for (const status of ["starting", "pending", "stopping", "active"]) {
    h.thread.status = status;
    assert.deepEqual((await h.tasks()).closing, ["api/A"], status);
    await h.emit("thread.failed");
    assert.deepEqual((await h.tasks()).closing, ["api/A"], status);
  }
  assert.equal(h.tries.length, 1);
});

test("a new canonical CURRENT_STATE can record the result of a multi-step task", async t => {
  const { h, index, file } = await taskFixture(t);
  const { scope, tasks: items } = await h.tasks();
  const threadId = h.thread.id;
  await h.change({ scope, action: "account", threadId });
  await h.sendClose({ scope, threadId, items });
  const jobId = h.jobId();
  await h.task({ action: "begin_close", jobId });
  writeFileSync(join(file, "../CURRENT_STATE.md"), "# Итог\nГотово\nЗакрыта в Companion: 2026-12-15\n");
  writeFileSync(index, "## api\n");
  await h.task({action:"finish_close",jobId,results:[{id:"api/A",closed:true,note:"ok"}]});
  assert.match((await h.tasks()).results[0], /· закрыта ·/);
});

test("archived bindings survive lookup and missing Jira is distinguished from an empty result", async t => {
  const { h } = await taskFixture(t);
  const { scope } = await h.tasks();
  await h.task({ action: "sync", scope, project: "api", key: "A" });
  h.thread.archivedAt = 123;
  assert.equal((await h.tasks()).threads[0].isArchived, true);
  assert.equal(await h.operations.tasks_jira({ scope, ids: [h.thread.id] }), null);
});

test("closed runs require an unambiguous closed document and no active registration", async t => {
  const { h, index, file } = await taskFixture(t);
  const scope = (await h.tasks()).scope;
  writeFileSync(file, "# A\nЗакрыта в Companion: 2026-12-18\n");
  assert.deepEqual(await h.operations.tasks_closed({ scope, keys: ["A"] }), []);
  writeFileSync(index, "## api\n");
  assert.deepEqual(await h.operations.tasks_closed({ scope, keys: ["A", "B"] }), ["A"]);
  const ambiguous = join(h.config.companionRoot, "Work", "api", "C");
  mkdirSync(ambiguous, { recursive: true });
  writeFileSync(join(ambiguous, "README.md"), "# docs");
  writeFileSync(join(ambiguous, "NOTES.md"), "# notes");
  assert.deepEqual(await h.operations.tasks_closed({ scope, keys: ["C", "A"] }), ["A"]);
  writeFileSync(file, "# A\nЗакрыта в Companion по прямому указанию пользователя: 2026-12-22. MR влит.\n");
  assert.deepEqual(await h.operations.tasks_closed({ scope, keys: ["A"] }), ["A"]);
  const other = join(h.config.companionRoot, "Work", "other", "A");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "TASK.md"), "# A\n");
  assert.deepEqual(await h.operations.tasks_closed({ scope, keys: ["A"] }), []);
  await assert.rejects(h.operations.tasks_closed({ scope: "old", keys: ["A"] }));
});

test("host preview resolves an existing task file only inside the current scope", async t => {
  const { h, file } = await taskFixture(t);
  const { scope } = await h.tasks();
  const request = { scope, id: "api/A", file: "TASK.md" };
  assert.deepEqual(await h.operations.tasks_preview(request), { hostId: "local", path: file });
  await assert.rejects(h.operations.tasks_preview({ ...request, file: "../../TASKS.md" }));
  await assert.rejects(h.operations.tasks_preview({ ...request, scope: "old" }));
});

test("Jira board reads are scoped, independent of thread links and tolerate one failed issue", async t => {
  const { h, index } = await taskFixture(t);
  const { scope } = await h.tasks();
  for (const key of ["DEV-1", "DEV-2", "DEV-3"]) {
    const dir = join(h.config.companionRoot, "Work/api", key);
    mkdirSync(dir);
    writeFileSync(join(dir, "TASK.md"), "# Test");
  }
  writeFileSync(
    index,
    "## api\n- [DEV-1](api/DEV-1/) https://JIRA.EXAMPLE:443/browse/DEV-1/?source=test\n- [DEV-2](api/DEV-2/)\n- [DEV-3](api/DEV-3/) https://other.example/browse/DEV-3?x=1\n- [local](api/local/)",
  );
  const calls: string[] = [];
  Object.assign(h.plugins, {
    getSettings: async () => ({ values: { baseUrl: "https://jira.example/" } }),
    callRpc: async ({ pluginId, method, input }: { pluginId: string; method: string; input: { key: string } }) => {
      calls.push(pluginId + "/" + method + "/" + input.key);
      if (input.key === "DEV-2") throw Error("offline");
      return {
        issue: {
          key: input.key,
          url: "https://jira.example/browse/" + input.key,
          statusId: "42",
          status: "Ready To Test",
        },
        fields: { status: { statusCategory: { key: "indeterminate" } } },
      };
    },
  });
  const input = { scope, keys: ["DEV-1", "DEV-1", "DEV-2", "DEV-3", "DEV-9", "local"] };
  const result = await h.operations.tasks_status(input);
  assert.deepEqual(result["DEV-1"].workflowStatus, { id: "42", name: "Ready To Test", category: "indeterminate" });
  assert.equal(result["DEV-2"], undefined);
  assert.deepEqual(calls.sort(), ["jira-boards/issue/DEV-1", "jira-boards/issue/DEV-2"]);
  await assert.rejects(h.operations.tasks_status({ ...input, scope: "old" }));
  Object.assign(h.plugins, { getSettings: async () => ({ values: { baseUrl: "https://another.example" } }) });
  assert.deepEqual(await h.operations.tasks_status(input), {});
});

test("a manual detach persists for an inferred thread until explicit reattachment", async t => {
  const { h } = await taskFixture(t);
  const { scope } = await h.tasks();
  const link = { scope, id: "api/A", threadId: h.thread.id };
  await h.change({ ...link, action: "detach" });
  await h.task({ action: "sync", scope, project: "api", key: "A" });
  const data = await h.tasks();
  assert.deepEqual(data.detached, { "api/A": [h.thread.id] });
  assert.deepEqual(data.bindings, {});
  await h.change({ ...link, action: "bind" });
  assert.deepEqual((await h.tasks()).detached, {});
  assert.deepEqual((await h.tasks()).bindings, { "api/A": [h.thread.id] });
});

test("a failed plugin lookup does not count as disabling GitLab MR", async t => {
  const { h } = await taskFixture(t);
  Object.assign(h.plugins, {
    getSettings: async () => ({ values: {} }),
    list: async () => ({ plugins: [{ id: "gitlab-mr", enabled: false }] }),
  });
  assert.equal((await h.operations.tasks_appearance()).mrEnabled, false);
  Object.assign(h.plugins, { list: async () => { throw Error("offline"); } });
  assert.equal((await h.operations.tasks_appearance()).mrEnabled, true);
});

test("close targets the displayed thread without changing the saved default", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  const threadId = h.thread.id;
  Object.assign(h.thread, { environmentPath: "/service", environmentHostId: "local" });
  assert.deepEqual(await h.operations.tasks_worktrees({ scope, ids: [threadId] }), { [threadId]: "/service" });
  await h.sendClose({ scope, threadId, items: tasks, worktree: "/service" });
  assert.equal(h.tries[0].threadId, threadId);
  assert.equal((await h.tasks()).account, "");
  const jobId = h.jobId();
  const result = await h.task({ action: "begin_close", jobId });
  assert.equal(result.root, h.config.companionRoot);
});

test("reject a worktree on a different host without sending anything", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  Object.assign(h.thread, { environmentHostId: "remote" });
  await assert.rejects(h.sendClose({ scope, threadId: h.thread.id, items: tasks }));
  Object.assign(h.thread, { environmentPath: "/service" });
  await assert.rejects(h.sendClose({ scope, threadId: h.thread.id, items: tasks, worktree: "/service" }));
  assert.equal(h.tries.length, 0);
});

test("recheck the worktree before dispatch even after a successful lookup", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  const threadId = h.thread.id;
  Object.assign(h.thread, { environmentPath: "/service", environmentHostId: "local" });
  await assert.rejects(h.sendClose({ scope, threadId, items: tasks }));
  h.setOnStoreJob(() => { Object.assign(h.thread, { environmentPath: "/other" }); });
  await assert.rejects(h.sendClose({ scope, threadId, items: tasks, worktree: "/service" }));
  assert.equal(h.tries.length, 0);
  assert.deepEqual((await h.tasks()).closing, []);
});

test("missing checkout is neither offered nor used to close a task", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  const threadId = h.thread.id;
  Object.assign(h.thread, { environmentPath: "/removed", environmentHostId: "local" });
  h.hosts.pathsExist = async ({ paths }) => ({ existence: { [paths[0]]: paths[0] !== "/removed" } });
  assert.deepEqual(await h.operations.tasks_worktrees({ scope, ids: [threadId] }), {});
  await assert.rejects(h.sendClose({ scope, threadId, items: tasks, worktree: "/removed" }));
  assert.equal(h.tries.length, 0);
});

test("only the machine with the registry can close tasks when multiple machines are connected", async t => {
  const { h, index } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  const threadId = h.thread.id;
  const [local] = await h.hosts.list();
  h.hosts.list = async () => [{ ...local, id: "other" }, local];
  const request = { scope, threadId, items: tasks };
  await assert.rejects(h.sendClose(request));
  assert.equal(h.tries.length, 0);
  h.hosts.pathsExist = async ({ hostId, paths }) => ({
    existence: { [paths[0]]: hostId === "local" && [index, h.config.companionRoot].includes(paths[0]) },
  });
  await h.sendClose(request);
  assert.equal(h.tries[0].threadId, threadId);
});

test("add form accepts Jira keys, same-instance links and explicit local keys", () => {
  assert.equal(draftTask(" dev-11 ").key, "DEV-11");
  assert.equal(draftTask("https://jira.example/browse/DEV-11?source=copy", "https://jira.example").key, "DEV-11");
  assert.ok(draftTask("https://other.example/browse/DEV-11", "https://jira.example").error);
  assert.equal(draftTask("Список клиентов").key, "список-клиентов");
  assert.equal(draftTask("..").key, "");
  const input = { project: "api", key: "DEV-11", title: "Test", requestId: randomUUID(), mode: "new", scope: "ctx" };
  assert.ok(addRequest.safeParse(input).success);
  for (const key of ["..", "A/B", "/etc", "", "a\nb"]) assert.ok(!addRequest.safeParse({ ...input, key }).success);
});

test("project discovery and Jira preview work before a task exists", async t => {
  const { h, index } = await taskFixture(t);
  writeFileSync(index, "# Work");
  const { scope } = await h.tasks();
  assert.deepEqual((await h.tasks()).projects, ["api"]);
  assert.equal(await h.operations.tasks_issue({scope, key:"DEV-7"}), null);
  Object.assign(h.plugins, {
    getSettings: async () => ({ values: { baseUrl: "https://jira.example" } }),
    callRpc: async () => ({ issue: { key: "DEV-7", summary: "Preview", status: "Open", statusId: "1",
      url: "https://jira.example/browse/DEV-7" } }),
  });
  assert.equal((await h.operations.tasks_issue({scope, key:"DEV-7"}))?.summary, "Preview");
  assert.equal(await h.operations.tasks_issue({scope, key:"DEV-8"}), null);
  await assert.rejects(h.operations.tasks_issue({scope:"old", key:"DEV-7"}));
});

test("existing thread claims one registration, sync requires the expected entry and parent", async t => {
  const { h, index, file } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  const parent = { id: tasks[0].id, version: tasks[0].version };
  const input: AddRequest = { scope, project: "api", key: "B", title: "Child", mode: "existing",
    threadId: h.thread.id, requestId: randomUUID(), parent };
  const result = await Promise.all([h.operations.tasks_add(input), h.operations.tasks_add(input)]);
  assert.deepEqual(result, [{threadId:"thread"},{threadId:"thread"}]);
  assert.equal(h.tries.length, 1);
  assert.equal((await h.tasks()).adding?.id, "api/B");
  await assert.rejects(h.operations.tasks_add({...input, requestId: randomUUID()}));
  await assert.rejects(h.sendClose({ scope, items: tasks, threadId: h.thread.id }));
  const hidden = h.tries[0].input.find(part => part.type === "text" && part.visibility === "agent-only");
  assert.ok(hidden?.type === "text");
  const begin = JSON.parse(hidden.text.match(/bb companion task --input '([^']+)'/)![1]);
  await assert.rejects(h.task(begin, "other"));
  assert.equal((await h.cli(begin)).parent, "api/A");
  await assert.rejects(h.cli(begin));
  const sync = { action: "sync", scope, project: "api", key: "B" };
  await assert.rejects(h.task(sync));
  await assert.rejects(h.task({ ...sync, key: "A" }));
  const second = join(file, "../../B/TASK.md");
  mkdirSync(join(second, ".."), { recursive: true });
  writeFileSync(second, "# B");
  writeFileSync(index, "## api\n- [A](api/A/)\n- [B](api/B/)");
  await assert.rejects(h.task(sync));
  writeFileSync(index, "## api\n- [A](api/A/)\n  - [B](api/B/)");
  assert.equal((await h.cli(sync)).status, "active");
  const board = await h.tasks();
  assert.equal(board.adding, undefined);
  assert.deepEqual(board.bindings, {"api/B":["thread"]});
  await assert.rejects(h.operations.tasks_add({...input, requestId: randomUUID()}));
});

test("reusing an open task only binds the existing thread, even while busy", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  h.thread.status = "active";
  const request: AddRequest = { scope, project: "api", key: "A", title: "Test", mode: "existing",
    threadId: h.thread.id, requestId: randomUUID() };
  await assert.rejects(h.operations.tasks_add(request));
  await assert.rejects(h.operations.tasks_add({...request, key: "DEV-1"}));
  await h.operations.tasks_add({...request, version: tasks[0].version});
  assert.equal(h.tries.length, 0);
  assert.deepEqual((await h.tasks()).bindings, {"api/A":["thread"]});
});

for (const mode of ["child", "new"] as const) {
  test("spawn " + mode + " in the expected workspace and recover interrupted registration", async t => {
    const { h } = await taskFixture(t);
    const { scope } = await h.tasks();
    let calls = 0;
    Object.assign(h.threads, { spawn: async (request: Parameters<typeof h.threads.spawn>[0]) => {
      calls++;
      assert.equal(request.projectId, "project");
      assert.equal(request.parentThreadId, mode === "child" ? "thread" : undefined);
      assert.equal(request.providerId, mode === "child" ? h.thread.providerId : undefined);
      assert.deepEqual(request.environment, mode === "child" ? {type:"reuse",environmentId:"env"} :
        {type:"host",hostId:"local",workspace:{type:"unmanaged",path:h.config.companionRoot}});
      return {id:"spawned"};
    }});
    const request = {scope, project:"api", key:"B", title:"Task", mode, requestId: randomUUID(),
      ...(mode === "child" ? {threadId:h.thread.id} : {})};
    await assert.rejects(h.operations.tasks_add({...request, project:"elsewhere"}));
    await assert.rejects(h.operations.tasks_add({...request, scope:"old"}));
    if (mode === "child") await assert.rejects(h.operations.tasks_add({...request, threadId:"other"}));
    await h.operations.tasks_add(request);
    assert.equal(calls, 1);
    assert.equal((await h.tasks()).adding?.threadId, "spawned");
    await h.emit("thread.failed", { thread: { ...h.thread, id:"spawned" } });
    const data = await h.tasks();
    assert.equal(data.adding, undefined);
    assert.match(data.results[0], /не подтверждена/);
    assert.deepEqual(data.bindings, {});
  });
}

test("do not spawn twice after losing a response or block unrelated requests", async t => {
  const { h } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  const request: AddRequest = { scope, project: "api", key: "A", title: "Test", mode: "new",
    version: tasks[0].version, requestId: randomUUID() };
  let calls = 0;
  Object.assign(h.threads, { spawn: async () => {
    if (++calls === 1) throw Error("offline");
    return { id: "created" };
  } });
  await assert.rejects(h.operations.tasks_add({ ...request, version: "stale" }), /изменился/);
  await assert.rejects(h.operations.tasks_add(request), /offline/);
  await assert.rejects(h.operations.tasks_add(request), /Проверь треды/);
  assert.equal(calls, 1);
  assert.deepEqual((await h.tasks()).bindings, {});
  await h.operations.tasks_add({ ...request, requestId: randomUUID() });
  const board = await h.tasks();
  assert.equal(board.adding, undefined);
  assert.deepEqual(board.bindings, { "api/A": ["created"] });
});

test("registration rechecks the parent when the agent claims the job", async t => {
  const { h, file } = await taskFixture(t);
  const { scope, tasks } = await h.tasks();
  const { id, version } = tasks[0];
  await h.operations.tasks_add({ scope, project: "api", key: "B", title: "Child", mode: "existing",
    threadId: h.thread.id, parent: { id, version }, requestId: randomUUID() });
  writeFileSync(file, "# Changed parent");
  const part = h.tries[0].input.find(p => p.type === "text" && p.visibility === "agent-only");
  assert.ok(part?.type === "text");
  await assert.rejects(h.task({ action: "begin_add", jobId: part.text.split("\n")[0].split(" ")[1] }), /родительскую/);
  await h.emit("thread.failed");
  assert.equal((await h.tasks()).adding, undefined);
});
