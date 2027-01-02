import { op, builtIn } from "./routes";
import { describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { rerunDraft, catalog, configuredMode, card, missingParticipant, launchSchema, profileSchema, reportSchema, type Profile, type Run, type Report } from "./pipeline";
import { runner } from "./runner";
import { execute } from "./commands";
import type { CycleStore } from "./store";

const a = "a".repeat(64),
  b = "b".repeat(64);
const author = "thr_author",
  reviewer = "thr_reviewer",
  parent = "thr_parent";

const checkout = {
  path: "/work",
  branch: "feature/DEV-1",
  baseBranch: null,
  repository: "/repo",
  hostId: "host_a",
};

// A user-selected reviewer still goes through the shared queue, once.
const queuedRoute = configuredMode(profileSchema.parse({}), "cycle");
queuedRoute.stages[6] = {
  ...queuedRoute.stages[6], id: "x-review", role: "reviewer", prompt: "Check API",
};

function harness() {
  const skills = [
    { name: "superpowers:brainstorming", filePath: "/other/brainstorming/SKILL.md" },
    { name: "brainstorming", filePath: "/skills/brainstorming/SKILL.md" },
    { name: "writing-plans", filePath: "/skills/writing-plans/SKILL.md" },
  ];
  const listSkills = vi.fn(async () => ({ skills }));
  const values = new Map<string, unknown>();
  const working = new Set<string>();
  const noEnvironment = new Set<string>();
  const failed = new Set<string>();
  const providers = new Map<string, string>();
  const lookupErrors = new Map<string, number>();
  const queued = new Map<string, unknown[]>();
  const listQueue = vi.fn(async ({ threadId }: { threadId: string }) => queued.get(threadId) ?? []);
  const get = async ({ threadId }: { threadId: string }) => {
    const status = lookupErrors.get(threadId);
    if (status) throw Object.assign(new Error("lookup " + status), { status });
    return {
      id: threadId,
      status: failed.has(threadId) ? "error" : working.has(threadId) ? "active" : "idle",
      projectId: "proj_one",
      environmentId: noEnvironment.has(threadId) ? null : "env_one",
      queuedMessageCount: queued.get(threadId)?.length ?? 0,
      providerId: providers.get(threadId) ?? "acp-antigravity-cli",
    };
  };
  const send = vi.fn(async ({ threadId, mode }: { threadId: string; mode: string; input: { text: string }[] }) => {
    if (mode === "start") {
      working.add(threadId);
      failed.delete(threadId);
    }
    return { delivery: "sent", ok: true };
  });
  const spawn = vi.fn(async (_input: { pluginMetadata?: Record<string, unknown> }) => ({ id: "thr_child" }));
  const getPluginMetadata = vi.fn(async ({ threadId }: { threadId: string }) =>
    threadId === "thr_child" ? (spawn.mock.calls.at(-1)?.[0].pluginMetadata ?? {}) : {},
  );
  const clearContext = vi.fn(async (): Promise<{ ok: boolean; progress?: string }> => ({
    ok: true,
    progress: "complete",
  }));
  const files = new Map<string, string>();
  const readFile = vi.fn(async ({path}: {path: string}) => ({ sha256: files.get(path) }));
  const callRpc = vi.fn().mockResolvedValue(undefined);
  const bb = {
    storage: {
      kv: {
        get: async (key: string) => structuredClone(values.get(key)),
        delete: async (key: string) => values.delete(key),
        set: async (key: string, value: unknown) => values.set(key, structuredClone(value)),
        list: async (prefix: string) => [...values.keys()].filter((k) => k.startsWith(prefix)),
      },
    },
    sdk: {
      files: {read:readFile},
      plugins: { callRpc },
      environments: { get: async () => ({ hostId: "host_a" }) },
      threads: { send, spawn, clearContext, get, getPluginMetadata, queuedMessages: { list: listQueue } },
      skills: { list: listSkills },
    },
    rpc: { experimental_invalidate: () => {} },
  } as unknown as BbPluginApi;
  let engine = runner(bb);
  const state = (id?: string) => engine.read((rows) => structuredClone(rows.find((r) => !id || r.id === id)!));
  const start = (key = "X", who = author) =>
    engine.launch(launchSchema.parse({ key, goal: "API", reviewerThread: reviewer }), who);
  async function submit(r: Run, data: Partial<Report> = {}) {
    const role = r.pending!;
    const path = data.artifact ?? r.artifact;
    if (path && op(r.step) === "plan" && r.kind !== "review")
      files.set(path, data.revision ?? r.revision ?? a);
    return engine.report(role.actor!, {
      token: role.token,
      summary: "Checked",
      proof: "Test",
      rules: "rules/testing.md",
      ...(op(r.step) === "setup" && r.profile.companion ? { workCommit: "c".repeat(40) } : {}),
      ...(op(r.step) === "spec" ? { skillFile: "/skills/brainstorming/SKILL.md" } : {}),
      ...(op(r.step) === "plan"
        ? {
            skillFile: "/skills/writing-plans/SKILL.md",
            specRevision: role.document?.skill === "writing-plans" ? role.document.spec.revision : undefined,
          }
        : {}),
      revision: r.revision ?? a,
      before: r.revision,
      outcome: r.kind === "review" ? "lgtm" : "done",
      ...(op(r.step) === "0"
        ? {
            workspace: r.workspace ?? "/work",
            baseline: r.baseline ?? "main",
            planRevision: r.plan?.revision,
            specRevision: role.implementationSpec?.revision,
          }
        : {}),
      ...(["verify", "accept"].includes(op(r.step))
        ? { evidence: r.request.criteria.map((c) => c + " - unit test ok") }
        : {}),
      productionChanged: false,
      ...data,
    });
  }
  async function idle(id: string) {
    working.delete(id);
    await engine.idle(id);
  }
  async function next(data: Partial<Report> = {}, id?: string) {
    const r = await state(id);
    await submit(r, data);
    await idle(r.pending!.actor!);
    return state(id);
  }
  // Complete one logical step, including its explicit reviewer and resolution turns.
  async function nextStep(id?: string) {
    let r = await next({}, id);
    for (let round = 1; r.kind === "review"; round++) {
      expect(round).toBeLessThanOrEqual(3);
      await next({}, id);
      r = await next({}, id);
    }
    return r;
  }
  return {
    nextStep,
    readFile,
    get engine() {
      return engine;
    },
    reload() {
      engine = runner(bb);
    },
    state,
    start,
    startQueued: (key = "X", who = author, reviewerThread = reviewer) =>
      engine.launch(launchSchema.parse({ key, goal: "API", reviewerThread, route: queuedRoute }), who),
    submit,
    idle,
    next,
    send,
    prompt: () => send.mock.calls.at(-1)![0].input.map(i => i.text).join(""),
    legacy(id: string) {
      delete (values.get("run:" + id) as Run).promptOnly;
      engine = runner(bb);
    },
    values,
    skills,
    callRpc,
    listSkills,
    spawn,
    clearContext,
    working,
    noEnvironment,
    failed,
    providers,
    lookupErrors,
    queued,
    listQueue,
  };
}

describe("separate turns", () => {
  it("only accepts one matching receipt from the assigned thread and waits for idle", async () => {
    const h = harness();
    h.working.add(author);
    const r = await h.start();
    expect(h.send).not.toHaveBeenCalled();
    await h.idle(author);
    const running = await h.state();
    await expect(
      h.engine.report(parent, { token: running.pending!.token, summary: "bad", outcome: "done" }),
    ).rejects.toThrow();
    await expect(h.submit(running, { outcome: "lgtm" })).rejects.toThrow(/тип ответа/);
    await h.idle(author);
    expect((await h.state()).step).toBe("0");
    await h.submit(running);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(await h.submit(running)).toMatch(/уже/);
    const illegal = await execute(h.engine, {} as CycleStore, ["stage", "1", "done"], author);
    expect(illegal.exitCode).toBe(1);
    h.reload();
    await Promise.all([h.idle(author), h.idle(author)]);
    expect(await h.submit(running)).toMatch(/уже/);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect((await h.state()).step).toBe("1");
    expect((await h.start()).id).toBe(r.id);
    expect(h.send).toHaveBeenCalledTimes(2);
  });
  it("sends one visible prompt per step and finishes a cycle with short receipts only", async () => {
    const h = harness();
    const run = await h.engine.launch(launchSchema.parse({
      key: "SHORT", goal: "Review", criteria: ["criterion".repeat(40)], scope: "Local only",
    }), author);
    for (const [index, stage] of run.recipe!.stages.entries()) {
      const r = await h.state();
      const [visible, hidden] = h.send.mock.calls.at(-1)![0].input;
      expect(visible.text).toBe("SHORT · " + stage.title + "\n" + stage.prompt);
      expect(visible).not.toHaveProperty("visibility");
      expect(hidden).toMatchObject({ visibility: "agent-only" });
      expect(hidden.text).toContain(r.pending!.token);
      expect(hidden.text).toContain("Local only");
      expect(h.prompt()).not.toMatch(/managed.md|inventory.sh|revision.sh|pyramid.sh|productionChanged/);
      expect(hidden.text.includes("criterion")).toBe(index === 0 || stage.id === "6");
      if (index === 2) h.reload();
      await h.engine.report(author, { token: r.pending!.token, outcome: "done", summary: "OK" });
      await h.idle(author);
    }
    expect((await h.state()).step).toBe("done");
    expect(h.send).toHaveBeenCalledTimes(12);
  });

  it("honors refresh only when requested, pauses on failure and restores the brief on resume", async () => {
    const h = harness();
    await h.engine.save(profileSchema.parse({ refresh: ["review"], gates: { rules: "block" } }));
    const r = await h.start();
    expect(h.prompt()).not.toContain("Перечитай");
    await h.next();
    expect(h.prompt()).toContain("Перечитай");
    await h.engine.report(author, { token: (await h.state()).pending!.token, outcome: "failed", summary: "offline" });
    await h.idle(author);
    expect(await h.state()).toMatchObject({ paused: true, error: "offline", step: "1" });
    await h.engine.command({ id: r.id, action: "resume" }, author);
    expect(h.prompt()).toContain("Цель: API");
    expect(h.send).toHaveBeenCalledTimes(3);
  });

  it("sends the built-in code review to an explicitly selected thread after reload", async () => {
    const h = harness();
    await h.engine.launch(launchSchema.parse({ key: "X", goal: "review", reviewerThread: reviewer, startAt: "6", endAt: "6" }), author);
    expect(h.prompt()).not.toContain("до трёх раундов");
    h.reload();
    await expect(h.next()).rejects.toThrow(/workspace/);
    const r = await h.next({ workspace: "/work", baseline: "main" });
    expect(r.pending?.actor).toBe(reviewer);
    expect(h.prompt()).toContain("/work");
    expect(h.prompt()).toContain(a);
    await h.next();
    expect((await h.next()).round).toBe(2);
    await h.next();
    expect((await h.next()).step).toBe("done");
  });

  it("keeps the original queue and document prompts when editing a pre-recipe run", async () => {
    const h = harness();
    const r = await h.engine.launch(launchSchema.parse({ key: "T", goal: "fix", criteria: ["API"], mode: "task", authorThread: author, reviewerThread: reviewer }), parent);
    const stored = h.values.get("run:" + r.id) as Run;
    delete stored.recipe;
    delete stored.promptOnly;
    h.reload();
    const { recipe, updated } = await h.engine.route(r.id);
    expect(recipe.stages.find(s => s.id === "6")?.role).toBe("reviewer");
    await h.engine.command({ id: r.id, action: "edit", expected: updated, notes: "UTC", route: recipe }, parent);
    await h.next({workspace: "/work", baseline: "main"});
    await h.next();
    expect(h.prompt()).not.toContain("два последовательных раунда");
    expect((await h.next({ artifact: "/work/spec" })).pending?.actor).toBe(reviewer);
  });

  it("hands the complete review to the author once and runs three distinct test passes", async () => {
    const h = harness();
    await h.engine.launch(launchSchema.parse({ key: "X", goal: "API" }), author);
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      const current = await h.state();
      seen.push(current.step + "-" + current.kind);
      if (current.step === "6") {
        expect(current.pending?.actor).toBe(author);
        expect(h.prompt()).toContain("до трёх раундов");
        expect(h.prompt()).not.toContain("Не делегируй");
        await h.next({ revision: b });
      } else await h.next();
    }
    expect(seen).toEqual([
      "0-work",
      "1-work",
      "2-work",
      "3-work",
      "4-work",
      "5-work",
      "6-work",
      "7.1-work",
      "7.2-work",
      "7.3-work",
      "8-work",
      "9-work",
    ]);
    expect(h.clearContext).not.toHaveBeenCalled();
    expect((await h.state()).step).toBe("done");
    expect(h.send).toHaveBeenCalledTimes(12);
  });
  it("queues reviews across authors, rejects stale verdicts and only sends round 3 after a second fix", async () => {
    const h = harness();
    const first = await h.start(),
      second = await h.start("Y", "thr_two");
    // Simulate persisted 1.13 snapshots with the original automatic review stage.
    for (const id of [first.id, second.id]) {
      const stored = h.values.get("run:" + id) as Run;
      delete stored.promptOnly;
      stored.recipe!.stages[6].role = "reviewer";
    }
    h.reload();
    for (const id of [first.id, second.id]) for (let i = 0; i < 7; i++) await h.next({}, id);
    expect((await h.state(second.id)).pending).toBeUndefined();
    await expect(h.submit(await h.state(first.id), { revision: b })).rejects.toThrow(/Редакция/);
    await h.next({}, first.id);
    expect((await h.state(second.id)).pending?.actor).toBe(reviewer);
    await h.next({}, first.id);
    await h.next({}, second.id);
    await h.next({ outcome: "changes" }, first.id);
    await h.next({ revision: b }, first.id);
    expect(await h.state(first.id)).toMatchObject({ kind: "review", round: 3, revision: b });
    await h.next({}, first.id);
    await h.next({ revision: a }, first.id);
    expect(await h.state(first.id)).toMatchObject({ step: "7.1" });
  });
  it("keeps pyramid repeats for legacy snapshots", async () => {
    const h = harness();
    h.legacy((await h.start()).id);
    await expect(h.submit(await h.state(), { proof: undefined })).rejects.toThrow(/доказательств/);
    for (let i = 0; i < 10; i++) await h.nextStep();
    expect(h.prompt()).toContain("managed.md");
    expect((await h.next({ productionChanged: true, revision: b })).step).toBe("7.1");
    await expect(h.next({ before: a })).rejects.toThrow(/редакцию/);
  });
  it("keeps a completed stage on pause, only dispatching on resume", async () => {
    const h = harness();
    const r = await h.start();
    await h.engine.command({ id: r.id, action: "pause" });
    expect(await h.next()).toMatchObject({ paused: true, step: "1" });
    expect(h.send).toHaveBeenCalledTimes(1);
    await h.engine.command({ id: r.id, action: "resume" });
    expect(h.send).toHaveBeenCalledTimes(2);
  });
  it("does not resend after loss of send acknowledgement or reload", async () => {
    const h = harness();
    h.send.mockRejectedValueOnce(new Error("lost"));
    const r = await h.start();
    h.reload();
    await h.idle(author);
    expect((await h.state()).error).toMatch(/lost/);
    expect(h.send).toHaveBeenCalledTimes(1);
    await expect(h.engine.command({ id: r.id, action: "resume" })).rejects.toThrow(/retry/);
    await h.engine.command({ id: r.id, action: "retry", value: "checked history" });
    expect(h.send).toHaveBeenCalledTimes(2);
    await expect(h.submit(r)).rejects.toThrow();
  });
});

