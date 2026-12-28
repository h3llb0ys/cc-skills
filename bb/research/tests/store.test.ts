import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createStore } from "../store";
import { patch, openInThread, search } from "../model";

const a = { threadId: "a", title: "Analyze" };
const b = { threadId: "b", title: "Code" };
function setup(t: TestContext) {
  const { bb, harness } = createFakePluginHost({ pluginId: "research" });
  t.after(() => harness.lifecycle.dispose());
  let now = 1;
  const store = createStore(bb, () => now);
  return { bb, store, tick: () => { now += 1; } };
}

test("stale revision cannot overwrite another thread, data survives reopening", t => {
  const { store, bb, tick } = setup(t);
  const q = store.create("p", a, { title: "Analyze", next: "Measure" });
  assert.equal(q.revision, 1);
  assert.throws(() => store.get("other", q.id));
  tick();
  const linked = store.link("p", q.id, 1, { kind: "thread", role: "implementation", ...b });
  assert.equal(linked.statusChangedAt, q.statusChangedAt);
  tick();
  const updated = store.update("p", q.id, 2, { summary: "OK", status: "done" }, { threadId: "b" });
  assert.throws(() => store.update("p", q.id, 2, { status: "review" }, "manual"), /конфликт/i);
  assert.equal(updated.statusChangedAt, 3);
  assert.equal(updated.next, "Measure");
  assert.deepEqual(updated.links, linked.links);
  assert.throws(() => patch.parse({ links: [] }));
  bb.storage.database().close();
  const reopened = createStore(bb);
  assert.deepEqual(reopened.get("p", q.id), updated);
  assert.deepEqual(search(reopened.list("p"), { threadId: "a" }), [updated]);
});

test("one undirected edge, one hop, no duplicates or cross-project links", t => {
  const { store } = setup(t);
  const x = store.create("p", a, { title: "GetAggregates" });
  const y = store.create("p", b, { title: "bonus.count" });
  const z = store.create("p", b, { title: "C" });
  const other = store.create("q", a, { title: x.title });
  const related = (questionId: string) => ({ kind: "question" as const, questionId });
  for (const id of [x.id, other.id]) assert.throws(() => store.link("p", x.id, 1, related(id)));
  store.link("p", x.id, 1, related(y.id));
  assert.equal(store.link("p", y.id, 2, related(x.id)).revision, 2);
  store.link("p", y.id, 2, related(z.id));
  const rows = store.list("p");
  assert.deepEqual(search(rows, { threadId: "a" }).map(q => q.title).sort(), ["GetAggregates", "bonus.count"]);
  assert.equal(search(rows, { query: "Analyze" }).length, 2);
  assert.equal(search(rows, { threadId: "b" }).length, 3);
  assert.throws(() => store.link("p", y.id, 2, related(x.id), true));
  store.link("p", y.id, 3, related(x.id), true);
  assert.deepEqual(store.get("p", x.id).relatedIds, []);
  assert.deepEqual(store.get("p", y.id).relatedIds, [z.id]);
  assert.equal(store.get("p", x.id).revision, 3);
});

test("editing preserves status date and deferral records the decision", t => {
  const { store, tick } = setup(t);
  const q = store.create("p", a, { title: "Older", status: "done" });
  tick();
  const edited = store.update("p", q.id, 1, { summary: "Updated", status: "done" }, "manual");
  assert.equal(edited.statusChangedAt, q.statusChangedAt);
  const deferred = store.update("p", q.id, 2, { status: "deferred" }, { threadId: "a" });
  assert.equal(deferred.statusChangedAt, 2);
  assert.deepEqual(openInThread([deferred], "a"), []);
  assert.deepEqual(deferred.decision, { threadId: "a" });
});
