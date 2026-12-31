import { starimgSession } from "../starimg";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLimits } from "../server";
import { optionsSchema, publicOptions, visibleRows, type Snapshot } from "../model";

test("Starimg is independent of OpenCode and clears its balance when the secret changes", async (t) => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: { list: async () => [] },
      system: { usageLimits: async () => ({
        "acp-opencode": { status: "ok", accountEmail: null, planLabel: "Go",
          windows: [{ label: "Weekly", usedPercent: 33, resetsAt: null }] },
      }) },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  registerLimits(bb, async () => null);
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push(path);
    const cookie = new Headers(init.headers).get("cookie");
    if (path === "/telemetry" && cookie?.includes("session=private")) {
      return Response.json({ ok: true, balance: { ok: true, token_limit: "100000000", used_tokens: 132630 } });
    }
    if (!init.body) return new Response('<input name="csrf_token" value="nonce">', {
      headers: { "Set-Cookie": "csrf=nonce; HttpOnly" },
    });
    if (cookie !== "csrf=nonce" || String(init.body).indexOf("access_code=private") < 0 ||
        !String(init.body).includes("csrf_token=nonce")) return new Response("", { status: 401 });
    return new Response("", { headers: { "Set-Cookie": "session=private; HttpOnly" } });
  });
  const snapshot = async () => await harness.behavior.callRpc("snapshot", null) as Snapshot;
  assert.equal((await snapshot()).rows.length, 1);
  assert.deepEqual(calls, []);
  await harness.behavior.setSettings({ starimgAccessKey: "private" });
  const result = await snapshot();
  assert.deepEqual(visibleRows(result.rows, optionsSchema.parse({})).map(r => r.id), ["acp-opencode", "starimg"]);
  assert.deepEqual(result.rows[1].windows[0], {
    label: "Токены", usedPercent: 0.13263, resetsAt: null,
    tokens: { total: 100000000, used: 132630 },
  });
  assert.equal(JSON.stringify(result).includes("private"), false);
  await harness.behavior.callRpc("save", optionsSchema.parse({
    providers: { starimg: { enabled: false, windows: null } },
  }));
  assert.equal((await snapshot()).rows.length, 1);
  await harness.behavior.callRpc("save", optionsSchema.parse({}));
  await harness.behavior.setSettings({ starimgAccessKey: "invalid" });
  assert.equal((await snapshot()).rows[1].status, "unauthenticated");
  await harness.behavior.setSettings({ starimgAccessKey: null });
  assert.equal((await snapshot()).rows.length, 1);
  assert.deepEqual(calls, ["/", "/", "/telemetry", "/", "/"]);
});

const loginForm = () => new Response('<input name="csrf_token" value="nonce">');
const session = () => new Response(null, { headers: { "Set-Cookie": "session=test; HttpOnly" } });
const balance = () => Response.json({ ok: true, balance: { ok: true, token_limit: 200, used_tokens: 50 } });
const denied = () => new Response(null, { status: 401 });

test("Starimg reuses its session, renews it once on expiry and hides transport errors", async (t) => {
  const replies = [loginForm, session, balance, denied, loginForm, session, balance];
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    const reply = replies.shift();
    if (!reply) throw new Error("private");
    return reply();
  });
  const read = starimgSession(async () => "private");
  const signal = new AbortController().signal;
  assert.equal((await read(signal))?.windows[0].usedPercent, 25);
  assert.equal((await read(signal))?.status, "ok");
  assert.equal(fetch.mock.calls[3].arguments[0], "https://ai.starimg.ru/telemetry");
  assert.deepEqual(await read(signal), { id: "starimg", status: "error", plan: null, windows: [] });
});

test("Starimg recovers on the next refresh after a rejected login", async (t) => {
  const replies = [loginForm, denied, loginForm, session, balance];
  t.mock.method(globalThis, "fetch", async () => replies.shift()!());
  const read = starimgSession(async () => "private");
  const signal = new AbortController().signal;
  assert.equal((await read(signal))?.status, "unauthenticated");
  assert.equal((await read(signal))?.status, "ok");
});

test("secret storage failures stay local to Starimg", async () => {
  const read = starimgSession(async () => { throw new Error("private"); });
  assert.deepEqual(await read(new AbortController().signal), {
    id: "starimg", status: "error", plan: null, windows: [],
  });
});

