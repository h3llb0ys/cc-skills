import { describe, expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { runCli, USAGE } from "./cli";
import { caption } from "./components/cycle-view";
import { newCycle, setStage, type Cycle } from "./model";
import { metadataStore, type CycleStore } from "./store";

const NOW = "2026-11-16T00:00:00.000Z";
const THREAD = "thr_a";

function memoryStore(initial: Record<string, Cycle> = {}) {
  const cycles = new Map(Object.entries(initial));
  const store: CycleStore = {
    read: async (threadId) => cycles.get(threadId) ?? null,
    readMany: async (threadIds) => Object.fromEntries(threadIds.map((id) => [id, cycles.get(id) ?? null])),
    write: async (threadId, cycle) => {
      expect(JSON.parse(JSON.stringify(cycle))).toStrictEqual(cycle);
      cycles.set(threadId, cycle);
    },
    clear: async (threadId) => void cycles.delete(threadId),
    update: async (threadId, fn) => {
      const current = cycles.get(threadId) ?? null;
      const { next, write, result } = fn(current);
      if (write) {
        if (next === null) cycles.delete(threadId);
        else {
          expect(JSON.parse(JSON.stringify(next))).toStrictEqual(next);
          cycles.set(threadId, next);
        }
      }

      return result;
    },
  };

  return { store, cycles };
}

const run = (store: CycleStore, ...argv: string[]) => runCli(store, argv, THREAD, () => NOW);

describe("runCli", () => {
  it("prints usage without a command", async () => {
    const { store } = memoryStore();

    expect(await run(store)).toEqual({ exitCode: 0, stdout: USAGE });
  });

  it("fails without a thread", async () => {
    const { store } = memoryStore();
    const got = await runCli(store, ["show"], undefined, () => NOW);

    expect(got.exitCode).toBe(1);
    expect(got.stderr).toContain("no thread");
  });

  it("writes to the thread given by --thread", async () => {
    const { store, cycles } = memoryStore();
    await run(store, "stage", "0", "running", "--thread", "thr_b");

    expect([...cycles.keys()]).toEqual(["thr_b"]);
  });

  it("starts a cycle on the first stage update", async () => {
    const { store, cycles } = memoryStore();
    const got = await run(store, "stage", "0", "running", "--note", "  writing  ");

    expect(got).toEqual({ exitCode: 0, stdout: "MR cycle · iteration 1 · 0/10 · stage 0 running" });
    expect(cycles.get(THREAD)?.stages[0]).toEqual({ status: "running", note: "writing", runs: 1, substeps: [] });
  });

  it("starts a cycle for another MR at iteration 1 and replaces the old one", async () => {
    const { store, cycles } = memoryStore();
    await run(store, "start", "--title", "feature/a");
    await run(store, "stage", "0", "done", "--note", "old");
    await run(store, "check", "lint", "fail");
    const got = await run(store, "start", "--title", " feature/b ");

    expect(got.stdout).toBe("MR cycle · feature/b · iteration 1 · 0/10 · stage 0 pending");
    expect(cycles.get(THREAD)).toMatchObject({ iteration: 1, title: "feature/b", checks: {} });
    expect(cycles.get(THREAD)?.stages[0]).toStrictEqual({ status: "pending", runs: 0, substeps: [] });
  });

  it("counts a rerun of the same MR as the next iteration", async () => {
    const { store, cycles } = memoryStore();
    await run(store, "start", "--title", "feature/a");
    await run(store, "start", "--title", "feature/a");

    expect(cycles.get(THREAD)?.iteration).toBe(2);
  });

  it("starts the next iteration", async () => {
    const { store, cycles } = memoryStore({ [THREAD]: newCycle(null, NOW) });
    await run(store, "start");

    expect(cycles.get(THREAD)?.iteration).toBe(2);
  });

  it("records substeps and checks", async () => {
    const { store, cycles } = memoryStore();
    await run(store, "sub", "7", "mutation", "done");
    await run(store, "check", "unit", "fail");

    expect(cycles.get(THREAD)?.stages[7].substeps).toEqual(["mutation"]);
    expect(cycles.get(THREAD)?.checks).toEqual({ unit: "fail" });
  });

  it("prints JSON for --json", async () => {
    const { store } = memoryStore();
    const got = await run(store, "check", "lint", "ok", "--json");

    expect(JSON.parse(got.stdout ?? "").checks).toEqual({ lint: "ok" });
  });

  it("shows reruns in the text", async () => {
    const { store } = memoryStore();
    await run(store, "stage", "7", "running");
    await run(store, "stage", "8", "running");
    await run(store, "stage", "7", "running");

    expect((await run(store, "show")).stdout).toContain("[>] 7 Пирамида тестов — reruns 1 · bottom=pending top=pending mutation=pending");
    expect((await run(store, "show")).stdout).toContain("[ ] 8 Комментарии\n");
  });

  it("shows the cycle as text", async () => {
    const { store } = memoryStore();
    await run(store, "stage", "0", "done", "--note", "gen clean");
    await run(store, "stage", "7", "running");
    await run(store, "sub", "7", "bottom", "done");
    await run(store, "check", "build", "ok");
    const got = await run(store, "show");

    expect(got.stdout).toContain("[x] 0 Код и юнит-тесты — gen clean");
    expect(got.stdout).toContain("[>] 7 Пирамида тестов — bottom=done top=pending mutation=pending");
    expect(got.stdout).toContain("checks: build ok");
    expect(got.stdout).toContain("[ ] 8 Комментарии\n");
  });

  it("shows nothing for a thread without a cycle", async () => {
    const { store } = memoryStore();

    expect(await run(store, "show")).toEqual({ exitCode: 0, stdout: "No MR cycle in this thread." });
    expect(await run(store, "show", "--json")).toEqual({ exitCode: 0, stdout: "null" });
  });

  it("clears the cycle", async () => {
    const { store, cycles } = memoryStore({ [THREAD]: newCycle(null, NOW) });
    await run(store, "clear");

    expect(cycles.size).toBe(0);
  });

  it.each([
    [["stage", "", "running"], "stage must be 0–9"],
    [["stage", " ", "running"], "stage must be 0–9"],
    [["stage", "10", "done"], "stage must be 0–9"],
    [["stage", "1.5", "done"], "stage must be 0–9"],
    [["stage", "1", "pending"], "running, done or skipped"],
    [["stage", "1", "done", "--note", "x".repeat(121)], "longer than 120"],
    [["stage", "1", "done", "--note"], "--note needs a value"],
    [["sub", "5", "bottom", "done"], "stage 5 substeps: none"],
    [["sub", "7", "middle", "done"], "bottom, top, mutation"],
    [["sub", "7", "top", "yes"], "done or pending"],
    [["check", "Build", "ok"], "check name"],
    [["check", "build", "green"], "ok or fail"],
    [["deploy"], "unknown command deploy"],
    [["start", "--title", "x".repeat(81)], "longer than 80"],
    [["start", "--unknown"], "unknown option --unknown"],
    [["stage", "1", "done", "--constructor", "x"], "unknown option --constructor"],
    [["show", "--note", "x"], "--note is not valid for show"],
    [["start", "extra"], "expected 0 argument(s) for start, got 1"],
    [["stage", "1", "done", "extra"], "expected 2 argument(s) for stage, got 3"],
    [["clear", "extra"], "expected 0 argument(s) for clear, got 1"],
  ])("rejects %j", async (argv, message) => {
    const { store, cycles } = memoryStore();
    const got = await run(store, ...argv);

    expect(got.exitCode).toBe(1);
    expect(got.stderr).toContain(message);
    expect(cycles.size).toBe(0);
  });

  it("caps the number of checks even when a check is named like an Object.prototype property", async () => {
    const { store, cycles } = memoryStore();
    for (let i = 0; i < 12; i++) await run(store, "check", `c${i}`, "ok");

    expect((await run(store, "check", "c12", "ok")).stderr).toContain("at most 12 checks");
    expect((await run(store, "check", "constructor", "ok")).stderr).toContain("at most 12 checks");
    expect((await run(store, "check", "c0", "fail")).exitCode).toBe(0);
    expect(cycles.get(THREAD)?.checks.c0).toBe("fail");
  });

  it("serializes concurrent CLI updates and dismiss vs clear per thread", async () => {
    let saved: Record<string, unknown> = {};
    const invalidated: string[][] = [];
    const delay = () => new Promise((resolve) => setTimeout(resolve, 10));
    const bb = {
      sdk: {
        threads: {
          getPluginMetadata: async () => {
            await delay();

            return structuredClone(saved);
          },
          updatePluginMetadata: async ({ set, remove }: { set?: Record<string, unknown>; remove?: string[] }) => {
            await delay();
            if (set) saved = { ...saved, ...structuredClone(set) };
            for (const key of remove ?? []) delete saved[key];
          },
          experimental_listPluginMetadata: async () => ({ threads: [] }),
        },
      },
      rpc: {
        experimental_invalidate: (tags: string[]) => invalidated.push(tags),
      },
    } as unknown as BbPluginApi;

    const store = metadataStore(bb);
    await Promise.all([
      run(store, "check", "build", "ok"),
      run(store, "check", "lint", "ok"),
    ]);
    expect((await store.read(THREAD))?.checks).toEqual({ build: "ok", lint: "ok" });

    await Promise.all([
      run(store, "clear"),
      store.update(THREAD, (cycle) =>
        cycle === null
          ? { next: null, write: false, result: { ok: true } }
          : { next: { ...cycle, dismissed: true }, write: true, result: { ok: true } },
      ),
    ]);
    expect(await store.read(THREAD)).toBeNull();
    expect(invalidated.length).toBeGreaterThanOrEqual(3);
  });

  it("uses neutral completion caption without hardcoded git commit claims", () => {
    let cycle = newCycle(null, NOW);
    for (let i = 0; i < 10; i++) cycle = setStage(cycle, i, "done", undefined, NOW);

    expect(caption(cycle)).toBe("Цикл завершён");
  });
});
