import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerLimits } from "../server";
import { publicOptions } from "../model";

test("BB plugin files keep legacy Starimg keys without registering a Configuration field", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "provider-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "files");
  await mkdir(dir, { mode: 0o700 });
  await mkdir(join(root, "secrets"));
  await writeFile(join(root, "secrets", "starimgAccessKey"), "old-secret", { mode: 0o600 });
  const { bb, harness } = createFakePluginHost({ pluginId: "provider-limits" });
  t.after(() => harness.lifecycle.dispose());
  Object.assign(bb.storage, { experimental_directory: () => dir });
  const define = t.mock.method(bb.settings, "define");
  registerLimits(bb, async () => null);
  assert.equal(define.mock.callCount(), 0);
  const options = async () => publicOptions.parse(await harness.behavior.callRpc("options", null));
  const publish = t.mock.method(bb.realtime, "publish");
  const initial = await options();
  assert.equal(initial.starimgKeys?.[0].name, "Neon");
  assert.ok(!JSON.stringify(initial).includes("old-secret"));
  await harness.behavior.callRpc("save", {
    ...initial,
    keyEdits: [{ ...initial.starimgKeys![0], name: "Test" }],
  });
  assert.equal((await stat(join(dir, "starimg.json"))).mode & 0o777, 0o600);
  assert.equal(publish.mock.callCount(), 1);
  const saved = await options();
  assert.equal(saved.starimgKeys?.[0].name, "Test");
  await harness.behavior.callRpc("save", { ...saved, keyEdits: [] });
  const empty = await options();
  assert.deepEqual(empty.starimgKeys, []);
  await writeFile(join(dir, "starimg.json"), "corrupt");
  assert.equal((await options()).starimgKeys, undefined);
  await assert.rejects(harness.behavior.callRpc("save", { ...empty, keyEdits: [] }));
});

test("a concurrent read cannot attach the new revision to an old key list", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "provider-limits" });
  t.after(() => harness.lifecycle.dispose());
  let notify!: () => void;
  let code = "first";
  let release!: () => void;
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(bb.settings, "define", () => ({
    onChange(fn: () => void) { notify = fn; },
    async get() {
      const starimgAccessKey = code;
      started();
      await blocked;
      return { starimgAccessKey };
    },
  }));
  registerLimits(bb, async () => null);
  const pending = harness.behavior.callRpc("options", null);
  await reading;
  code = "second";
  notify();
  release();
  const old = publicOptions.parse(await pending);
  const current = publicOptions.parse(await harness.behavior.callRpc("options", null));
  assert.notEqual(old.keyRevision, current.keyRevision);
});
