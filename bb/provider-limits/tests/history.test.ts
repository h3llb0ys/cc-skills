import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLimits } from "../server";
import { openHistory } from "../history";
import { DAY, historySeries } from "../history-model";
import { optionsSchema, publicOptions, type Row } from "../model";

const start = 1_800_000_000_000;
const options = optionsSchema.parse({ historyEnabled: true, refreshSeconds: 60 });
function fixture(t: TestContext) {
  const { bb, harness } = createFakePluginHost({ pluginId: "provider-limits" });
  t.after(() => harness.lifecycle.dispose());
  const h = openHistory(bb);
  function put(at: number, used: number, reset: number | null = null, id = "codex", total?: number) {
    const row: Row = {
      id,
      plan: null,
      status: "ok",
      windows: [
        {
          label: "Week",
          usedPercent: total ? (used * 100) / total : used,
          resetsAt: reset ? new Date(start + reset).toISOString() : null,
          tokens: total ? { total, used } : undefined,
        },
      ],
    };
    h.record([row], new Set([id]), options, start + at);
  }
  return { h, put, db: bb.storage.database() };
}

test("history excludes stale samples, splits at resets, errors and outages", (t) => {
  const { h, put } = fixture(t);
  put(-5000, 39, 90_000);
  put(0, 40, 90_000);
  put(60_000, 45, 90_000);
  put(91_000, 48, 90_000);
  put(120_000, 50);
  h.record([{ id: "codex", status: "error", windows: [], plan: null }], new Set(), options, start + 130_000);
  put(180_000, 55);
  put(400_000, 60);
  put(410_000, 5);
  put(420_000, 8);
  const [s] = h.read("codex", start + 420_000);
  assert.deepEqual(
    s.points.map((p) => p.start),
    [true, false, false, true, true, true, true, false],
  );
  assert.equal(s.spent, 9);
});

test("history is scoped by key, counts tokens and excludes changed allowances", (t) => {
  const { h, put } = fixture(t);
  put(0, 100, null, "starimg", 500);
  put(1000, 123, null, "starimg", 500);
  put(2000, 400, null, "starimg", 600);
  put(2000, 10, null, "starimg:other", 500);
  const [s] = h.read("starimg", start + 2000);
  assert.equal(s.spent, 23);
  assert.equal(s.tokens, true);
  assert.equal(s.points.length, 3);
  assert.equal(s.points[2].start, true);
  h.remove("starimg");
  assert.deepEqual(h.read("starimg", start + 2000), []);
  assert.equal(h.read("starimg:other", start + 2000)[0].spent, null);
});

test("24h boundary is inclusive and expired observations are pruned on write", (t) => {
  const { h, put, db } = fixture(t);
  put(0, 10);
  assert.equal(h.read("codex", start + DAY).length, 1);
  assert.deepEqual(h.read("codex", start + DAY + 1), []);
  put(DAY + 1, 20);
  assert.equal(db.prepare("SELECT * FROM quota_history").all().length, 1);
});

test("history RPC is opt-in and cache hits or reads never poll providers", async (t) => {
  let now = start;
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: { list: async () => [] },
      system: {
        usageLimits: async () => {
          calls++;
          const ok = {
            status: "ok",
            accountEmail: "private@example.com",
            planLabel: null,
            windows: [{ label: "Week", usedPercent: calls, resetsAt: null }],
          };
          return { codex: ok, claude: ok };
        },
      },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  registerLimits(bb, async () => null);
  const call = (method: string, input: unknown = null) => harness.behavior.callRpc(method, input);
  const read = async (id: string) => historySeries.array().parse(await call("history", id));
  await call("snapshot");
  assert.deepEqual(await read("codex"), []);
  await call("save", options);
  now += 60000;
  await call("snapshot");
  await call("snapshot");
  now += 1000;
  await call("refresh", "codex");
  assert.equal((await read("codex"))[0].spent, 1);
  assert.equal((await read("claude"))[0].points.length, 1);
  assert.equal(calls, 3);
  assert.ok(
    !JSON.stringify(bb.storage.database().prepare("SELECT * FROM quota_history").all()).includes("private"),
  );
  await call("save", { iconSize: 34 });
  assert.equal((await read("codex"))[0].spent, 1);
  await call("save", { ...options, historyEnabled: false });
  assert.deepEqual(await read("codex"), []);
  assert.equal(bb.storage.database().prepare("SELECT * FROM quota_history").all().length, 0);
});

test("a missing period breaks only that period's history", (t) => {
  const { h } = fixture(t);
  for (const i of [0, 1, 2]) {
    const labels = i === 1 ? ["Day"] : ["Day", "Week"];
    h.record(
      [
        {
          id: "codex",
          plan: null,
          status: "ok",
          windows: labels.map((label) => ({ label, usedPercent: i, resetsAt: null })),
        },
      ],
      new Set(["codex"]),
      options,
      start + i * 1000,
    );
  }
  assert.deepEqual(
    h.read("codex", start + 2000).map((s) => [s.label, s.spent]),
    [
      ["Day", 2],
      ["Week", null],
    ],
  );
});

test("failed refresh cannot erase past deltas or bridge the next reading", (t) => {
  const { h, put } = fixture(t);
  put(0, 1);
  put(1000, 4);
  h.record([{ id: "codex", plan: null, status: "error", windows: [] }], new Set(), options, start + 2000);
  put(3000, 6);
  assert.equal(h.read("codex", start + 3000)[0].spent, 3);
});

test("disabling history during a pending refresh does not repopulate SQLite", async (t) => {
  let ready!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const block = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: { list: async () => [] },
      system: {
        usageLimits: async () => {
          ready();
          await block;
          return {
            codex: {
              status: "ok",
              accountEmail: null,
              planLabel: null,
              windows: [{ label: "Week", usedPercent: 50, resetsAt: null }],
            },
          };
        },
      },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  registerLimits(bb, async () => null);
  await harness.behavior.callRpc("save", options);
  const pending = harness.behavior.callRpc("snapshot", null);
  await waiting;
  await harness.behavior.callRpc("save", { historyEnabled: false });
  release();
  await pending;
  assert.equal(bb.storage.database().prepare("SELECT * FROM quota_history").all().length, 0);
});

test("Starimg renames preserve history, replacing a secret removes it", async (t) => {
  const { bb, harness } = createFakePluginHost({ pluginId: "provider-limits" });
  t.after(() => harness.lifecycle.dispose());
  registerLimits(bb, async () => null);
  await harness.behavior.setSettings({ starimgAccessKey: "test-secret" });
  await harness.behavior.callRpc("save", options);
  const h = openHistory(bb);
  const current = async () => publicOptions.parse(await harness.behavior.callRpc("options", null));
  const initial = await current();
  const key = initial.starimgKeys![0];
  h.record(
    [
      {
        id: key.id,
        account: key,
        status: "ok",
        plan: null,
        windows: [{ label: "Tokens", usedPercent: 2, resetsAt: null }],
      },
    ],
    new Set([key.id]),
    options,
    Date.now(),
  );
  const read = () => harness.behavior.callRpc("history", key.id);
  await harness.behavior.callRpc("save", { ...initial, keyEdits: [{ ...key, name: "Renamed" }] });
  assert.equal(historySeries.array().parse(await read()).length, 1);
  await harness.behavior.callRpc("save", {
    ...(await current()),
    keyEdits: [{ ...key, accessCode: "another-test" }],
  });
  assert.deepEqual(await read(), []);
});