test("keeps the existing key, isolates balances and removes a key without exposing secrets", async t => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: { providers: { list: async () => [] }, system: { usageLimits: async () => ({}) } },
  });
  t.after(() => harness.lifecycle.dispose());
  registerLimits(bb, async () => null);
  const call = (method: string, input: unknown = null) => harness.behavior.callRpc(method, input);
  await harness.behavior.setSettings({ starimgAccessKey: "[broken" });
  const { keyRevision, ...withoutKeys } = publicOptions.parse(await call("options"));
  assert.ok(keyRevision);
  assert.deepEqual(withoutKeys, optionsSchema.parse({}));
  await harness.behavior.setSettings({ starimgAccessKey: "legacy-secret" });
  const initial = publicOptions.parse(await call("options"));
  assert.ok(initial.starimgKeys);
  assert.equal(initial.starimgKeys[0].name, "Neon");
  assert.ok(!JSON.stringify(initial).includes("legacy-secret"));
  const keys = [initial.starimgKeys[0], {
    id: "starimg:12345678-1234-4000-8000-123456789012", name: "GPT",
    color: "#ec4899", enabled: true, accessCode: "second-secret",
  }];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.body) {
      const code = (init.body as URLSearchParams).get("access_code");
      if (code === "expired") return denied();
      return new Response(null, { headers: { "Set-Cookie": "session=" + code } });
    }
    if (!url.endsWith("/telemetry")) return loginForm();
    const cookie = new Headers(init.headers).get("cookie");
    const used = cookie === "session=legacy-secret" ? 11 : cookie === "session=second-secret" ? 88 : null;
    return Response.json({ ok: true, balance: { ok: true, token_limit: 100, used_tokens: used } });
  });
  await call("save", { ...initial, keyEdits: keys });
  const snapshot = async () => (await call("snapshot") as Snapshot).rows;
  assert.deepEqual((await snapshot()).map(r => r.windows[0].usedPercent), [11, 88]);
  const saved = publicOptions.parse(await call("options"));
  assert.ok(saved.starimgKeys);
  assert.ok(!JSON.stringify([saved, await snapshot(), await bb.storage.kv.get("options")]).includes("-secret"));
  const [first, second] = saved.starimgKeys;
  await assert.rejects(call("save", { ...initial, keyEdits: [first] }));
  assert.deepEqual(await call("options"), saved);
  await assert.rejects(call("save", { ...saved, keyEdits: [first, { ...second, accessCode: "legacy-secret" }] }));
  assert.deepEqual(await call("options"), saved);
  await call("save", { ...saved, keyEdits: [{ ...first, enabled: false }, { ...second, name: "Blue" }] });
  const single = await snapshot();
  assert.deepEqual(single.map(r => r.id), [second.id]);
  assert.equal(single[0].account?.name, "Blue");
  assert.equal(single[0].account?.color, "#ec4899");
  await call("save", { ...publicOptions.parse(await call("options")), keyEdits: [first, { ...second, accessCode: "expired" }] });
  const mixed = await snapshot();
  assert.deepEqual(mixed.map(r => r.status), ["ok", "unauthenticated"]);
  assert.deepEqual(visibleRows(mixed, saved).map(r => r.id), ["starimg"]);
  await call("save", { ...publicOptions.parse(await call("options")), keyEdits: [first] });
  assert.deepEqual((await snapshot()).map(r => r.id), ["starimg"]);
  const reloaded = await harness.lifecycle.reload(host => registerLimits(host, async () => null));
  t.after(() => reloaded.harness.lifecycle.dispose());
  const restored = publicOptions.parse(await reloaded.harness.behavior.callRpc("options", null));
  assert.deepEqual(restored.starimgKeys, [first]);
});

test("Starimg refreshes all keys together without polling OpenCode", async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  let primary = 0;
  let telemetry = 0;
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: {
      providers: { list: async () => [] },
      system: { usageLimits: async () => {
        primary++;
        return { "acp-opencode": { status: "ok", accountEmail: null, planLabel: null,
          windows: [{ label: "Week", usedPercent: 10, resetsAt: null }] } };
      } },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  registerLimits(bb, async () => null);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.body) return session();
    if (!url.endsWith("/telemetry")) return loginForm();
    telemetry++;
    return balance();
  });
  const initial = publicOptions.parse(await harness.behavior.callRpc("options", null));
  await harness.behavior.callRpc("save", {
    ...initial,
    providers: { starimg: { enabled: true, windows: null, refreshSeconds: 60 } },
    keyEdits: ["Neon","GPT"].map(name => ({
      name, id: "starimg:" + crypto.randomUUID(), accessCode: "test-" + name, enabled: true, color: "#22c55e",
    })),
  });
  const snapshot = async () => await harness.behavior.callRpc("snapshot", null) as Snapshot;
  const first = await snapshot();
  assert.equal(telemetry, 2);
  now += 59_000;
  await snapshot();
  assert.equal(telemetry, 2);
  now += 1000;
  const second = await snapshot();
  assert.equal(primary, 1);
  assert.equal(telemetry, 4);
  assert.equal(second.rows[0].observedAt, first.updatedAt);
  assert.equal(second.rows.length, 3);
});

async function starimgHost(t: TestContext) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "provider-limits",
    sdk: { providers: { list: async () => [] }, system: { usageLimits: async () => ({}) } },
  });
  t.after(() => harness.lifecycle.dispose());
  registerLimits(bb, async () => null);
  await harness.behavior.setSettings({ starimgAccessKey: "test" });
  return {
    snapshot: async () => await harness.behavior.callRpc("snapshot", null) as Snapshot,
    save: (input: unknown) => harness.behavior.callRpc("save", input),
  };
}

test("disabling Starimg discards a pending balance and re-enabling fetches fresh data", async t => {
  const { snapshot, save } = await starimgHost(t);
  let release!: () => void;
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.body) return session();
    if (!url.endsWith("/telemetry")) return loginForm();
    calls++;
    ready();
    await blocked;
    return balance();
  });
  const pending = snapshot();
  await started;
  await save({ providers: { starimg: { enabled: false, windows: null } } });
  release();
  assert.deepEqual((await pending).rows, []);
  assert.deepEqual((await snapshot()).rows, []);
  await save({});
  assert.equal((await snapshot()).rows.length, 1);
  assert.equal(calls, 2);
});

test("failed Starimg refresh marks the previous balance stale", async t => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const { snapshot } = await starimgHost(t);
  const replies = [loginForm, session, balance, () => new Response(null, {status: 503})];
  t.mock.method(globalThis, "fetch", async () => replies.shift()!());
  const first = await snapshot();
  now += 1_800_000;
  const stale = await snapshot();
  assert.equal(stale.rows[0].status, "error");
  assert.equal(stale.rows[0].observedAt, first.updatedAt);
  assert.deepEqual(stale.rows[0].windows[0].tokens, { total: 200, used: 50 });
});
