import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLimits } from "../server";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { optionsSchema, visibleRows, type Snapshot, type Options } from "../model";
const plugin = (bb: BbPluginApi) => registerLimits(bb, async () => null);

test("coalesces parallel requests, respects cache and strips account details", async () => {
  let calls = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: {
        list: async () => [],
      },
      system: {
        usageLimits: async () => {
          calls++;
          return {
            codex: {
              status: "ok",
              accountEmail: "private@example.test",
              planLabel: "Pro",
              windows: [{ label: "Weekly", usedPercent: 30, resetsAt: null }],
            },
          };
        },
      },
    },
  });
  plugin(bb);
  try {
    const [a, b] = await Promise.all([
      harness.behavior.callRpc("snapshot", null),
      harness.behavior.callRpc("snapshot", null),
    ]);
    assert.deepEqual(a, b);
    assert.equal((a as Snapshot).rows[0].windows[0].usedPercent, 30);
    await harness.behavior.callRpc("snapshot", null);
    assert.equal(calls, 1);
    assert.ok(!JSON.stringify(a).includes("private@example.test"));
    await harness.behavior.callRpc("save", {
      refreshSeconds: 60,
      onlyAuthenticated: true,
      providers: { codex: { enabled: true, windows: ["Weekly"] } },
    });
    const reloaded = await harness.lifecycle.reload(plugin);
    try {
      assert.equal(
        (
          (await reloaded.harness.behavior.callRpc("options", null)) as {
            refreshSeconds: number;
          }
        ).refreshSeconds,
        60,
      );
    } finally {
      await reloaded.harness.lifecycle.dispose();
    }
  } finally {
    await harness.lifecycle.dispose();
  }
});
test("handles failures without leaking provider errors and validates options", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: {
        list: async () => [],
      },
      system: {
        usageLimits: async () => {
          throw new Error("secret provider transport detail");
        },
      },
    },
  });
  plugin(bb);
  try {
    const result = (await harness.behavior.callRpc(
      "snapshot",
      null,
    )) as Snapshot;
    assert.equal(result.updatedAt, null);
    assert.ok(result.error);
    assert.ok(!result.error.includes("secret"));
    await assert.rejects(() =>
      harness.behavior.callRpc("save", { refreshSeconds: 1 }),
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("refreshes at reset and recovers from failure before the 30-minute interval", async () => {
  const originalNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  let calls = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: {
        list: async () => [],
      },
      system: {
        usageLimits: async () => {
          calls++;
          if (calls === 2) throw new Error("offline");
          return {
            codex: {
              status: "ok",
              accountEmail: null,
              planLabel: null,
              windows: [
                {
                  label: "Session",
                  usedPercent: calls === 1 ? 90 : 5,
                  resetsAt: new Date(now + 120_000).toISOString(),
                },
              ],
            },
          };
        },
      },
    },
  });
  plugin(bb);
  try {
    await harness.behavior.callRpc("snapshot", null);
    now += 120_000;
    const failed = (await harness.behavior.callRpc(
      "snapshot",
      null,
    )) as Snapshot;
    assert.equal(calls, 2);
    assert.ok(failed.error);
    assert.equal(failed.rows[0].windows[0].usedPercent, 90);
    now += 30_000;
    await harness.behavior.callRpc("snapshot", null);
    assert.equal(calls, 2);
    now += 30_000;
    const recovered = (await harness.behavior.callRpc(
      "snapshot",
      null,
    )) as Snapshot;
    assert.equal(calls, 3);
    assert.equal(recovered.error, null);
    assert.equal(recovered.rows[0].windows[0].usedPercent, 5);
  } finally {
    Date.now = originalNow;
    await harness.lifecycle.dispose();
  }
});

test("aborts provider requests on disposal", async () => {
  let signal: AbortSignal | undefined;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: {
        list: async () => [],
      },
      system: {
        usageLimits: async (args) => {
          signal = args?.signal;
          return {};
        },
      },
    },
  });
  plugin(bb);
  await harness.behavior.callRpc("snapshot", null);
  assert.equal(signal?.aborted, false);
  await harness.lifecycle.dispose();
  assert.equal(signal?.aborted, true);
});

