import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLimits } from "../server";
import { publicOptions } from "../model";
import { move, ordered } from "../order";

test("drop positions use the target edge, ignoring no-ops and foreign IDs", () => {
  const ids = ["a", "b", "c"];
  assert.deepEqual(move(ids, "a", "c", true), ["b", "c", "a"]);
  assert.deepEqual(move(ids, "c", "a", false), ["c", "a", "b"]);
  assert.deepEqual(move(ids, "a", "c", false), ["b", "a", "c"]);
  assert.deepEqual(move(ids, "c", "a", true), ["a", "c", "b"]);
  assert.equal(move(ids, "a", "b", false), undefined);
  assert.equal(move(ids, "b", "b", true), undefined);
  assert.equal(move(ids, "a", "starimg", true), undefined);
  assert.deepEqual(ids, ["a", "b", "c"]);
});

test("hidden providers keep their slots and new ones follow saved rows in discovery order", () => {
  const order = move(["b", "a", "c"], "c", "b", false, ["b", "missing", "a"]);
  assert.deepEqual(order, ["c", "missing", "b", "a"]);
  const rows = ["a", "new", "b", "c", "another"].map((id) => ({ id }));
  assert.deepEqual(
    ordered(rows, order).map((r) => r.id),
    ["c", "b", "a", "new", "another"],
  );
  assert.equal(rows[0].id, "a");
  assert.deepEqual(
    ordered([...rows, { id: "missing" }], order).map((r) => r.id),
    [...order!, "new", "another"],
  );
});

test("both orders survive reload without editing credentials or intervals", async (t) => {
  const { bb, harness } = createFakePluginHost({ pluginId: "provider-limits" });
  const start = (host: typeof bb) => registerLimits(host, async () => null);
  start(bb);
  t.after(() => harness.lifecycle.dispose());
  const keys = ["starimg", "starimg:12345678-1234-4000-8000-123456789012"].map((id, i) => ({
    id,
    name: "Same",
    color: "#22c55e",
    enabled: true,
    accessCode: "test-" + i,
  }));
  await harness.behavior.setSettings({ starimgAccessKey: JSON.stringify(keys) });
  const before = publicOptions.parse(await harness.behavior.callRpc("options", null));
  const providerOrder = ["codex", "acp-grok"];
  const starimgOrder = keys.map((k) => k.id).reverse();
  const providers = { codex: { enabled: true, windows: null, refreshSeconds: 300 } };
  await harness.behavior.callRpc("save", { ...before, providers, providerOrder, starimgOrder });
  await assert.rejects(harness.behavior.callRpc("save", { ...before, providerOrder: [] }));
  const reloaded = await harness.lifecycle.reload(start);
  t.after(() => reloaded.harness.lifecycle.dispose());
  const saved = publicOptions.parse(await reloaded.harness.behavior.callRpc("options", null));
  assert.deepEqual(saved.providerOrder, providerOrder);
  assert.deepEqual(saved.starimgOrder, starimgOrder);
  assert.deepEqual(saved.providers, providers);
  assert.deepEqual(saved.starimgKeys, before.starimgKeys);
  assert.deepEqual(
    ordered(saved.starimgKeys!, saved.starimgOrder).map((k) => k.id),
    starimgOrder,
  );
  assert.ok(!JSON.stringify(saved).includes("test-"));
  await reloaded.harness.behavior.callRpc("save", { ...saved, keyEdits: saved.starimgKeys!.slice(0, 1) });
  const after = publicOptions.parse(await reloaded.harness.behavior.callRpc("options", null));
  assert.deepEqual(after.starimgOrder, ["starimg"]);
  assert.deepEqual(after.providerOrder, providerOrder);
});