describe("task profile", () => {
  const setup = launchSchema.parse({
    mode: "task",
    key: "TASK-1",
    goal: "fix",
    criteria: ["one"],
    authorThread: author,
  });
  const ready = { workspace: "/work", baseline: "main" };

  it("requests a separate local Work commit only during Companion setup and keeps its receipt", async () => {
    const h = harness();
    await h.engine.save(profileSchema.parse({ companion: "/canonical" }));
    await h.engine.launch(setup, parent);
    expect(h.prompt()).toContain("/canonical");
    expect(h.prompt()).toContain("scripts/companion_git.py");
    expect(h.prompt()).toContain("bash scripts/verify-companion.sh --work");
    expect(h.prompt()).toContain("Work/TASKS.md");
    expect(h.prompt()).not.toContain("Запрещены staging, commit");
    h.reload();
    await expect(h.next({ ...ready, workCommit: undefined })).rejects.toThrow(/workCommit/);
    await expect(h.next({ ...ready, workSkip: "busy" })).rejects.toThrow(/workSkip/);
    const r = await h.next(ready);
    expect(r.history[0].report.workCommit).toBe("c".repeat(40));
    expect(r.step).toBe("research");
    expect(h.prompt()).toContain("Запрещены staging, commit");
    await expect(h.next({ workCommit: a })).rejects.toThrow(/setup/);
    const status = await execute(h.engine, {} as CycleStore, ["status", r.id], parent);
    expect(JSON.parse(status.stdout!).workCommit).toBe("c".repeat(40));
    const calls = h.send.mock.calls.length;
    expect((await h.engine.launch(setup, parent)).id).toBe(r.id);
    expect(h.send).toHaveBeenCalledTimes(calls);
  });

  it("records an explicit ban or conflict without stopping independent work", async () => {
    const h = harness();
    await h.engine.launch({ ...setup, companion: "/canonical", scope: "Без коммитов даже в Companion" }, parent);
    expect(h.prompt()).toContain("Без коммитов даже в Companion");
    const r = await h.next({ ...ready, workCommit: undefined, workSkip: "Запрет пользователя" });
    expect(r.step).toBe("research");
    expect(r.history[0].warning).toContain("Запрет пользователя");
  });

  it("preserves old assignments and leaves setup without Companion free of Git writes", async () => {
    const h = harness();
    await h.engine.save(profileSchema.parse({ companion: "/canonical" }));
    const r = await h.engine.launch({ ...setup, companion: "" }, parent);
    expect(h.prompt()).not.toContain("companion_git.py");
    expect(h.prompt()).toContain("Запрещены staging, commit");
    const snapshot = h.values.get("run:" + r.id) as Run;
    snapshot.profile.companion = "/canonical";
    h.reload();
    expect((await h.next({ ...ready, workCommit: undefined })).step).toBe("research");
  });

  it("does not grant a Work commit in code-only mode even with a Companion profile", async () => {
    const h = harness();
    await h.engine.save(profileSchema.parse({ companion: "/canonical" }));
    await h.start();
    expect(h.prompt()).not.toContain("companion_git.py");
    expect(h.prompt()).toContain("Запрещены staging, commit");
    expect((await h.next()).step).toBe("1");
  });

  it("accepts only a full Git object ID for a Work commit", () => {
    const result = { token: "task", outcome: "done", summary: "ok" };
    for (const workCommit of ["abc1234", "z".repeat(40), "HEAD"]) {
      expect(reportSchema.safeParse({ ...result, workCommit }).success).toBe(false);
    }
    for (const workCommit of [a, "a".repeat(40)]) {
      expect(reportSchema.safeParse({ ...result, workCommit }).success).toBe(true);
    }
  });

  it("requires a real approval after independent reviews and stops on the last chosen artifact", async () => {
    const h = harness();
    h.callRpc.mockResolvedValue({ [author]: checkout });
    const begin = await h.engine.launch(
      launchSchema.parse({
        worktree: checkout,
        key: "T",
        mode: "task",
        criteria: ["one"],
        goal: "fix",
        authorThread: author,
        reviewerThread: reviewer,
      }),
      parent,
    );
    await h.next({ workspace: "/work", baseline: "main" });
    await h.next({ revision: undefined });
    for (const kind of ["spec", "plan"]) {
      expect((await h.state()).step).toBe(kind);
      await h.next({ artifact: "/work/" + kind });
      await h.next({ outcome: "changes" });
      await h.next({ revision: b });
      await h.next();
      await h.next();
    }
    expect(await h.state()).toMatchObject({ step: "approval", revision: b });
    await h.next();
    // The two review rounds of each document share a context within this task.
    expect(h.clearContext).toHaveBeenCalledOnce();
    const approve = { id: begin.id, action: "approve", value: "User #42", revision: b } as const;
    await expect(h.engine.command({ ...approve, revision: a })).rejects.toThrow();
    await expect(h.engine.command(approve, author)).rejects.toThrow();
    h.callRpc.mockResolvedValue({ [author]: { ...checkout, branch: "other" } });
    await h.engine.command(approve, parent);
    expect(await h.state()).toMatchObject({ paused: true, error: expect.stringContaining("изменились") });
    expect((await h.state()).pending).toBeUndefined();
    h.callRpc.mockResolvedValue({ [author]: checkout });
    await h.engine.command({ id: begin.id, action: "resume" }, parent);
    expect(await h.state()).toMatchObject({ step: "0", approval: "User #42" });
    for (let i = 0; i < 14; i++) {
      let { step, pending } = await h.state();
      if (step === "6") {
        await h.nextStep();
        continue;
      }
      if (step === "accept") {
        expect(pending?.actor).toBe(parent);
        expect(h.prompt()).toContain("Критерии: one");
        expect(h.prompt()).toContain("Verified the diff");
        expect(h.prompt()).not.toContain("переключи тред");
        await h.engine.report(parent, { token: pending!.token, outcome: "blocked", summary: "offline" });
        await h.idle(parent);
        await h.engine.command({ id: begin.id, action: "resume" }, parent);
        pending = (await h.state()).pending;
        expect(h.prompt()).toContain("Verified the diff");
      }
      await h.engine.report(pending!.actor!, {
        token: pending!.token,
        outcome: "done",
        summary: step === "verify" ? "Verified the diff" : "OK",
        ...(step === "0" && { planRevision: b, specRevision: b }),
      });
      await h.idle(pending!.actor!);
    }
    expect((await h.state()).step).toBe("done");
  });
  it("requires an explicit author, reuses active work and honors research-only", async () => {
    const h = harness();
    const req = launchSchema.parse({ key: "X", goal: "read", criteria: ["a"], mode: "task", stop: "research" });
    await expect(h.engine.launch(req, parent)).rejects.toThrow();
    await h.engine.save(profileSchema.parse({ author: { model: "from-profile" } }));
    const create = { ...req, authorThread: "new", author: { model: "override" } };
    await Promise.all([h.engine.launch(create, parent), h.engine.launch(create, parent)]);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(h.spawn).toHaveBeenCalledWith(
      expect.objectContaining({ model: "override", parentNotifications: "stuck" }),
    );
    await h.next({ workspace: "/work", baseline: "abc" });
    expect((await h.next()).step).toBe("done");
  });
});

describe("durable tasks", () => {
  async function task(stop: "local" | "research" = "local", profile?: Profile) {
    const h = harness();
    if (profile) await h.engine.save(profile);
    const run = await h.engine.launch(
      launchSchema.parse({
        key: "Task",
        mode: "task",
        stop,
        criteria: ["one"],
        goal: "fix",
        authorThread: author,
        reviewerThread: reviewer,
        companion: "/home/companion",
        approved: "User #1",
        approvedRevision: a,
      }),
      parent,
    );
    await h.next({ workspace: "/work", baseline: "main" });
    return { h, id: run.id };
  }

  async function reviewedPlan(revision = a) {
    const { h } = await task();
    await h.next();
    for (const step of ["spec", "plan"]) {
      await h.next({ artifact: "/work/" + step, revision });
      for (let i = 0; i < 4; i++) await h.next();
    }
    return h;
  }

  it("requires the stage skill for authors, reviewers and fixes even without rule refresh", async () => {
    const profile = profileSchema.parse({ refresh: [], gates: { rules: "off" }, rounds: 1 });
    const { h } = await task("local", profile);
    await h.next();
    for (const [step, skill] of [["spec", "brainstorming"], ["plan", "writing-plans"]]) {
      for (const kind of ["work", "review", "resolve"]) {
        expect(await h.state()).toMatchObject({ step, kind });
        expect(h.prompt()).toContain(skill + "/SKILL.md");
        expect(h.prompt()).toContain("skillFile");
        if (kind === "review") expect(h.prompt()).toContain("только чтение");
        const artifact = "/work/" + step;
        await expect(h.next({ artifact, skillFile: undefined })).rejects.toThrow(skill);
        await expect(h.next({ artifact, skillFile: "/other-" + skill + "/SKILL.md" })).rejects.toThrow(skill);
        if (step === "plan") {
          expect(h.prompt()).toContain("/work/spec");
          expect(h.prompt()).toContain(b);
          expect(h.prompt()).toContain("specRevision");
          await expect(h.next({ artifact, specRevision: a })).rejects.toThrow(/спецификации/);
          await expect(h.next({ artifact, specRevision: undefined })).rejects.toThrow(/спецификации/);
        }
        await h.next({
          artifact: kind === "work" ? artifact : undefined,
          rules: undefined,
          ...(kind === "resolve" ? { revision: b } : {}),
        });
      }
    }
    expect(await h.state()).toMatchObject({ step: "approval" });
  });

  it("can report a missing skill without claiming to have used it", async () => {
    const { h } = await task();
    await h.next();
    const r = await h.next({ outcome: "blocked", summary: "missing skill", skillFile: undefined });
    expect(r).toMatchObject({ paused: true, step: "spec", error: "missing skill" });
  });

  it("uses the author's exact skill across reviews and fixes, even after reloading", async () => {
    const { h } = await task();
    await h.next();
    expect(h.listSkills).toHaveBeenCalledWith({ projectId: "proj_one", environmentId: "env_one" });
    const wrong = { skillFile: "/other/brainstorming/SKILL.md", artifact: "/work/spec" };
    for (const kind of ["work", "review", "resolve"]) {
      expect((await h.state()).kind).toBe(kind);
      expect(h.prompt()).toContain("/skills/brainstorming/SKILL.md");
      await expect(h.next(wrong)).rejects.toThrow(/skillFile/);
      h.reload();
      await h.next({ artifact: "/work/spec" });
    }
    expect(h.listSkills).toHaveBeenCalledOnce();
  });

  it("stops before dispatch if BB has no skill and looks it up again on resume", async () => {
    const { h, id } = await task();
    h.skills.length = 0;
    const count = h.send.mock.calls.length;
    expect(await h.next()).toMatchObject({ paused: true, step: "spec", error: expect.stringContaining("brainstorming") });
    expect(h.send).toHaveBeenCalledTimes(count);
    h.skills.push({ name: "superpowers:brainstorming", filePath: "/other/brainstorming/SKILL.md" });
    await h.engine.command({ id, action: "resume" });
    expect(h.prompt()).toContain("/other/brainstorming/SKILL.md");
  });

  it("accepts a legacy assignment after reload and enforces the skill on the next turn", async () => {
    const { h, id } = await task();
    await h.next();
    const snapshot = h.values.get("run:" + id) as Run;
    delete snapshot.pending!.document;
    delete snapshot.pending!.skillFile;
    h.reload();
    await h.next({ artifact: "/work/spec", skillFile: undefined });
    await expect(h.next({ skillFile: undefined })).rejects.toThrow(/brainstorming/);
  });

  it("preserves the path contract of a document assignment sent by 1.4.0", async () => {
    const { h, id } = await task();
    await h.next();
    const snapshot = h.values.get("run:" + id) as Run;
    delete snapshot.pending!.skillFile;
    h.reload();
    await expect(h.next({ artifact: "/work/spec", skillFile: undefined })).rejects.toThrow(/brainstorming/);
    await h.next({ artifact: "/work/spec", skillFile: "/other/brainstorming/SKILL.md" });
    expect(h.prompt()).toContain("/other/brainstorming/SKILL.md");
  });

  it("uses the replacement spec after stale, a repeat and a new approval", async () => {
    const h = await reviewedPlan();
    const { id } = await h.next({ outcome: "stale", specRevision: b });
    await h.engine.command({ id, action: "repeat", step: "spec", value: "changed scope" });
    await h.next({ artifact: "/work/new-spec", revision: a });
    for (let i = 0; i < 3; i++) await h.next();
    await h.next({ revision: b });
    expect(h.prompt()).toContain("/work/new-spec = " + b);
    await expect(h.next({ artifact: "/work/plan", specRevision: a })).rejects.toThrow(/спецификации/);
    await h.next({ artifact: "/work/plan", revision: b });
    for (let i = 0; i < 4; i++) await h.next();
    await h.next();
    h.reload();
    await h.engine.command({ id, action: "approve", revision: b, value: "new approval" });
    expect(h.prompt()).toContain("/work/new-spec = " + b);
    await expect(h.next({ specRevision: a })).rejects.toThrow(/спецификации/);
    expect((await h.next()).step).toBe("1");
  });

  it("only carries approval across the exact plan hash and asks the author to verify it", async () => {
    const h = await reviewedPlan();
    const r = await h.state();
    expect(r).toMatchObject({ step: "0", approval: "User #1", plan: { path: "/work/plan", revision: a } });
    await expect(h.submit(r, { planRevision: b })).rejects.toThrow(/плана/);
    expect(h.prompt()).toContain("/work/spec = " + a);
    await expect(h.submit(r, { specRevision: b })).rejects.toThrow(/спецификации/);
    await expect(h.submit(r, { specRevision: undefined })).rejects.toThrow(/спецификации/);
    await h.next();
    expect((await h.state()).step).toBe("1");
  });

  it("withdraws approval on repeat and checks the new plan digest", async () => {
    const h = await reviewedPlan();
    const { id } = await h.next({ outcome: "stale" });
    const restart = await h.engine.command({ id, action: "repeat", step: "plan", value: "changed plan" });
    expect(restart.approval).toBeUndefined();
    expect(restart.plan).toBeUndefined();
    await h.next({ artifact: "/work/plan", revision: b });
    for (let i = 0; i < 4; i++) await h.next();
    expect(await h.state()).toMatchObject({ step: "approval", revision: b });
  });

  it("needs one result per criterion, even if the previous checks were green", async () => {
    const h = await reviewedPlan();
    h.legacy((await h.state()).id);
    for (let i = 0; i < 12; i++) await h.nextStep();
    expect((await h.state()).step).toBe("verify");
    await expect(h.next({ evidence: [] })).rejects.toThrow(/каждого критерия/);
    await h.next();
    await expect(h.next({ evidence: undefined })).rejects.toThrow(/каждого критерия/);
    await h.next();
    expect((await h.state()).step).toBe("done");
  });

  it("does not ping twice or redo a completed milestone when an open question is answered", async () => {
    const { h, id } = await task("research");
    await expect(h.next({ outcome: "blocked", question: "Which?" })).rejects.toThrow(/независимую/);
    await h.next({ question: "Which?", blocked: "contract", independent: "storage" });
    expect(await h.state()).toMatchObject({ paused: true, issue: { question: "Which?" } });
    await expect(h.engine.command({ id, action: "resume" })).rejects.toThrow(/вопрос/);
    const calls = h.send.mock.calls.length;
    await h.engine.command({ id, action: "answer", value: "user answered" }, parent);
    await h.idle(author);
    expect((await h.state()).step).toBe("done");
    expect(h.send).toHaveBeenCalledTimes(calls);
  });

  it("keeps the original approval from applying to a different plan", async () => {
    const h = await reviewedPlan(b);
    expect(await h.state()).toMatchObject({ step: "approval", revision: b });
  });

  it("restores long evidence from storage and accepts the current token exactly once", async () => {
    const h = harness();
    const r = await h.start();
    for (let i = 0; i < 32; i++) {
      await h.next({ summary: "д".repeat(1300), proof: "т".repeat(1700), outcome: "blocked" });
      await h.engine.command({ action: "resume", id: r.id });
    }
    h.reload();
    const before = await h.state();
    expect(before.history).toHaveLength(32);
    expect(before.history[0].report.summary).toHaveLength(1300);
    await h.next();
    h.reload();
    expect((await h.state()).history).toHaveLength(33);
    expect(await h.submit(before)).toMatch(/уже/);
  });
});