test("keeps stale windows visible without changing their observation time", async () => {
  const originalNow = Date.now;
  const observedAt = 1_800_000_000_000;
  let now = observedAt;
  Date.now = () => now;
  let catalogCalls = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: {
        list: async () => {
          catalogCalls++;
          throw new Error("catalog unavailable");
        },
      },
      system: {
        usageLimits: async () => {
          const calls = (now - observedAt) / 60_000;
          const ok = (usedPercent: number) => ({
            status: "ok",
            planLabel: null,
            windows: [{ label: "Weekly", usedPercent, resetsAt: null }],
          });
          const gemini = calls === 30 || calls === 31 ? {} : { "acp-antigravity-cli": ok(10) };
          return { codex: ok(calls), ...gemini };
        },
      },
    },
  });
  plugin(bb);
  const snapshot = async () => (await harness.behavior.callRpc("snapshot", null)) as Snapshot;
  try {
    await snapshot();
    assert.equal(catalogCalls, 0);
    now += 30 * 60_000;
    const stale = await snapshot();
    assert.equal(stale.updatedAt, now);
    assert.equal(stale.rows[0].windows[0].usedPercent, 30);
    assert.deepEqual(visibleRows(stale.rows, optionsSchema.parse({}))[1], {
      id: "acp-antigravity-cli",
      status: "error",
      plan: null,
      observedAt,
      windows: [{ label: "Weekly", usedPercent: 10, resetsAt: null }],
    });
    now += 60_000;
    assert.equal((await snapshot()).rows[1].observedAt, observedAt);
    now += 60_000;
    const fresh = await snapshot();
    assert.equal(fresh.rows[1].status, "ok");
    assert.equal(fresh.rows[1].observedAt, undefined);
    assert.equal(catalogCalls, 2);
  } finally {
    Date.now = originalNow;
    await harness.lifecycle.dispose();
  }
});

test("retries stale post-reset ok windows on a short interval until a fresh window arrives", async () => {
  const originalNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  const firstReset = new Date(now + 120_000).toISOString();
  let calls = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: {
        list: async () => [],
      },
      system: {
        usageLimits: async () => {
          calls++;
          return {
            codex: {
              status: "ok",
              accountEmail: null,
              planLabel: null,
              windows: [
                {
                  label: "Session",
                  usedPercent: calls < 3 ? 95 : 10,
                  resetsAt: calls < 3 ? firstReset : new Date(now + 3_600_000).toISOString(),
                },
              ],
            },
          };
        },
      },
    },
  });
  plugin(bb);
  try {
    await harness.behavior.callRpc("snapshot", null);
    assert.equal(calls, 1);
    now += 120_000;
    await harness.behavior.callRpc("snapshot", null);
    assert.equal(calls, 2);
    now += 30_000;
    await harness.behavior.callRpc("snapshot", null);
    assert.equal(calls, 2);
    now += 30_000;
    const fresh = (await harness.behavior.callRpc("snapshot", null)) as Snapshot;
    assert.equal(calls, 3);
    assert.equal(fresh.rows[0].windows[0].usedPercent, 10);
    now += 60_000;
    await harness.behavior.callRpc("snapshot", null);
    assert.equal(calls, 3);
  } finally {
    Date.now = originalNow;
    await harness.lifecycle.dispose();
  }
});

test("falls back to default options on corrupted KV value without overwriting it", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "provider-limits" });
  plugin(bb);
  try {
    await bb.storage.kv.set("options", { refreshSeconds: "broken" });
    const opts = (await harness.behavior.callRpc("options", null)) as { refreshSeconds: number };
    assert.equal(opts.refreshSeconds, optionsSchema.parse({}).refreshSeconds);
    assert.deepEqual(await bb.storage.kv.get("options"), { refreshSeconds: "broken" });
  } finally {
    await harness.lifecycle.dispose();
  }
});

