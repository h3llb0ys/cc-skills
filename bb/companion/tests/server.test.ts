import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import plugin from "../server";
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
    board_action(args: { threadId: string; action: z.infer<typeof action> }): Promise<Board>;
    board_get(args: { keys: string[] }): Promise<Record<string, Board>>;
    rules_get(args: { keys: string[] }): Promise<Record<string, z.infer<typeof ruleStatus> | null>>;
  };
  let tool!: { execute(args: object, context: object): Promise<string | { isError: boolean }> };
  const invalidated: string[][] = [];
  let onSend: (() => void) | undefined;
  let onStoreJob: (() => void) | undefined;
  const api = {
    pluginId: "companion",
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
    agents: { registerTool: (item: typeof tool) => { tool = item; }, configure: (fn: typeof agentConfig) => { agentConfig = fn; } },
    onDispose: (hook: () => void) => { close = hook; },
    sdk: { threads: {
      get: async () => thread,
      list: async () => [thread],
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
    }},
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
    current: async () => (await operations.board_get({ keys: [thread.id] }))[thread.id],
    rules: async () => (await operations.rules_get({ keys: [thread.id] }))[thread.id],
    action: (input: z.infer<typeof action>) => operations.board_action({ threadId: thread.id, action: input }),
    result: (arg: object) => tool.execute({ proposals: [], appliedIds: [], phase: "finish", incomplete: false, ...arg },
      { threadId: thread.id, projectId: thread.projectId }),
  };
}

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
    assert.deepEqual(h.tools("project"), ["companion_checkpoint_result"]);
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