describe("recovery and control", () => {
  it("requires a deliberate repeat on stale, rejects the obsolete receipt and applies a role override", async () => {
    const h = harness();
    const r = await h.start();
    const stage = await h.next();
    await h.next({ outcome: "stale", summary: "rebase" });
    await expect(h.engine.command({ id: r.id, action: "resume" })).rejects.toThrow(/устарела/);
    await h.engine.command({
      id: r.id,
      action: "override",
      forRole: "author",
      role: { model: "target", reasoningLevel: "high" },
    });
    await h.engine.command({ id: r.id, action: "repeat", step: "0", value: "rechecked" });
    expect(h.send).toHaveBeenLastCalledWith(expect.objectContaining({ model: "target", reasoningLevel: "high" }));
    expect(await h.submit(stage)).toMatch(/уже/);
    expect((await h.state()).pending?.report).toBeUndefined();
  });

  it("stops future turns and does not let a late idle or report resume them", async () => {
    const h = harness();
    const r = await h.start();
    await h.engine.command({ id: r.id, action: "finish", value: "cancelled" });
    expect((await h.state()).answers).toContain("Остановка — cancelled");
    await h.idle(author);
    await expect(h.submit(r)).rejects.toThrow(/устаревший/);
    expect(h.send).toHaveBeenCalledOnce();
  });

  it("requires a completed context reset before sending review material", async () => {
    const h = harness();
    await h.startQueued();
    h.clearContext.mockResolvedValueOnce({ ok: true, progress: "in-progress" });
    for (let i = 0; i < 7; i++) await h.next();
    expect(await h.state()).toMatchObject({
      paused: true,
      kind: "review",
      error: expect.stringMatching(/контекста/),
    });
    expect(h.send).toHaveBeenCalledTimes(7);
  });

  it("recovers from an archived reviewer with an explicitly chosen replacement", async () => {
    const h = harness();
    const r = await h.startQueued();
    for (let i = 0; i < 7; i++) await h.next();
    const review = await h.state();
    await h.engine.fail(reviewer, "gone", true);
    await h.engine.command({ id: r.id, action: "reviewer", value: "thr_other" });
    await h.engine.command({ id: r.id, action: "resume" });
    await expect(h.submit(review)).rejects.toThrow();
    expect((await h.state()).pending?.actor).toBe("thr_other");
  });

  it("blocks loss of manual pause and prevents taking over an active author", async () => {
    const h = harness();
    const r = await h.start();
    await h.engine.command({ id: r.id, action: "pause" });
    await h.next({ question: "Which?", blocked: "x", independent: "y" });
    await h.engine.command({ id: r.id, action: "answer", value: "A" });
    expect((await h.state()).paused).toBe(true);
    await h.start("Other", "thr_other");
    await expect(h.engine.command({ id: r.id, action: "transfer", value: "thr_other" })).rejects.toThrow(/занят/);
    await h.engine.command({ id: r.id, action: "transfer", value: parent });
    expect((await h.state(r.id)).coordinator).toBe(parent);
  });
});

it("reuses the dedicated reviewer across tasks and clears on a task switch even for documents", async () => {
  const h = harness();
  const request = (key: string, authorThread: string) =>
    launchSchema.parse({
      key,
      authorThread,
      mode: "task",
      stop: "spec",
      goal: "analysis",
      criteria: ["case"],
      reviewer: { model: "gemini-from-chat", reasoningLevel: "high" },
    });
  const first = await h.engine.launch(request("one", author), parent);
  const second = await h.engine.launch(request("two", "thr_second"), parent);
  for (const id of [first.id, second.id]) {
    await h.next({ workspace: "/work", baseline: "main" }, id);
    await h.next({}, id);
    await h.next({ artifact: "/work/document" }, id);
  }
  expect(h.spawn).toHaveBeenCalledOnce();
  expect(h.spawn).toHaveBeenCalledWith(
    expect.objectContaining({
      model: "gemini-from-chat",
      reasoningLevel: "high",
      providerId: "acp-antigravity-cli",
      parentNotifications: "off",
    }),
  );
  expect((await h.state(second.id)).pending).toBeUndefined();
  await h.next({ outcome: "changes", summary: "look here" }, first.id);
  expect(h.clearContext).toHaveBeenCalledOnce();
  expect((await h.state(second.id)).pending?.actor).toBe("thr_child");
  expect(h.send).toHaveBeenCalledWith(
    expect.objectContaining({
      threadId: author,
      input: [expect.objectContaining({ text: expect.stringContaining("look here") })],
    }),
  );
  expect(h.send).not.toHaveBeenCalledWith(expect.objectContaining({ threadId: parent }));
});

it("rereads only the selected phases and honors strict and warning gates", async () => {
  const h = harness();
  await h.engine.save(profileSchema.parse({ refresh: ["review"], gates: { rules: "block", proof: "warn" } }));
  h.legacy((await h.start()).id);
  await h.next({ rules: undefined, proof: undefined });
  expect((await h.state()).warning).toContain("доказательств");
  await expect(h.engine.command({ id: (await h.state()).id, action: "assist" })).rejects.toThrow(/Нет сбоя/);
  await expect(h.next({ rules: undefined })).rejects.toThrow(/правилах/);
  await h.next();
  expect((await h.state()).step).toBe("2");
  expect((await h.state()).warning).toBeUndefined();
});

it("settles a late final receipt once after a failed turn, reload and missed idle", async () => {
  const h = harness();
  const r = await h.engine.launch(launchSchema.parse({ key: "X", goal: "API", endAt: "0" }), author);
  await h.engine.fail(author);
  await h.idle(author);
  expect((await h.state()).paused).toBe(true);
  h.working.add(author);
  await h.submit(r);
  h.reload();
  await h.engine.recover();
  expect((await h.state()).step).toBe("0");
  h.working.clear();
  await Promise.all([h.engine.retryWaiting(), h.engine.idle(author)]);
  const done = await h.state();
  expect(done).toMatchObject({ step: "done", paused: false });
  expect(done.error).toBeUndefined();
  expect(done.history).toHaveLength(1);
  expect(h.send).toHaveBeenCalledOnce();
});

it("respects a coordinator pause while settling a late receipt", async () => {
  const h = harness();
  const r = await h.start();
  await h.engine.command({ id: r.id, action: "pause" });
  await h.engine.fail(author);
  await h.submit(r);
  await h.idle(author);
  expect(await h.state()).toMatchObject({ step: "1", paused: true, heldBy: "coordinator" });
  expect(h.send).toHaveBeenCalledOnce();
});

it("keeps the blocker from a late report instead of the earlier turn error", async () => {
  const h = harness();
  const r = await h.start();
  await h.engine.fail(author);
  await h.submit(r, { outcome: "blocked", summary: "Missing input" });
  await h.idle(author);
  expect(await h.state()).toMatchObject({ step: "0", paused: true, error: "Missing input" });
  expect(h.send).toHaveBeenCalledOnce();
});

it("does not settle a reported turn that subsequently failed without reconciliation", async () => {
  const h = harness();
  const r = await h.start();
  await h.submit(r);
  await h.engine.fail(author);
  expect(await h.submit(r)).toBe("Отчёт уже принят.");
  await h.idle(author);
  expect((await h.state()).step).toBe("0");
  expect(h.send).toHaveBeenCalledOnce();
  await h.engine.command({ id: r.id, action: "resume" });
  expect((await h.state()).step).toBe("1");
  expect(h.send).toHaveBeenCalledTimes(2);
});

describe("handoffs", () => {
  const question = { question: "Which field?", blocked: "contract", independent: "storage" };
  it("does not deliver the same question twice or reopen it after a concurrent answer", async () => {
    const h = harness();
    const run = await h.engine.launch(
      launchSchema.parse({
        mode: "task",
        key: "T",
        goal: "implementation",
        criteria: ["field"],
        authorThread: author,
      }),
      parent,
    );
    await h.next({ ...question, workspace: "/work", baseline: "main" });
    await h.next(question);
    await h.engine.command({ id: run.id, action: "answer", value: "status" }, parent);
    const after = await h.next({ ...question, artifact: "/work/spec" });
    expect(h.send.mock.calls.filter(([msg]) => msg.threadId === parent)).toHaveLength(1);
    expect(after.issue).toBeUndefined();
  });

  it("dispatches the next waiting request when the active reviewer is archived", async () => {
    const h = harness();
    const first = await h.startQueued();
    const second = await h.engine.launch(
      launchSchema.parse({ key: "Y", goal: "code", reviewerThread: "thr_other", route: queuedRoute }),
      "thr_two",
    );
    for (const id of [first.id, second.id]) for (let i = 0; i < 7; i++) await h.next({}, id);
    await h.engine.fail(reviewer, "gone", true);
    expect((await h.state(second.id)).pending?.actor).toBe("thr_other");
    expect((await h.state(first.id)).paused).toBe(true);
  });

  it("checks the reviewer's initial snapshot even when the final hash matches", async () => {
    const h = harness();
    await h.startQueued();
    for (let i = 0; i < 7; i++) await h.next();
    await expect(h.next({ before: b, revision: a })).rejects.toThrow(/редакцию/);
  });

  it("does not let an author restart a run paused by its coordinator", async () => {
    const h = harness();
    const { id } = await h.engine.launch(
      launchSchema.parse({ key: "T", goal: "work", authorThread: author }),
      parent,
    );
    await h.engine.command({ id, action: "pause" }, parent);
    await h.next();
    await expect(h.engine.command({ id, action: "resume" }, author)).rejects.toThrow(/координатор/);
    expect((await h.state()).paused).toBe(true);
  });

  it("does not deliver another assignment to a thread with an outstanding receipt", async () => {
    const h = harness();
    const first = await h.start();
    await h.idle(author);
    const other = await h.engine.launch(
      launchSchema.parse({
        key: "T",
        mode: "task",
        goal: "test",
        authorThread: "thr_two",
        reviewerThread: reviewer,
        criteria: ["c"],
        approvedRevision: a,
        approved: "yes",
      }),
      author,
    );
    const next = (data: Partial<Report> = {}) => h.next(data, other.id);
    await next({ workspace: "/work", baseline: "main" });
    await next();
    for (const step of ["spec", "plan"]) {
      await next({ artifact: "/work/" + step });
      for (let i = 0; i < 4; i++) await next();
    }
    for (let i = 0; i < 13; i++) await h.nextStep(other.id);
    expect((await h.state(other.id)).step).toBe("accept");
    expect((await h.state(other.id)).pending).toBeUndefined();
    await h.engine.command({ id: first.id, action: "finish" });
    expect((await h.state(other.id)).pending?.actor).toBe(author);
  });
});

it("waits for a fresh final report after a product question and preserves a coordinator pause", async () => {
  const h = harness();
  const { id } = await h.start();
  for (let i = 0; i < 11; i++) await h.nextStep();
  await h.engine.command({ id, action: "pause" });
  await h.next({ question: "Include fixtures?", blocked: "scope", independent: "verification" });
  await h.engine.command({ id, action: "answer", value: "yes" });
  expect(await h.state()).toMatchObject({ paused: true, step: "9" });
  await h.engine.command({ id, action: "resume" });
  expect((await h.state()).pending?.actor).toBe(author);
  expect((await h.next()).step).toBe("done");
});

it("clears reviewer context again if another turn won the race to review a document", async () => {
  const h = harness();
  await h.engine.launch(launchSchema.parse({
    key: "X", goal: "API", mode: "task", criteria: ["API"], authorThread: author, reviewerThread: reviewer,
  }), parent);
  await h.next({ workspace: "/work", baseline: "main" });
  await h.next();
  h.send.mockRejectedValueOnce(new Error("HTTP 409: Thread is already active"));
  expect((await h.next({ artifact: "/work/spec" })).waitingForThread).toBe(true);
  await h.idle(reviewer);
  expect(h.clearContext).toHaveBeenCalledTimes(2);
  expect((await h.state()).pending?.actor).toBe(reviewer);
});

