import { starimgSession } from "../starimg";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLimits } from "../server";
import { optionsSchema, visibleRows, type Snapshot } from "../model";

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