test("uses Cursor only when Grok is missing and enabled", async () => {
  const cursor = {
    id: "acp-grok", status: "ok", plan: "Cursor", source: "cursor",
    windows: [{ label: "Cursor plan", usedPercent: 12, resetsAt: null }],
  } as const;
  for (const scenario of ["missing", "not_installed", "disabled", "ok", "unauthenticated", "error"] as const) {
    const { bb, harness } = createFakePluginHost({
      pluginId: "provider-limits",
      sdk: {
        providers: { list: async () => [] },
        system: {
          usageLimits: async () => {
            if (scenario === "missing") return {} as Record<string, never>;
            const status = scenario === "disabled" ? "not_installed" : scenario;
            return { "acp-grok": {
              status, accountEmail: null, planLabel: "Grok", message: "Unavailable",
              windows: [{ label: "Weekly", usedPercent: 60, resetsAt: null }],
            } };
          },
        },
      },
    });
    try {
      if (scenario === "disabled") {
        await bb.storage.kv.set("options", { providers: { "acp-grok": { enabled: false, windows: null } } });
      }
      let reads = 0;
      registerLimits(bb, async () => {
        reads++;
        return { ...cursor, windows: [...cursor.windows] };
      });
      const { rows } = await harness.behavior.callRpc("snapshot", null) as Snapshot;
      const fallback = scenario === "missing" || scenario === "not_installed";
      assert.equal(reads, fallback ? 1 : 0, scenario);
      assert.equal(rows.length, 1, scenario);
      if (fallback) assert.deepEqual(rows[0], cursor);
      if (scenario === "disabled") {
        await harness.behavior.callRpc("save", optionsSchema.parse({}));
        const next = await harness.behavior.callRpc("snapshot", null) as Snapshot;
        assert.deepEqual(next.rows, [cursor]);
      }
      if (scenario === "ok") assert.equal(rows[0].windows[0].label, "Weekly");
    } finally {
      await harness.lifecycle.dispose();
    }
  }
});

test("refreshes only due providers, isolates retries and keeps observation times", async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const calls: (string | undefined)[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: { list: async () => [] },
      system: { usageLimits: async args => {
        calls.push(args?.providerId);
        if (calls.length === 2) throw new Error("offline");
        const ok = { status: "ok", accountEmail: null, planLabel: null,
          windows: [{ label: "Week", usedPercent: calls.length, resetsAt: null }] };
        // Ignore the filter like an older host: non-due rows must still stay intact.
        return { codex: ok, claude: ok };
      } },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const snapshot = async () => await harness.behavior.callRpc("snapshot", null) as Snapshot;
  const provider = { enabled: true, windows: null };
  const save = (refreshSeconds: number) => harness.behavior.callRpc("save", {
    refreshSeconds: 3600, providers: { codex: { ...provider, refreshSeconds }, claude: provider },
  });
  await assert.rejects(save(29));
  await save(300);
  const initial = await snapshot();
  now += 299_000;
  await snapshot();
  assert.deepEqual(calls, [undefined]);
  now += 1000;
  const partial = await snapshot();
  assert.equal(partial.error, null);
  assert.deepEqual(partial.rows.map(r => r.status), ["error", "ok"]);
  now += 60_000;
  const recovered = await snapshot();
  assert.deepEqual(calls, [undefined, "codex", "codex"]);
  assert.deepEqual(recovered.rows.map(r => r.windows[0].usedPercent), [3, 1]);
  assert.equal(recovered.rows[1].observedAt, initial.updatedAt);
  await save(30);
  now += 30_000;
  await Promise.all([snapshot(), snapshot()]);
  assert.deepEqual(calls, [undefined, "codex", "codex", "codex"]);
});

test("a stale settings window cannot overwrite a saved interval", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "provider-limits" });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const options = async () => await harness.behavior.callRpc("options", null) as Options;
  const first = await options();
  const second = await options();
  const codex = { enabled: true, windows: null, refreshSeconds: 300 };
  await harness.behavior.callRpc("save", { ...first, providers: { codex } });
  await assert.rejects(harness.behavior.callRpc("save", { ...second, iconSize: 44 }));
  assert.deepEqual((await options()).providers.codex, codex);
});

test("manual refresh coalesces clicks and moves only the requested deadline", async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const calls: (string | undefined)[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: { list: async () => [] },
      system: { usageLimits: async args => {
        calls.push(args?.providerId);
        const ok = { status: "ok", accountEmail: null, planLabel: null,
          windows: [{ label: "Week", usedPercent: calls.length, resetsAt: null }] };
        return { codex: ok, claude: ok };
      } },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  plugin(bb);
  const initial = await harness.behavior.callRpc("snapshot", null) as Snapshot;
  now += 10_000;
  const refresh = async () => await harness.behavior.callRpc("refresh", "codex") as Snapshot;
  const [a,b] = await Promise.all([refresh(),refresh()]);
  assert.deepEqual(a,b);
  assert.deepEqual(calls, [undefined,"codex"]);
  assert.deepEqual(a.rows.map(r=>r.windows[0].usedPercent),[2,1]);
  assert.equal(a.nextAt?.codex, now+1800000);
  assert.equal(a.nextAt?.claude, initial.nextAt?.claude);
});