it("recovers a reported turn when idle is lost without redispatching the next turn", async () => {
  const h = harness();
  const r = await h.start();
  await h.submit(r);
  h.lookupErrors.set(author, 503);
  await h.engine.retryWaiting();
  expect((await h.state()).paused).toBe(false);
  h.lookupErrors.clear();
  await h.engine.retryWaiting();
  expect(h.send).toHaveBeenCalledOnce();
  h.working.clear();
  await h.engine.retryWaiting();
  await h.engine.retryWaiting();
  expect(h.send).toHaveBeenCalledTimes(2);
  expect((await h.state()).step).not.toBe(r.step);
});

it("waits if the reviewer becomes busy during context reset", async () => {
  const h = harness();
  await h.startQueued();
  h.clearContext.mockRejectedValueOnce(new Error("HTTP 409: Thread is already active"));
  for (let i = 0; i < 7; i++) await h.next();
  expect(await h.state()).toMatchObject({ waitingForThread: true, paused: false });
  await h.idle(reviewer);
  expect(h.clearContext).toHaveBeenCalledTimes(2);
  expect((await h.state()).pending?.actor).toBe(reviewer);
  expect(h.send.mock.calls.filter(([msg]) => msg.threadId === reviewer)).toHaveLength(1);
});

it("does not reserve the review slot if clearing context fails before delivery", async () => {
  const h = harness();
  await h.startQueued();
  h.clearContext.mockRejectedValueOnce(new Error("provider unavailable"));
  for (let i = 0; i < 7; i++) await h.next();
  const run = await h.state();
  expect(run.pending).toBeUndefined();
  expect(run.paused).toBe(true);
  await h.engine.command({ id: run.id, action: "resume" });
  expect((await h.state()).pending?.actor).toBe(reviewer);
  expect(h.send.mock.calls.filter(([msg]) => msg.threadId === reviewer)).toHaveLength(1);
});

it("can resume a spawn that never started because the environment was unavailable", async () => {
  const h = harness();
  h.noEnvironment.add(parent);
  const started = await h.engine.launch(
    launchSchema.parse({ key: "T", mode: "task", criteria: ["case"], goal: "research", authorThread: "new" }),
    parent,
  );
  expect(started.pending).toBeUndefined();
  expect(started.paused).toBe(true);
  expect(h.spawn).not.toHaveBeenCalled();
  h.noEnvironment.clear();
  await h.engine.command({ id: started.id, action: "resume" });
  expect(h.spawn).toHaveBeenCalledOnce();
  expect((await h.state()).pending?.actor).toBe("thr_child");
});

it("releases a failed review slot without automatically accepting a saved verdict", async () => {
  const h = harness();
  const first = await h.startQueued();
  const other = await h.engine.launch(
    launchSchema.parse({ key: "Y", goal: "code", reviewerThread: "thr_other", route: queuedRoute }),
    "thr_two",
  );
  for (const id of [first.id, other.id]) for (let i = 0; i < 7; i++) await h.next({}, id);
  const review = await h.state(first.id);
  await h.submit(review);
  h.failed.add(reviewer);
  await h.engine.fail(reviewer, "failed");
  h.reload();
  expect(await h.state(first.id)).toMatchObject({
    paused: true,
    kind: "review",
    pending: { report: { outcome: "lgtm" } },
  });
  expect((await h.state(other.id)).pending?.actor).toBe("thr_other");
  await h.engine.command({ id: first.id, action: "resume" });
  const recovered = await h.state(first.id);
  expect(recovered).toMatchObject({ kind: "resolve", pending: { actor: author } });
  expect(await h.submit(review)).toMatch(/уже/);
  expect(recovered.history.filter((h) => h.kind === "review")).toHaveLength(1);
});

const draft = { state: "waiting", waitingOn: { kind: "plugin", pluginId: "drafts", reason: "Draft" } };

it("retries a rejected start once after reload even with concurrent idle and fallback checks", async () => {
  const h = harness();
  h.working.add(author);
  h.queued.set(author, [draft]);
  const r = await h.start();
  expect(card(r).waitingForThread).toBe(true);
  await h.engine.command({ id: r.id, action: "override", role: { model: "once" } });
  h.send.mockRejectedValueOnce(new Error("HTTP 409: Thread is already active"));
  await h.idle(author);
  const waiting = await h.state();
  expect(waiting).toMatchObject({ waitingForThread: true, paused: false, nextRole: { model: "once" } });
  expect(waiting.pending).toBeUndefined();
  expect(waiting.error).toBeUndefined();
  h.reload();
  h.working.add(author);
  await h.engine.recover();
  expect(h.send).toHaveBeenCalledOnce();
  h.working.clear();
  await Promise.all([h.engine.retryWaiting(), h.engine.idle(author), h.engine.retryWaiting()]);
  expect(h.send).toHaveBeenCalledTimes(2);
  expect(h.send.mock.calls[1][0]).toMatchObject({ threadId: author, model: "once" });
  const sent = await h.state();
  expect(sent.waitingForThread).toBeUndefined();
  expect(sent.nextRole).toBeUndefined();
  expect(sent.pending?.actor).toBe(author);
  expect((await h.next()).step).not.toBe(r.step);
  expect(h.send).toHaveBeenCalledTimes(3);
  expect(h.queued.get(author)).toEqual([draft]);
});

it.each(["pause", "finish"] as const)("respects %s while waiting for an active thread", async (action) => {
  const h = harness();
  h.send.mockRejectedValueOnce(Object.assign(new Error("Thread is already active"), { status: 409 }));
  const r = await h.start();
  expect(r.waitingForThread).toBe(true);
  await h.engine.command({ id: r.id, action });
  await h.engine.retryWaiting();
  await h.idle(author);
  expect(h.send).toHaveBeenCalledOnce();
});

it.each(["HTTP 409: Other conflict", "lost acknowledgement"])("never retries uncertain delivery or other errors (%s)", async (message) => {
  const h = harness();
  h.send.mockRejectedValueOnce(new Error(message));
  const r = await h.start();
  expect(card(r)).toMatchObject({ paused: true, error: message, pending: { actor: author, sendFailed: true } });
  await expect(h.engine.command({ id: r.id, action: "retry", value: "checked", expected: r.updated - 1 }))
    .rejects.toThrow("изменилось");
  await h.engine.retryWaiting();
  await h.idle(author);
  expect(h.send).toHaveBeenCalledOnce();
});

it("inspects after two minutes, keeps the wait across reload and never double-sends on recheck", async () => {
  const h = harness();
  const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
  try {
    h.working.add(author);
    const r = await h.start();
    expect(r.wait).toMatchObject({ since: 10000, reason: "Автор работает", queued: false });
    h.reload();
    clock.mockReturnValue(129999);
    await h.engine.retryWaiting();
    expect(h.listQueue).not.toHaveBeenCalled();
    clock.mockReturnValue(130000);
    await h.engine.retryWaiting();
    expect(h.listQueue).toHaveBeenCalledOnce();
    expect((await h.state()).updated).toBe(r.updated);
    h.working.clear();
    h.queued.set(author, [{ state: "waiting", waitingOn: { kind: "plugin", pluginId: "other" } }]);
    await h.engine.retryWaiting();
    const waiting = await h.state();
    expect(waiting.wait?.since).toBe(10000);
    expect(waiting.wait?.reason).toContain("other");
    expect(waiting.wait?.queued).toBe(true);
    const cmd = { id: r.id, action: "recheck", expected: waiting.updated } as const;
    h.queued.clear();
    const sent = await h.engine.command(cmd);
    expect(sent.wait).toBeUndefined();
    await expect(h.engine.command(cmd)).rejects.toThrow("изменилось");
    await h.engine.retryWaiting();
    expect(h.send).toHaveBeenCalledOnce();
  } finally {
    clock.mockRestore();
  }
});

it("keeps checking a conflicting empty counter until the actual queue is clear", async () => {
  const h = harness();
  h.working.add(author);
  const r = await h.start();
  h.working.clear();
  h.listQueue.mockResolvedValue([{ state: "queued" }]);
  await h.engine.command({ id: r.id, action: "recheck", expected: r.updated });
  await h.engine.retryWaiting();
  expect(h.send).not.toHaveBeenCalled();
  h.listQueue.mockResolvedValue([]);
  await h.engine.retryWaiting();
  expect(h.send).toHaveBeenCalledOnce();
});

it("runs past future scheduled messages but waits once a message is due", async () => {
  const h = harness();
  const now = vi.spyOn(Date, "now").mockReturnValue(10000);
  try {
    const scheduled = (sendAt: number) => ({ state: "scheduled", waitingOn: { kind: "time" }, sendAt });
    h.queued.set(author, [scheduled(20000), scheduled(30000)]);
    await h.start();
    expect(h.send).toHaveBeenCalledOnce();
    h.queued.set(author, [draft, scheduled(20000), scheduled(30000)]);
    await h.next();
    expect(h.send).toHaveBeenCalledTimes(2);
    now.mockReturnValue(20000);
    expect((await h.next()).waitingForThread).toBe(true);
    now.mockReturnValue(20001);
    await h.engine.retryWaiting();
    expect(h.send).toHaveBeenCalledTimes(2);
    h.queued.set(author, [draft, scheduled(30000)]);
    await h.engine.retryWaiting();
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(h.queued.get(author)).toEqual([draft, scheduled(30000)]);
  } finally {
    now.mockRestore();
  }
});

it("delivers successive steps once while Drafts keeps an unsent message", async () => {
  const h = harness();
  await h.start();
  expect(h.listQueue).not.toHaveBeenCalled();
  h.queued.set(author, [draft]);
  const second = await h.next();
  expect(second.pending?.actor).toBe(author);
  await h.engine.recover();
  expect(h.send).toHaveBeenCalledTimes(2);
  const third = await h.next();
  expect(third.pending?.actor).toBe(author);
  expect(third.pending?.token).not.toBe(second.pending?.token);
  expect(h.send).toHaveBeenCalledTimes(3);
  expect(h.queued.get(author)).toEqual([draft]);
});

it.each([
  { state: "waiting", waitingOn: null },
  { state: "waiting", waitingOn: { kind: "plugin", pluginId: "other", reason: "Draft" } },
  { state: "waiting", waitingOn: { kind: "time" } },
  { ...draft, state: "sending" },
])("waits for non-draft queue entries alongside Drafts (%j)", async (row) => {
  const h = harness();
  h.queued.set(author, [draft, row]);
  await h.start();
  expect(h.send).not.toHaveBeenCalled();
  h.queued.set(author, [draft]);
  await h.idle(author);
  expect(h.send).toHaveBeenCalledOnce();
});

it("retries an unreadable or incomplete queue without pausing or sending", async () => {
  const h = harness();
  h.queued.set(author, [draft, draft]);
  h.listQueue.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([draft]);
  await h.start();
  await h.idle(author);
  expect(h.send).not.toHaveBeenCalled();
  await h.idle(author);
  expect(h.send).toHaveBeenCalledOnce();
});

it("retries a failed turn only after reconciliation and respects queued messages", async () => {
  const h = harness();
  const r = await h.start();
  h.failed.add(author);
  await h.engine.fail(author, "failed");
  h.queued.set(author, [{ state: "waiting", waitingOn: null }]);
  await h.engine.command({ id: r.id, action: "retry", value: "no report, checked history" });
  expect(h.send).toHaveBeenCalledOnce();
  h.queued.clear();
  await h.idle("thr_other");
  expect(h.send).toHaveBeenCalledTimes(2);
  expect((await h.state()).pending?.token).not.toBe(r.pending!.token);
  await expect(h.submit(r)).rejects.toThrow();
});

it("recovers lost idle and queued work after a restart without duplicating live or unconfirmed turns", async () => {
  const h = harness();
  const r = await h.start();
  await h.submit(r);
  h.working.add("thr_two");
  await h.start("Y", "thr_two");
  h.reload();
  await h.engine.recover();
  expect(h.send).toHaveBeenCalledOnce();
  h.working.clear();
  h.reload();
  await h.engine.recover();
  expect((await h.state(r.id)).step).toBe("1");
  expect(h.send).toHaveBeenCalledTimes(3);
  h.working.clear();
  h.reload();
  await Promise.all([h.engine.recover(), h.idle(author)]);
  expect((await h.state(r.id)).warning).toMatch(/Нет отчёта/);
  expect(h.send).toHaveBeenCalledTimes(3);
});

it("checks existing participants before launch, dropping defaults for a different provider", async () => {
  const h = harness();
  await h.engine.save(
    profileSchema.parse({ reviewer: { providerId: "gemini", model: "g", reasoningLevel: "high" } }),
  );
  h.providers.set(reviewer, "codex");
  const req = { key: "X", goal: "code", reviewerThread: reviewer };
  await expect(
    h.engine.launch(launchSchema.parse({ ...req, reviewer: { providerId: "gemini" } }), author),
  ).rejects.toThrow(/провайдер/);
  expect(h.send).not.toHaveBeenCalled();
  await h.startQueued();
  h.clearContext.mockResolvedValueOnce({ ok: true });
  for (let i = 0; i < 7; i++) await h.next();
  expect((await h.state()).pending?.actor).toBe(reviewer);
  const last = h.send.mock.calls.at(-1)![0];
  expect(last).not.toHaveProperty("model");
  expect(last).not.toHaveProperty("reasoningLevel");
});

it("checks the agreed file and hash in code-only mode via CLI", async () => {
  const h = harness();
  const cli = (...args: string[]) => execute(h.engine, {} as CycleStore, args, author, "proj_one");
  const req = { mode: "cycle", key: "test", goal: "code", approvedRevision: a, approved: "User #1" };
  expect((await cli("run", JSON.stringify(req))).exitCode).toBe(1);
  const result = await cli("run", JSON.stringify({ ...req, sources: ["/work/plan"] }));
  expect(result.exitCode).toBe(0);
  expect(h.prompt()).toContain("/work/plan = " + a);
  const { id, pending } = await h.state();
  const report = {
    token: pending!.token,
    outcome: "done",
    summary: "ok",
    proof: "ok",
    workspace: "/work",
    baseline: "main",
    revision: b,
  };
  expect((await cli("report", JSON.stringify({ ...report, planRevision: b }))).exitCode).toBe(1);
  expect((await cli("report", JSON.stringify({ ...report, planRevision: a }))).exitCode).toBe(0);
  await cli("control", JSON.stringify({ id, action: "pause" }));
  await h.idle(author);
  expect(await h.state()).toMatchObject({ step: "1", paused: true });
  expect((await cli("help")).stdout).toContain("mr-cycle report");
  expect(JSON.parse((await cli("profile")).stdout!).mode).toBe("cycle");
});

it("replaces a deleted cached reviewer but never spawns on a transient lookup failure", async () => {
  const h = harness();
  const queue = async (key: string) => {
    const r = await h.engine.launch(launchSchema.parse({ key, goal: "code", reviewer: {providerId: "acp-antigravity-cli"}, route: queuedRoute }), author);
    for (let i = 0; i < 6; i++) await h.next({}, r.id);
    return r.id;
  };
  const id = await queue("first");
  await h.next();
  await h.engine.command({ id, action: "finish" });
  const next = await queue("second");
  h.lookupErrors.set("thr_child", 503);
  expect((await h.next({}, next)).error).toMatch(/lookup 503/);
  expect(h.spawn).toHaveBeenCalledOnce();
  h.lookupErrors.set("thr_child", 404);
  h.spawn.mockResolvedValueOnce({ id: "thr_new" });
  await h.engine.command({ id: next, action: "resume" });
  expect((await h.state(next)).pending?.actor).toBe("thr_new");
  expect(h.spawn).toHaveBeenCalledTimes(2);
});

it("cannot reopen a run whose reviewer is now writing code", async () => {
  const h = harness();
  const r = await h.start();
  for (let i = 0; i < 12; i++) await h.nextStep();
  await h.engine.launch(launchSchema.parse({ key: "Y", goal: "code", reviewerThread: "thr_other" }), reviewer);
  await expect(h.engine.command({ id: r.id, action: "repeat", step: "0", value: "again" })).rejects.toThrow(
    /участника/,
  );
});

describe("delivery reconciliation", () => {
  it("releases the queue after an ambiguous send, keeping the original actor reserved", async () => {
    const h = harness();
    const first = await h.startQueued();
    const second = await h.engine.launch(
      launchSchema.parse({ key: "Y", goal: "code", reviewerThread: "thr_other", route: queuedRoute }),
      "thr_two",
    );
    for (let i = 0; i < 6; i++) await h.next({}, first.id);
    h.send.mockRejectedValueOnce(new Error("lost"));
    const failed = await h.next({}, first.id);
    expect(failed.pending?.actor).toBe(reviewer);
    for (let i = 0; i < 7; i++) await h.next({}, second.id);
    expect((await h.state(second.id)).pending?.actor).toBe("thr_other");
    await h.submit(failed);
    await h.engine.command({ id: first.id, action: "resume" });
    expect((await h.state(first.id)).kind).toBe("resolve");
  });

  it("adopts only the matching child after losing a spawn acknowledgement without sending twice", async () => {
    const h = harness();
    h.spawn.mockRejectedValueOnce(new Error("lost"));
    const r = await h.engine.launch(launchSchema.parse({ key: "X", goal: "code", authorThread: "new" }), parent);
    h.reload();
    await h.engine.recover();
    await expect(h.engine.command({ id: r.id, action: "reviewer", value: reviewer })).rejects.toThrow();
    await expect(h.engine.command({ id: r.id, action: "author", value: "thr_other" })).rejects.toThrow();
    const attached = await h.engine.command({ id: r.id, action: "author", value: "thr_child" });
    expect(attached.pending).toEqual({ actor: "thr_child", token: r.pending!.token, startedAt:r.pending!.startedAt, missingReport: true });
    expect(h.spawn).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled();
    await h.next();
    expect((await h.state()).step).toBe("1");
  });

  it.each(["resume", "recover"])("permits replacing a deleted actor after a lost event via %s", async (path) => {
    const h = harness();
    const first = await h.start();
    h.lookupErrors.set(author, 404);
    if (path === "recover") {
      h.reload();
      await h.engine.recover();
    } else await h.engine.command({ id: first.id, action: "resume" });
    expect((await h.state()).pending).toBeUndefined();
    await h.engine.command({ id: first.id, action: "author", value: "thr_other" });
    await h.engine.command({ id: first.id, action: "resume" });
    expect((await h.state()).pending?.actor).toBe("thr_other");
    await expect(h.submit(first)).rejects.toThrow();
  });

  it("keeps a failed child paused when its spawn acknowledgement was lost, releasing the review queue", async () => {
    const h = harness();
    const { id } = await h.engine.launch(launchSchema.parse({ key: "X", goal: "code", reviewer: {providerId: "acp-antigravity-cli"}, route: queuedRoute }), author);
    for (let i = 0; i < 6; i++) await h.next();
    h.spawn.mockRejectedValueOnce(new Error("lost"));
    const lost = await h.next();
    h.failed.add("thr_child");
    await h.engine.fail("thr_child", "failed");
    const attached = await h.engine.command({ id, action: "reviewer", value: "thr_child" });
    expect(attached).toMatchObject({
      paused: true,
      error: expect.stringMatching(/Ошибка/),
      pending: { token: lost.pending!.token, actor: "thr_child" },
    });
    h.reload();
    await h.engine.recover();
    expect((await h.state(id)).paused).toBe(true);
    const other = await h.startQueued("Y", "thr_two");
    for (let i = 0; i < 7; i++) await h.next({}, other.id);
    expect((await h.state(other.id)).pending?.actor).toBe(reviewer);
    expect(h.spawn).toHaveBeenCalledOnce();
  });

  it("distinguishes a new preflight failure from a stale revision already handled by repeat", async () => {
    const h = harness();
    const { id } = await h.start();
    await h.next({ outcome: "stale", summary: "rebase" });
    h.reload();
    await expect(h.engine.command({ id, action: "resume" })).rejects.toThrow(/устарела/);
    h.lookupErrors.set(author, 503);
    const failed = await h.engine.command({ id, action: "repeat", step: "0", value: "new base" });
    expect(failed.error).toMatch(/503/);
    h.lookupErrors.clear();
    h.reload();
    await h.engine.command({ id, action: "resume" });
    expect((await h.state()).pending?.actor).toBe(author);
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("isolates failed lookups when recovering multiple pending runs", async () => {
    const h = harness();
    const broken = await h.start();
    const ready = await h.start("Y", "thr_two");
    await h.submit(ready);
    h.working.clear();
    h.lookupErrors.set(author, 503);
    h.reload();
    await h.engine.recover();
    expect(await h.state(broken.id)).toMatchObject({ paused: true, pending: { token: broken.pending!.token } });
    expect((await h.state(ready.id)).step).toBe("1");
    expect(h.send).toHaveBeenCalledTimes(3);
  });

  it("records the context switch and consumes a single-turn override before sending", async () => {
    const h = harness();
    async function spec(key: string, authorThread: string) {
      const { id } = await h.engine.launch(
        launchSchema.parse({
          mode: "task",
          key,
          goal: "work",
          criteria: ["case"],
          authorThread,
          reviewerThread: reviewer,
        }),
        parent,
      );
      await h.next({ workspace: "/work", baseline: "main" }, id);
      await h.next({}, id);
      return id;
    }
    const first = await spec("X", author);
    const second = await spec("Y", "thr_two");
    await h.next({ artifact: "/work/specX" }, first);
    await h.next({}, first);
    await h.engine.command({ id: second, action: "override", role: { model: "once" } });
    h.send.mockRejectedValueOnce(new Error("lost"));
    const lost = await h.next({ artifact: "/work/specY" }, second);
    expect(h.send).toHaveBeenLastCalledWith(expect.objectContaining({ model: "once" }));
    h.reload();
    await h.submit(lost);
    await h.engine.command({ id: second, action: "resume" });
    expect(h.send.mock.calls.at(-1)![0]).not.toHaveProperty("model");
    await h.next({}, first);
    expect(h.clearContext).toHaveBeenCalledTimes(3);
  });
});

describe("coordinator controls", () => {
  async function milestone(stop: "plan" | "research" | "spec" = "research") {
    const h = harness();
    const { id } = await h.engine.launch(
      launchSchema.parse({
        mode: "task",
        stop,
        key: "A",
        criteria: ["A"],
        goal: "fix",
        authorThread: author,
        reviewerThread: reviewer,
      }),
      parent,
    );
    await h.next({ workspace: "/work", baseline: "main" });
    await h.next();
    for (const step of ["spec", "plan"]) {
      if ((await h.state()).step === "done") break;
      await h.next({ artifact: "/work/" + step });
      for (let i = 0; i < 4; i++) await h.next();
    }
    return { h, id };
  }

  it.each(["approve", "continue"] as const)("checks the live plan before %s and leaves stale plans pending", async action => {
    const h = harness();
    const { id } = await h.engine.launch(launchSchema.parse({
      mode: "task", startAt: "spec", stop: action === "approve" ? "local" : "plan",
      key: "T", goal: "fix", criteria: ["API"], authorThread: author,
    }), parent);
    await h.next({ artifact: "/work/spec" });
    await h.next({ artifact: "/work/plan" });
    if (action === "approve") await h.next();
    const saved = structuredClone(h.values.get("run:" + id));
    const command = { id, action, revision: a, stop: "local" as const, value: "OK" };
    const sends = h.send.mock.calls.length;
    h.readFile.mockResolvedValueOnce({ sha256: b });
    await expect(h.engine.command(command, parent)).rejects.toThrow(/изменился/);
    expect(h.readFile).toHaveBeenCalledWith({ path: "/work/plan", hostId: "host_a" });
    h.readFile.mockRejectedValueOnce(new Error("offline"));
    await expect(h.engine.command(command, parent)).rejects.toThrow();
    expect(h.values.get("run:" + id)).toEqual(saved);
    expect((await h.state()).approval).toBeUndefined();
    expect(h.send).toHaveBeenCalledTimes(sends);
    expect((await h.engine.command(command, parent)).step).toBe("0");
  });

  it("extends a milestone once, keeping the original author, reviewer, approvals and receipts across reloads", async () => {
    const { h, id } = await milestone();
    const extend = { id, action: "continue", stop: "plan", value: "user: до плана" } as const;
    await expect(h.engine.command(extend, author)).rejects.toThrow(/координатор/);
    await expect(h.engine.command({ ...extend, stop: "research" }, parent)).rejects.toThrow();
    h.values.set("hidden-group:" + parent, JSON.stringify([id]));
    const r = await h.engine.command(extend, parent);
    expect(h.values.has("hidden-group:" + parent)).toBe(false);
    expect(r).toMatchObject({ id, step: "spec", author, reviewer, workspace: "/work", profile: { stop: "plan" } });
    expect(r.history).toHaveLength(2);
    await expect(h.engine.command(extend, parent)).rejects.toThrow();
    for (const step of ["spec", "plan"]) {
      await h.next({ artifact: "/work/" + step });
      for (let i = 0; i < 4; i++) await h.next();
    }
    h.reload();
    expect((await h.state()).step).toBe("done");
    const startCode = { ...extend, stop: "local", value: "user: ok, реализуй" } as const;
    await expect(h.engine.command(startCode, parent)).rejects.toThrow(/плана/);
    await expect(h.engine.command({ ...startCode, revision: b }, parent)).rejects.toThrow(/плана/);
    const code = await h.engine.command({ ...startCode, revision: a }, parent);
    expect(code).toMatchObject({
      id,
      step: "0",
      approval: startCode.value,
      plan: { path: "/work/plan", revision: a },
      pending: { actor: author },
    });
    await expect(h.next({ planRevision: b })).rejects.toThrow(/плана/);
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it("continues after spec through plan review and still requires approval before code", async () => {
    const { h, id } = await milestone("spec");
    h.reload();
    await h.engine.command({ id, action: "continue", stop: "local", value: "go" }, parent);
    expect(h.prompt()).toContain("writing-plans/SKILL.md");
    await expect(h.next({ artifact: "/work/spec" })).rejects.toThrow(/разных файлах/);
    await expect(h.next({ artifact: "/work/./spec" })).rejects.toThrow(/путь/);
    await expect(h.next({ artifact: "/work/plan", specRevision: b })).rejects.toThrow(/спецификации/);
    await h.next({ artifact: "/work/plan" });
    for (let i = 0; i < 4; i++) await h.next();
    expect((await h.state()).pending?.actor).toBe(parent);
    await h.next();
    expect(await h.state()).toMatchObject({ step: "approval" });
    expect((await h.state()).pending).toBeUndefined();
  });

  it("refuses to reopen work with a busy author or a completed code cycle", async () => {
    const { h, id } = await milestone("plan");
    const other = await h.start("B");
    await expect(
      h.engine.command({ id, action: "continue", stop: "local", value: "ok", revision: a }, parent),
    ).rejects.toThrow(/активный/);
    for (let i = 0; i < 12; i++) await h.nextStep(other.id);
    await expect(
      h.engine.command({ id: other.id, action: "continue", stop: "local", value: "ok" }),
    ).rejects.toThrow();
  });

  it("requests one coordinator investigation across clicks and reload, without resending the assignment", async () => {
    const h = harness();
    const r = await h.engine.launch(launchSchema.parse({ key: "T", goal: "code", authorThread: author }), parent);
    const input = { id: r.id, action: "assist" } as const;
    await expect(h.engine.command(input)).rejects.toThrow();
    await h.engine.fail(author, "lost");
    await expect(h.engine.command(input, author)).rejects.toThrow(/координатор/);
    await Promise.all([h.engine.command(input), h.engine.command(input)]);
    h.reload();
    await h.engine.command(input);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ threadId: parent, mode: "queue-if-active" }),
    );
    expect(await h.state()).toMatchObject({
      assistance: "sent",
      paused: true,
      pending: { token: r.pending!.token },
    });
    await h.idle(author);
    await h.engine.command({ id: r.id, action: "retry", value: "verified" }, parent);
    expect((await h.state()).assistance).toBeFalsy();
  });
  it("keeps an uncertain assistance delivery across reload without retrying", async () => {
    const h = harness();
    const r = await h.engine.launch(launchSchema.parse({ key: "T", goal: "code", authorThread: author }), parent);
    await h.engine.fail(author, "lost");
    h.send.mockRejectedValueOnce(new Error("lost acknowledgement"));
    const input = { id: r.id, action: "assist" } as const;
    await h.engine.command(input);
    h.reload();
    await h.engine.command(input);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(await h.state()).toMatchObject({
      assistance: "uncertain",
      paused: true,
      pending: { token: r.pending!.token },
    });
  });
});

describe("named modes in Task Pipeline", () => {
  const task = {
    id: "x-check",
    title: "Проверка",
    role: "author",
    prompt: "Прочитай границы.",
    refresh: false,
  } as const;
  const review = {
    ...task,
    id: "x-review",
    title: "Независимо",
    role: "reviewer",
    prompt: "Сверь контракт и даты.",
  } as const;
  const finish = { ...task, id: "x-last", role: "coordinator", prompt: "Подведи итог." } as const;
  const recipe = { id: "x-case", base: "custom" as const, name: "Даты", stages: [task, review, finish] };
  const cfg = { ...profileSchema.parse({}), presets: [recipe], defaultId: recipe.id };
  const request = launchSchema.parse({
    key: "Demo",
    goal: "Дата",
    authorThread: author,
    reviewerThread: reviewer,
  });
  const link = { id: "x-link", include: recipe.id };
  const outer = { ...recipe, id: "x-outer", name: "Сборка", stages: [link] };
  it("keeps a custom result linked to its creator after approval and reload", async () => {
    const h = harness();
    const gated = { ...recipe, stages: [{ ...finish, requireApproval: true }] };
    await h.engine.save({ ...cfg, presets: [gated] });
    await h.engine.launch({ ...request, reviewerThread: undefined }, parent);
    const waiting = await h.next({ artifact: "/result.md", revision: a });
    h.readFile.mockResolvedValueOnce({ sha256: a });
    await h.engine.command({ id: waiting.id, action: "approve", receipt: 1, value: "OK" }, parent);
    h.reload();
    const done = card(await h.state());
    expect(done.links).toContain("/result.md");
    expect(done.documentThreads?.["/result.md"]).toBe(parent);
  });
  it("keeps nested decisions across reloads and rejects the previous result after rework", async () => {
    const h = harness();
    const gated = { ...recipe, stages: [{ ...task, requireApproval: true }] };
    await h.engine.save({ ...cfg, presets: [gated, outer], defaultId: outer.id });
    const { id } = await h.engine.launch({ ...request, reviewerThread: undefined }, parent);
    const first = await h.next({ revision: undefined });
    expect(first.pending).toBeUndefined();
    expect(first.decision?.receipt).toBe(1);
    const approve = { id, action: "approve", receipt: 1, value: "OK" } as const;
    h.reload();
    await h.engine.idle(author);
    expect(h.send.mock.calls.filter(([m]) => m.mode === "start")).toHaveLength(1);
    await h.engine.command({ id, action: "repeat", step: first.step, value: "Исправь дату" }, parent);
    expect(h.prompt()).toContain("Исправь дату");
    const second = await h.next({ revision: undefined });
    expect(second.decision?.receipt).toBe(2);
    await expect(h.engine.command(approve, parent)).rejects.toThrow();
    await expect(h.engine.command({ ...approve, receipt: 2 }, author)).rejects.toThrow();
    expect((await h.engine.command({ ...approve, receipt: 2 }, parent)).step).toBe("done");
  });
  it("runs extra checks between planning and presentation without losing the plan digest", async () => {
    const h = harness();
    const route = configuredMode(profileSchema.parse({}), "task");
    route.stages.splice(4, 0, { ...task, requireApproval: true });
    const { id } = await h.engine.launch({ ...request, mode: "task", route, startAt: "spec",
      criteria: ["API"], reviewerThread: undefined }, parent);
    await h.next({ artifact: "/spec" });
    await h.next({ artifact: "/plan", revision: b });
    const checked = await h.next({revision: undefined});
    expect(checked.decision?.plan).toBe(false);
    const approve = { id, action: "approve", value: "OK", receipt: checked.decision!.receipt } as const;
    const review = await h.engine.command(approve, parent);
    expect(review.step).toBe("approval");
    expect(review.revision).toBe(b);
    const presented = await h.next();
    await expect(h.engine.command(approve, parent)).rejects.toThrow();
    const rework = await h.engine.command({
      id, action: "repeat", step: "plan", expected: presented.updated, value: "Уточни срок",
    }, parent);
    expect(rework.approval).toBeUndefined();
    expect(rework.decision).toBeUndefined();
    expect(h.prompt()).toContain("Уточни срок");
    await h.next({ artifact: "/plan", revision: a });
    const check = await h.next({revision: undefined});
    await h.engine.command({ ...approve, receipt: check.decision!.receipt }, parent);
    const final = await h.next();
    expect(final.decision?.file?.revision).toBe(a);
    await expect(h.engine.command({ ...approve, receipt: presented.decision!.receipt }, parent)).rejects.toThrow();
    expect((await h.engine.command({ ...approve, receipt: final.decision!.receipt }, parent)).step).toBe("0");
  });
  it("restores the unapproved plan when repeating an earlier nested preflight", async () => {
    const h = harness();
    const mode = { ...outer, stages: [{ ...link, include: "task" }, { id: "x-next", include: "task" }] };
    const [spec, plan, approval] = builtIn("task", cfg.refresh).stages.slice(2, 5);
    await h.engine.save({ ...cfg, presets: [mode], defaultId: mode.id,
      overrides: { task: [spec, plan, task, approval, finish] } });
    const run = await h.engine.launch({ ...request, reviewerThread: undefined, criteria: ["API"] }, parent);
    for (const revision of [a, b]) {
      await h.next({ artifact: "/spec" + revision, revision });
      await h.next({ artifact: "/plan" + revision, revision });
      await h.next();
      const waiting = await h.next();
      await h.engine.command({ id: run.id, action: "approve", value: "ok", receipt: waiting.decision!.receipt }, parent);
      await h.next({ planRevision: revision, specRevision: revision });
    }
    h.reload();
    const step = run.recipe!.stages[2].id;
    const repeated = await h.engine.command({ id: run.id, action: "repeat", step, value: "again" }, parent);
    expect(repeated.plan?.revision).toBe(a);
    expect(repeated.approval).toBeUndefined();
    expect(h.prompt()).toContain("Не меняй код");
    expect(h.prompt()).toContain("/plan" + a);
    await h.next();
    expect((await h.next()).decision?.file?.revision).toBe(a);
  });

  it("checks the result file and never treats a stage decision as permission for code", async () => {
    const h = harness();
    const route = configuredMode(profileSchema.parse({}), "task");
    route.stages.find(s => s.id === "spec")!.requireApproval = true;
    route.stages.find(s => s.id === "plan")!.requireApproval = true;
    route.stages = route.stages.filter(s => s.id !== "approval");
    const { id } = await h.engine.launch({ ...request, mode: "task", route, startAt: "spec",
      criteria: ["API"], reviewerThread: undefined }, parent);
    const spec = await h.next({ artifact: "/spec" });
    const approve = { id, action: "approve", receipt: spec.decision!.receipt, value: "OK" } as const;
    h.readFile.mockResolvedValueOnce({ sha256: b });
    await expect(h.engine.command(approve, parent)).rejects.toThrow(/изменился/);
    h.readFile.mockResolvedValueOnce({ sha256: a });
    const next = await h.engine.command(approve, parent);
    expect(next.step).toBe("plan");
    expect(next.approval).toBeUndefined();
    const plan = await h.next({ artifact: "/plan" });
    expect(plan.pending).toBeUndefined();
    expect(plan.decision?.plan).toBe(true);
    h.reload();
    const code = await h.engine.command({ ...approve, receipt: plan.decision!.receipt }, parent);
    expect(code.step).toBe("0");
    expect(h.prompt()).toContain("/spec");
    expect(h.prompt()).toContain("/plan");
  });
  it("shares the same editable pyramid through MR Cycle and Task Pipeline", async () => {
    const h = harness();
    const before = await h.engine.profile();
    const [cycle, full] = catalog(before);
    expect(full.stages.filter(s => "include" in s)).toEqual([expect.objectContaining({ include: "cycle" })]);
    expect(cycle.stages.filter(s => "include" in s)).toEqual([expect.objectContaining({ include: "pyramid" })]);
    const active = await h.start();
    const saved = await h.engine.save({ ...before, defaultId:"pyramid", overrides:{ pyramid:[task,finish] } });
    h.reload();
    const updated = await h.engine.profile();
    const code = configuredMode(updated,"cycle").stages;
    const all = configuredMode(updated,"task").stages;
    expect(all.map(s => s.prompt)).toEqual([
      ...builtIn("task",saved.refresh).stages.slice(0,5).map(s => s.prompt),
      ...code.map(s => s.prompt), ...builtIn("task",saved.refresh).stages.slice(-2).map(s => s.prompt),
    ]);
    for (const stages of [code,all]) {
      expect(stages.filter(s=>s.prompt === task.prompt)).toHaveLength(1);
      expect(stages.some(s=>s.id.startsWith("7."))).toBe(false);
    }
    expect(all.find(s=>s.prompt === task.prompt)?.trail).toBe("Task Pipeline 6/8 › MR Cycle 8/10 › Пирамида тестирования 1/2");
    expect((await h.engine.route(active.id)).recipe).toEqual(active.recipe);
    expect((await h.start("P","thr_two")).recipe!.stages).toEqual([task,finish]);
  });
  it("resets the previous checkout on a nested cycle repeat after rebase", async () => {
    const h = harness();
    await h.engine.save({ ...cfg, presets: [{ ...outer, stages: [{ ...link, include: "cycle" }] }], defaultId: outer.id });
    const r = await h.engine.launch({ ...request, reviewerThread: undefined }, parent);
    await h.next({ workspace: "/old", baseline: a });
    await h.next({ outcome: "stale" });
    await h.engine.command({ id: r.id, action: "repeat", step: r.step, value: "rebase" }, parent);
    expect((await h.next({ workspace: "/new", baseline: b })).baseline).toBe(b);
  });
  it("resolves nested links for each new run, keeping repeats, roles, pauses and the running snapshot", async () => {
    const h = harness();
    const twice = { ...outer, stages: [link, { ...link, id: "x-again" }] };
    const root = { ...outer, id: "x-root", name: "Релиз", stages: [{ ...link, include: twice.id }] };
    const saved = await h.engine.save({ ...cfg, presets: [recipe, twice, root] });
    const steps = configuredMode(saved, root.id).stages;
    expect(steps.map(s => s.role)).toEqual(["author","reviewer","coordinator","author","reviewer","coordinator"]);
    expect(new Set(steps.map(s => s.id)).size).toBe(6);
    const run = await h.engine.launch({ ...request, modeId: root.id, breakpoints: [steps[1].id] }, parent);
    expect(h.prompt()).toContain(task.prompt);
    await h.engine.save({ ...saved, presets: [{ ...recipe, name: "Обновлено", stages: [finish] }, twice, root] });
    h.reload();
    expect((await h.engine.route(run.id)).recipe.stages).toEqual(steps);
    expect((await h.next()).atBreakpoint).toBe(true);
    expect(configuredMode(await h.engine.profile(), root.id).stages.map(s => s.prompt)).toEqual([finish.prompt, finish.prompt]);
  });
  it("keeps a saved 1.16 cycle linking back to the formerly flat task usable",async () => {
    const h = harness();
    const cycle = builtIn("cycle", cfg.refresh).stages;
    const nested = {...outer, stages:[{...link,include:"task"}]};
    h.values.set("profile",{...cfg, presets:[nested], defaultId:undefined, overrides:{
      cycle:[cycle[0],{...link,include:nested.id},cycle.at(-1)!]
    }});
    const saved = await h.engine.profile();
    expect(configuredMode(saved,"cycle").stages.map(s=>op(s.id))).toEqual([
      "0", ...builtIn("task", cfg.refresh).stages.map(s=>s.id),"9",
    ]);
    await h.engine.save(saved);
  });
  it("rejects a nested task whose plan step belongs to the outer task", async () => {
    const h = harness();
    const mode = { ...outer, stages: [{...link,include:"task"}] };
    const saved = await h.engine.save({ ...cfg, defaultId:mode.id, presets:[mode] });
    const route = configuredMode(saved,mode.id);
    route.stages[3].id = "plan";
    await expect(h.engine.launch({...request,criteria:["API"],route},parent)).rejects.toThrow(/вложенного/);
    expect(h.send).not.toHaveBeenCalled();
  });
  it("rejects recursion, missing modes and expansion beyond the run limit", async () => {
    const h = harness();
    await expect(h.engine.save({ ...cfg, presets: [outer], defaultId: undefined })).rejects.toThrow(/удалённый/);
    const loop = { ...recipe, stages: [{ ...link, include: outer.id }] };
    await expect(h.engine.save({ ...cfg, presets: [outer, loop] })).rejects.toThrow(/Циклическая/);
    const repeated = Array.from({ length: 21 }, (_, i) => ({ ...link, id: "x-" + i }));
    await expect(h.engine.save({ ...cfg, presets: [recipe, { ...outer, stages: repeated }] })).rejects.toThrow(/60/);
    expect(h.send).not.toHaveBeenCalled();
  });
  it("includes full built-ins, inherits instructions only on that branch and counts each level", () => {
    for (const include of ["cycle", "task"]) {
      const mode = { ...outer, stages: [{ ...link, include, extra:"SQL" }, { id:"x-again", include }, finish] };
      const root = { ...outer, id:"x-root", name:"Релиз", stages: [{ ...link, include:mode.id, extra:"API" }] };
      const resolved = configuredMode({ ...cfg, presets: [mode, root] }, root.id);
      const ids = configuredMode(cfg,include).stages.map(s => s.id);
      const stages = resolved.stages;
      expect(stages.slice(0,-1).map(s => op(s.id))).toEqual([...ids,...ids]);
      expect(stages[0].trail).toBe("Релиз 1/1 › Сборка 1/3 › " + (include === "task" ? "Task Pipeline 1/8" : "MR Cycle 1/10"));
      expect(stages.slice(0,ids.length).every(s => s.prompt.endsWith("API\nSQL"))).toBe(true);
      expect(stages.slice(ids.length).every(s => s.prompt.endsWith("API"))).toBe(true);
    }
  });
  it.each([true, false])("restores the first approved plan on repeat, second approval pending: %s", async (early) => {
    const h = harness();
    const mode = { ...outer, stages: [{ ...link, include:"task" }, { id:"x-next", include:"task" }, finish] };
    await h.engine.save({ ...cfg, defaultId:mode.id, presets:[mode], rounds:1 });
    await expect(h.engine.launch(request,parent)).rejects.toThrow(/критерии/);
    const run = await h.engine.launch({ ...request, criteria:["API"] },parent);
    const steps = run.recipe!.stages;
    for (const offset of [0,19]) {
      expect((await h.state()).step).toBe(steps[offset].id);
      await h.next({ workspace:"/work",baseline:"main" });
      await h.next();
      for (const doc of ["spec","plan"]) {
        await h.next({ artifact:"/work/"+doc+offset,revision:offset ? b : a });
        await h.next();
        await h.next();
      }
      await h.next();
      h.reload();
      const approval = await h.state();
      expect(approval.step).toBe(steps[offset+4].id);
      expect(approval.pending).toBeUndefined();
      expect(approval.approval).toBeUndefined();
      if (early && offset) break;
      await h.engine.command({id:run.id,action:"approve",value:"User",revision:offset ? b : a},parent);
      expect(h.prompt()).toContain("/work/spec"+offset);
      expect(h.prompt()).toContain("/work/plan"+offset);
      for (let i=5; i<19; i++) await h.nextStep();
    }
    if (!early) {
      expect((await h.state()).step).toBe(finish.id);
      expect((await h.next()).step).toBe("done");
    }
    h.reload();
    await h.engine.command({id:run.id,action:"repeat",step:steps[5].id,value:"New checks"},parent);
    expect(h.prompt()).toContain("/work/plan0");
    expect(h.prompt()).not.toContain("/work/plan19 =");
    await expect(h.next({planRevision:b})).rejects.toThrow(/плана/);
    await h.next({planRevision:a});
  });
  it("restores the right approval when nested tasks start code with a custom step", async () => {
    const h = harness();
    const mode = { ...outer, stages: [{ ...link, include: "task" }, { id: "x-next", include: "task" }] };
    const docs = builtIn("task", cfg.refresh).stages.slice(2, 5);
    await h.engine.save({ ...cfg, presets: [mode], defaultId: mode.id, overrides: { task: [...docs, task] } });
    const run = await h.engine.launch({ ...request, reviewerThread: undefined, criteria: ["API"] }, parent);
    for (const revision of [a, b]) {
      await h.next({ artifact: "/spec", revision });
      await h.next({ artifact: "/plan", revision });
      await h.next();
      await h.engine.command({ id: run.id, action: "approve", value: "ok", revision }, parent);
      await h.next({ planRevision: revision, specRevision: revision });
    }
    const stored = h.values.get("run:" + run.id) as Run;
    const step = run.recipe!.stages[3].id;
    const repeat = { id: run.id, action: "repeat", step, value: "again" } as const;
    h.values.set("run:" + run.id, { ...stored, plans: undefined });
    h.reload();
    await expect(h.engine.command(repeat, parent)).rejects.toThrow(/не сохранено согласование/);
    h.values.set("run:" + run.id, stored);
    h.reload();
    await h.engine.command(repeat, parent);
    await expect(h.next({ planRevision: b, specRevision: a })).rejects.toThrow(/плана/);
    await h.next({ planRevision: a, specRevision: a });
  });

  it("turns old counters into visible author instructions without rewriting the saved template", async () => {
    const h = harness();
    const old = { ...review, rounds: 3, prompt: "Gemini Neon High. " + review.prompt };
    const saved = { ...cfg, presets: [{ ...recipe, stages: [old] }] };
    h.values.set("profile", saved);
    const upgraded = await h.engine.profile();
    const stage = configuredMode(upgraded, recipe.id).stages[0];
    expect(stage.role).toBe("author");
    expect(stage.prompt).toContain(old.prompt);
    expect(stage.prompt).toContain("раундов — 3");
    expect(stage).not.toHaveProperty("rounds");
    expect(old.rounds).toBe(3);
    await h.engine.save(upgraded);
    const run = await h.engine.launch(request, parent);
    expect(run.pending?.actor).toBe(author);
    expect(h.prompt()).toContain(stage.prompt);
    expect(h.prompt()).not.toContain("Не делегируй");
    expect((await h.next({ revision: undefined })).step).toBe("done");
    expect(h.send.mock.calls.map(([msg]) => msg.threadId)).toEqual([author, parent]);
    expect(h.spawn).not.toHaveBeenCalled();
  });
  it("distinguishes a coordinator turn from an unassigned author", async () => {
    const h = harness();
    await h.engine.save(cfg);
    const r = await h.engine.launch(
      { ...request, authorThread: "new", route: { ...recipe, stages: [finish, task] } },
      parent,
    );
    expect(r.pending?.actor).toBe(parent);
    expect(missingParticipant(r)).toBeUndefined();
    expect(missingParticipant(card(r))).toBeUndefined();
  });
  it("rejects a conflicting built-in mode and drops only obsolete pauses", async () => {
    const h = harness();
    await h.engine.save(cfg);
    const r = await h.engine.launch({ ...request, breakpoints: [review.id, finish.id] }, parent);
    await expect(h.engine.launch({ ...request, mode: "cycle" }, parent)).rejects.toThrow("другом режиме");
    const updated = await h.engine.command({
      id: r.id,
      action: "edit",
      expected: r.updated,
      route: { ...recipe, stages: [task, finish] },
    });
    expect(updated.breakpoints).toEqual([finish.id]);
  });
  it("freezes the route, pauses before delivery and resumes the edited step once after reload", async () => {
    const h = harness();
    const saved = await h.engine.save(cfg);
    const r = await h.engine.launch({ ...request, breakpoints: [task.id, review.id] }, parent);
    expect(r).toMatchObject({ paused: true, atBreakpoint: true, step: task.id });
    expect(h.send).not.toHaveBeenCalled();
    await h.engine.save({ ...saved, presets: [], defaultId: undefined });
    h.reload();
    await h.engine.recover();
    const updated = await h.engine.command({
      id: r.id,
      action: "edit",
      expected: r.updated,
      route: { ...recipe, stages: [{ ...task, prompt: "Проверь SQL" }, review, finish] },
      notes: "Только UTC.",
    });
    expect(updated.notes).toBe("Только UTC.");
    await h.engine.command({ id: r.id, action: "resume" }, parent);
    expect(h.prompt()).toContain("Проверь SQL");
    expect(h.prompt()).toContain("Только UTC.");
    expect(h.send).toHaveBeenCalledOnce();
    const paused = await h.next({ revision: undefined });
    expect(paused).toMatchObject({ paused: true, step: review.id, atBreakpoint: true });
    expect(h.send).toHaveBeenCalledOnce();
    await expect(
      h.engine.command({ id: r.id, action: "edit", route: recipe, expected: paused.updated }),
    ).rejects.toThrow("Выданные");
    await expect(h.engine.command({ id: r.id, action: "edit", expected: r.updated })).rejects.toThrow(
      "изменился",
    );
  });
  it("runs one reviewer assignment and hands off after the author resolves it", async () => {
    const h = harness();
    await h.engine.save(cfg);
    const run = await h.engine.launch({ ...request, modeId: recipe.name }, parent);
    expect(run.pending?.actor).toBe(author);
    await h.next({ revision: undefined });
    expect((await h.next({ artifact: "/work/file" })).pending?.actor).toBe(reviewer);
    expect(h.prompt()).toContain(review.prompt);
    await expect(h.submit(await h.state(), { revision: b })).rejects.toThrow("Редакция");
    const fix = await h.next({ outcome: "changes", summary: "Две даты" });
    expect(fix.pending?.actor).toBe(author);
    expect(h.prompt()).toContain("Две даты");
    h.reload();
    await h.engine.recover();
    expect((await h.next({ revision: b })).pending?.actor).toBe(parent);
    expect(h.clearContext).toHaveBeenCalledOnce();
    expect(h.prompt()).toContain(finish.prompt);
    const done = await h.next();
    expect(done.step).toBe("done");
    expect(done.history.map((h) => h.kind)).toEqual([
      "work",
      "work",
      "review",
      "resolve",
      "work",
    ]);
  });
  it("allows only future edits and records a reason for skipped work, without turning a blocker into success", async () => {
    const h = harness();
    await h.engine.save(cfg);
    const r = await h.engine.launch(request, parent);
    const extra = { ...task, id: "x-new", prompt: "Дополнительная проверка" };
    const edit = {
      id: r.id,
      action: "edit" as const,
      expected: r.updated,
      route: { ...recipe, stages: [task, extra, finish] },
    };
    await expect(h.engine.command(edit, author)).rejects.toThrow("координатору");
    await h.engine.command(edit, parent);
    expect(h.send).toHaveBeenCalledOnce();
    const next = await h.next({ revision: undefined, outcome: "skipped", summary: "Нет SQL" });
    expect(next.history[0].report.summary).toBe("Нет SQL");
    expect(h.prompt()).toContain(extra.prompt);
    const blocked = await h.next({ outcome: "blocked", summary: "База недоступна" });
    expect(blocked).toMatchObject({ step: extra.id, paused: true });
  });
  it("keeps settings consistent across concurrent editors and rejects broken built-in contracts", async () => {
    const h = harness();
    const saved = await h.engine.save(cfg);
    await expect(h.engine.save(cfg)).rejects.toThrow("изменились");
    await expect(h.engine.save({ ...saved, presets: [{ ...recipe, base: "task" }] })).rejects.toThrow(
      "встроенного",
    );
    await expect(h.engine.save({ ...saved, presets: [{ ...recipe, stages: [task, task] }] })).rejects.toThrow(
      "Повторяется",
    );
    await expect(h.engine.save({ ...saved, defaultId: "x-missing" })).rejects.toThrow("не найден");
    expect(await h.engine.profile()).toEqual(saved);
  });
  it("resumes legacy snapshots with no recipe and repeats user steps by id", async () => {
    const h = harness();
    const r = await h.start();
    const stored = h.values.get("run:" + r.id) as Run;
    delete stored.recipe;
    h.reload();
    const status = await execute(h.engine, {} as CycleStore, ["status", r.id], author);
    expect(JSON.parse(status.stdout!).recipe).toEqual((await h.engine.route(r.id)).recipe);
    expect(JSON.parse(status.stdout!).recipe.stages[6].role).toBe("reviewer");
    expect((await h.next()).step).toBe("1");
    const other = harness();
    await other.engine.save(cfg);
    const x = await other.engine.launch({ ...request, route: { ...recipe, stages: [task] } }, parent);
    await other.next({ revision: undefined });
    const retry = await other.engine.command({
      id: x.id,
      action: "repeat",
      step: task.id,
      value: "Сверить ещё раз",
    });
    expect(retry.step).toBe(task.id);
    expect(retry.pending?.actor).toBe(author);
  });
  it("lets an unmodified built-in launch insert a future prompt but not skip a mandatory pass", async () => {
    const h = harness();
    const r = await h.start();
    const recipe = r.recipe!;
    const stages = [...recipe.stages];
    stages.splice(1, 0, task);
    const route = launchSchema.parse({ key: "x", goal: "x", route: { ...recipe, stages } }).route;
    await h.engine.command({ id: r.id, action: "edit", route, expected: r.updated }, author);
    expect((await h.next()).step).toBe(task.id);
    expect((await h.next({ outcome: "skipped" })).step).toBe("1");
    await expect(h.submit(await h.state(), { outcome: "skipped" })).rejects.toThrow("неприменимое");
  });
  it("honours an outstanding decision even if the last stage is skipped", async () => {
    const h = harness();
    await h.engine.save(cfg);
    await h.engine.launch({ ...request, route: { ...recipe, stages: [task, finish] } }, parent);
    await h.next({ question: "Дата?", blocked: "Месяц", independent: "Итог", revision: undefined });
    const held = await h.next({ outcome: "skipped", revision: undefined });
    expect(held).toMatchObject({ paused: true, afterAnswer: "finish" });
    expect((await h.engine.command({ id: held.id, action: "answer", value: "1 мая" }, parent)).step).toBe(
      "done",
    );
  });
});

it("uses the saved built-in by id and keeps its running snapshot across restore", async () => {
  const h = harness();
  const cfg = profileSchema.parse({});
  const cycle = configuredMode(cfg, "cycle").stages;
  cycle[0].prompt = "Подтверди границы";
  await expect(h.engine.save({ ...cfg, overrides: { cycle: [cycle[0], cycle[0]] } })).rejects.toThrow();
  const saved = await h.engine.save({ ...cfg, overrides: { cycle } });
  h.reload();
  const r = await h.engine.launch(launchSchema.parse({ mode: "cycle", key: "X", goal: "API" }), author);
  expect(h.prompt()).toContain("Подтверди границы");
  await h.engine.save({ ...saved, overrides: undefined });
  h.reload();
  expect((await h.engine.route(r.id)).recipe.stages).toEqual(cycle);
  expect(configuredMode(await h.engine.profile(), "cycle")).toEqual(configuredMode(cfg, "cycle"));
});

it("rechecks the selected checkout on the author host and rejects changed paths", async () => {
  const h = harness();
  const request = launchSchema.parse({ key: "DEV-1", goal: "Check", worktree: checkout, authorThread: author, baseline: "main" });
  h.callRpc.mockResolvedValue({ [author]: { ...checkout, branch: "other" } });
  await expect(h.engine.launch(request, parent)).rejects.toThrow("изменились");
  await expect(
    h.engine.launch({ ...request, worktree: { ...checkout, hostId: "other" } }, parent),
  ).rejects.toThrow("машине");
  expect(h.send).not.toHaveBeenCalled();
  h.callRpc.mockResolvedValue({ [author]: checkout });
  const run = await h.engine.launch(request, parent);
  expect(h.callRpc).toHaveBeenCalledWith(
    expect.objectContaining({
      pluginId: "workspace-labels",
      method: "worktreeContexts",
      input: { keys: [author] },
    }),
  );
  expect(h.prompt()).toContain("feature/DEV-1");
  await expect(h.submit(run, { baseline: "other" })).rejects.toThrow("База изменилась");
  await expect(h.submit(run, { workspace: "/wrong" })).rejects.toThrow("другой ворктри");
  expect((await h.next()).workspace).toBe("/work");
});

describe("direct scenarios", () => {
  const launch = { key: "T", mode: "task" as const, criteria: ["API"], sources: [], goal: "fix", authorThread: author };
  it("checks the actual executor's checkout before a coordinator edits files", async () => {
    const h = harness();
    const route = configuredMode(profileSchema.parse({}), "task");
    route.stages.find(s => s.id === "spec")!.role = "coordinator";
    h.callRpc.mockResolvedValue({ [author]: checkout, [parent]: { ...checkout, branch: "wrong" } });
    const start = await h.engine.launch({ ...launch, startAt: "spec", worktree: checkout, route }, parent);
    expect(start.error).toContain("изменились");
    expect(h.send).not.toHaveBeenCalled();
    h.callRpc.mockResolvedValue({ [parent]: checkout });
    await h.engine.command({ id: start.id, action: "resume" }, parent);
    expect(h.prompt()).toContain(checkout.branch);
  });
  it("keeps review inside each document prompt and waits for the current plan after restart", async () => {
    const h = harness();
    h.callRpc.mockResolvedValue({ project: "proj_one", root: "/companion" });
    const r = await h.engine.launch(launch, parent);
    expect(h.callRpc.mock.calls.map(([arg])=>arg.method)).toEqual(["tasks_context"]);
    expect(r.pending?.registerWork).toBe(true);
    expect(h.prompt()).toContain("/companion");
    await h.next({ workspace: "/work", baseline: "main" });
    await h.next();
    expect(h.prompt()).toContain("два последовательных раунда");
    expect(h.prompt()).not.toContain("не запускай агентов");
    h.reload();
    await h.next({artifact: "/work/spec", proof: undefined, rules: undefined});
    expect(h.prompt()).toContain("/writing-plans");
    await expect(h.next({artifact: "/work/plan",specRevision:b})).rejects.toThrow();
    expect(await h.next({artifact: "/work/plan",revision:b})).toMatchObject({step:"approval",kind:"work"});
    expect(h.clearContext).not.toHaveBeenCalled();
    expect(h.send.mock.calls.filter(([msg]) => msg.threadId === author)).toHaveLength(4);
    await h.next();
    const approve = {id:r.id,action:"approve" as const,value:"Approved"};
    await expect(h.engine.command({...approve,revision:a},parent)).rejects.toThrow();
    expect(await h.engine.command({...approve,revision:b},parent)).toMatchObject({step:"0"});
    await expect(h.next({planRevision:a})).rejects.toThrow(/плана/);
  });
  it.each([undefined,""])("does not opt in to a foreign Companion root or override an opt-out (%s)", async companion => {
    const h = harness();
    h.callRpc.mockResolvedValue({ project: companion === "" ? "proj_one" : "other", root:"/foreign" });
    const r = await h.engine.launch({...launch,companion},parent);
    expect(r.pending?.registerWork).toBeUndefined();
    if (companion === "") expect(h.callRpc).not.toHaveBeenCalled();
  });
  it("checks both hashes after replacing the first implementation step", async () => {
    const h = harness();
    const cfg = profileSchema.parse({});
    const cycle = configuredMode(cfg,"cycle").stages;
    await h.engine.save({...cfg,overrides:{cycle:[cycle[1]]}});
    const r = await h.engine.launch({...launch,companion:""},parent);
    await h.next({workspace:"/work",baseline:"main"});
    await h.next();
    await h.next({artifact:"/work/spec"});
    await h.next({artifact:"/work/plan",revision:b});
    await h.next();
    const next = await h.engine.command({id:r.id,action:"approve",revision:b,value:"yes"},parent);
    expect(next.step).toBe("1");
    expect(h.prompt()).toContain("specRevision");
    await expect(h.next({planRevision:a,specRevision:a})).rejects.toThrow(/плана/);
    await expect(h.next({planRevision:b,specRevision:b})).rejects.toThrow(/specRevision/);
    expect((await h.next({planRevision:b,specRevision:a})).step).toBe("verify");
  });
  it("migrates unedited document prompts once and honors subsequent removal", async () => {
    const h = harness();
    const cfg = profileSchema.parse({});
    const task = builtIn("task",cfg.refresh).stages;
    const old = task[2].prompt.split("\n")[0];
    task[2].prompt = old;
    task[3].prompt = "Мой план";
    h.values.set("profile",{...cfg,overrides:{task}});
    const updated = await h.engine.profile();
    const steps = configuredMode(updated,"task").stages;
    expect(steps[2].prompt).toContain("два последовательных");
    expect(steps[3].prompt).toBe("Мой план");
    steps[2].prompt = old;
    await h.engine.save({...updated,overrides:{task:steps}});
    expect(configuredMode(await h.engine.profile(),"task").stages[2].prompt).toBe(old);
  });
  it("runs a shortened cycle in the selected order with BB defaults", async () => {
    const h = harness();
    const cfg = profileSchema.parse({author:{model:"old"},refresh:[]});
    const steps = configuredMode(cfg,"cycle").stages;
    await h.engine.save({...cfg,overrides:{cycle:[steps[2],steps[1]]}});
    const r = await h.engine.launch({key:"X",goal:"review",sources:[],criteria:[]},author);
    expect(r.profile.author).toEqual({});
    expect(r.step).toBe("2");
    expect((await h.next()).step).toBe("1");
    expect((await h.next()).step).toBe("done");
  });
});

it("uses the previous board RPC only when Companion lacks the context RPC", async ()=>{
  const h = harness();
  h.callRpc.mockRejectedValueOnce(Error("Unknown method")).mockResolvedValue({project:"proj_one",root:"/repo"});
  const r = await h.engine.launch({key:"A", mode:"task",goal:"test", authorThread:author,criteria:["test"],sources:[]},parent);
  expect(h.callRpc.mock.calls.map(([arg])=>arg.method)).toEqual(["tasks_context","tasks_get"]);
  expect(r.pending?.registerWork).toBe(true);
});

describe("partial launches and timing", () => {
  const input = { key:"TMP",goal:"Review",criteria:[],sources:[],startAt:"1" };
  it("counts only the suffix and preserves dispatch time over a reload", async ()=>{
    const clock = vi.spyOn(Date,"now").mockReturnValue(1000);
    try {
      const h=harness();
      const r=await h.engine.launch(input,author);
      expect(r.step).toBe("1");
      expect(card(r).position).toBe("1/11");
      expect(r.history).toEqual([]);
      expect(h.prompt()).toContain("Проведи ревью");
      expect(h.prompt()).not.toContain("Реализуй согласованный");
      h.reload();
      clock.mockReturnValue(62000);
      const next=await h.next();
      expect(next.history[0].durationMs).toBe(61000);
      expect(card(next).repeatable).toEqual(["1"]);
      expect(card(next).position).toBe("2/11");
      expect(next.startedAt).toBe(1000);
      expect(card(next).pending?.startedAt).toBe(62000);
      clock.mockReturnValue(123000);
      await h.engine.command({id:r.id,action:"finish"});
      h.reload();
      expect((await h.state()).finishedAt).toBe(123000);
    } finally { clock.mockRestore(); }
  });
  it("honors a pause on the selected first step and stops the clock at completion",async()=>{
    const h=harness();
    const r=await h.engine.launch({...input,startAt:"9",breakpoints:["9"]},author);
    expect(r.atBreakpoint).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
    await h.engine.command({id:r.id,action:"resume"});
    const end=await h.next();
    expect(end.step).toBe("done");
    expect(end.finishedAt).toBeGreaterThanOrEqual(end.startedAt!);
    expect(card(end).position).toBe("1/1");
    const repeat=await h.engine.command({id:r.id,action:"repeat",step:"9",value:"again"});
    expect(repeat.finishedAt).toBeUndefined();
  });
  it("rejects missing steps, earlier breakpoints and attempts to skip document dependencies",async()=>{
    const h=harness();
    await expect(h.engine.launch({...input,startAt:"x-absent"},author)).rejects.toThrow(/стартовый/);
    await expect(h.engine.launch({...input,breakpoints:["0"]},author)).rejects.toThrow(/пауз/);
    const task={...input,mode:"task" as const,criteria:["test"],authorThread:author};
    for(const startAt of ["approval","plan","0","1"]) {
      await expect(h.engine.launch({...task,startAt},parent)).rejects.toThrow(/стартовый/);
    }
    await expect(h.engine.launch({...task,stop:"research",startAt:"spec"},parent)).rejects.toThrow(/стартовый/);
    expect(h.send).not.toHaveBeenCalled();
    expect((await h.engine.launch({...task,startAt:"spec", approved:"ok",approvedRevision:a},parent)).step).toBe("spec");
    expect((await h.next({artifact:"/work/spec"})).step).toBe("plan");
    expect(h.callRpc).not.toHaveBeenCalled();
  });
  it("checks the pinned plan even when the first step is optional and implementation was removed", async () => {
    const h = harness();
    const recipe = configuredMode(await h.engine.profile(), "cycle");
    const route = { ...recipe, stages: [{ ...recipe.stages[1], prompt: "Review if applicable" }] };
    await h.engine.launch({ ...input, startAt: undefined, route, approved: "ok", approvedRevision: a, sources: ["/plan"] }, author);
    expect(h.prompt()).toContain("planRevision");
    await expect(h.next({ outcome: "skipped", planRevision: b })).rejects.toThrow(/плана/);
    expect((await h.next({ outcome: "skipped", planRevision: a })).step).toBe("done");
  });
  it("retains the pinned plan check on a late start",async()=>{
    const h=harness();
    await h.engine.launch({...input,approved:"ok",approvedRevision:a,sources:["/plan"]},author);
    expect(h.prompt()).toContain("planRevision");
    await expect(h.next({planRevision:b})).rejects.toThrow(/плана/);
    expect((await h.next({planRevision:a})).step).toBe("2");
  });
});

describe("bounded runs",()=>{
  const input={key:"TEST",goal:"Review",criteria:["dates"],sources:[],startAt:"1",endAt:"2"};
  it("stops after the selected step and stays there across reload",async()=>{
    const h=harness();
    const run=await h.engine.launch(input,author);
    expect(card(run).position).toBe("1/2");
    expect(card(await h.next()).position).toBe("2/2");
    h.reload();
    const done=await h.next();
    expect(done.step).toBe("done");
    expect(card(done).repeatable).toEqual(["1","2"]);
    expect(h.send).toHaveBeenCalledTimes(2);
    const status=await execute(h.engine,{} as CycleStore,["status",run.id],author);
    expect(JSON.parse(status.stdout!)).toMatchObject({endAt:"2",position:"2/2"});
  });
  it("allows exactly one step and does not reuse approvals, models or workspace on rerun",async()=>{
    const h=harness();
    const r=await h.engine.launch({...input,endAt:"1",scope:"No push",notes:"UTC",approved:"ok",approvedRevision:a,sources:["/plan"],author:{model:"foo"}},author);
    expect(()=>rerunDraft(r)).toThrow();
    const done=await h.next({planRevision:a});
    expect(done.step).toBe("done");
    expect(h.send).toHaveBeenCalledOnce();
    const draft=rerunDraft(done);
    expect(draft).toEqual({modeId:"cycle",author,coordinator:author,goal:"Review",criteria:["dates"],sources:["/plan"],notes:"UTC",previousScope:"No push",key:"TEST",startAt:"1",endAt:"1",stop:"local"});
  });
  it("looks up the specification skill in the environment inherited by a new author", async () => {
    const h = harness();
    await h.engine.launch({ ...input, mode: "task", authorThread: "new", startAt: "spec", endAt: "spec" }, parent);
    expect(h.listSkills).toHaveBeenCalledWith({ projectId: "proj_one", environmentId: "env_one" });
    expect(h.spawn).toHaveBeenCalledOnce();
  });
  it("opens and verifies a plan in its creator's thread when roles change", async () => {
    const h = harness();
    const route = configuredMode(profileSchema.parse({}), "task");
    route.stages.find(s => s.id === "plan")!.role = "coordinator";
    route.stages.find(s => s.id === "approval")!.role = "author";
    const { id } = await h.engine.launch({
      ...input, mode: "task", authorThread: author, startAt: "spec", endAt: "approval", route,
    }, parent);
    expect((await h.next({ artifact: "/spec" })).pending?.actor).toBe(parent);
    await h.next({ artifact: "/plan" });
    const waiting = await h.next({ artifact: "/plan", revision: undefined });
    expect(card(waiting).documentThreads).toEqual({ "/spec": author, "/plan": parent });
    h.noEnvironment.add(author);
    const done = await h.engine.command({ id, action: "approve", revision: a, value: "OK" }, parent);
    expect(done.step).toBe("done");
  });
  it("delivers the edited approval once after a breakpoint and waits for a separate decision", async () => {
    const h = harness();
    const route = configuredMode(profileSchema.parse({}), "task");
    Object.assign(route.stages.find(s => s.id === "approval")!, {
      role: "author", prompt: "Покажи риски", refresh: true,
    });
    const { id } = await h.engine.launch({
      ...input, mode: "task", authorThread: author, startAt: "spec", endAt: "approval",
      route, breakpoints: ["approval"],
    }, parent);
    await h.next({ artifact: "/spec" });
    const paused = await h.next({ artifact: "/plan" });
    expect(paused.atBreakpoint).toBe(true);
    const approve = { id, action: "approve", revision: a, value: "OK" } as const;
    await expect(h.engine.command(approve, parent)).rejects.toThrow();
    const turn = await h.engine.command({ id, action: "resume" }, parent);
    expect(turn.pending?.actor).toBe(author);
    expect(h.prompt()).toContain("Покажи риски");
    expect(h.prompt()).toContain("Перечитай");
    expect(h.prompt()).toContain("/plan");
    await expect(h.engine.command(approve, parent)).rejects.toThrow();
    const waiting = await h.next({ revision: undefined, links: ["/risks.md"] });
    expect(waiting.links).toContain("/risks.md");
    expect(waiting.pending).toBeUndefined();
    expect(waiting.revision).toBe(a);
    h.reload();
    expect((await h.engine.command(approve, parent)).step).toBe("done");
    expect(h.send.mock.calls.filter(([m]) => m.input.some(i => i.text.includes("Покажи риски")))).toHaveLength(1);
  });
  it("keeps approval inside a range ending in the nested code cycle", async()=>{
    const h=harness();
    const run=await h.engine.launch({...input,mode:"task",authorThread:author,startAt:"spec",endAt:"1"},parent);
    await h.next({artifact:"/work/spec"});
    expect((await h.next({artifact:"/work/plan",revision:a})).step).toBe("approval");
    await h.next();
    await h.engine.command({id:run.id,action:"approve",revision:a,value:"yes"},parent);
    expect((await h.next()).step).toBe("1");
    const done=await h.next();
    expect(done.step).toBe("done");
    expect(card(done).position).toBe("5/5");
  });
  it("rejects reuse of a request id with a different stop after reload", async () => {
    const h = harness();
    const request = { ...input, mode: "task" as const, authorThread: author, startAt: "spec", endAt: undefined, requestId: "demo" };
    await h.engine.launch({ ...request, stop: "spec" }, parent);
    h.reload();
    await expect(h.engine.launch({ ...request, stop: "plan" }, parent)).rejects.toThrow(/Идентификатор/);
    expect(h.send).toHaveBeenCalledOnce();
  });
  it("blocks unreachable ends and pauses beyond the selected range",async()=>{
    const h=harness();
    for(const endAt of ["0","x-missing","approval"]) await expect(h.engine.launch({...input,endAt},author)).rejects.toThrow();
    await expect(h.engine.launch({...input,breakpoints:["3"]},author)).rejects.toThrow();
    const run=await h.engine.launch(input,author);
    const route={...run.recipe!,stages:run.recipe!.stages.filter(s=>s.id!=="2")};
    await expect(h.engine.command({id:run.id,action:"edit",route,expected:run.updated})).rejects.toThrow();
  });
});
