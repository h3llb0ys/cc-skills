import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./host";

test("A creates, B reports, manual status is visible from A, stale B fails", async t => {
  const { tool, harness } = setup(t);
  const { id } = await tool("create", { title: "Analyze" });
  const link = { kind: "thread", threadId: "b", role: "research" };
  await tool("link", { id, expectedRevision: 1, link });
  await tool("link", { id, expectedRevision: 2, link: { kind: "report", threadId: "b", path: "docs/a.md" } });
  const result = await tool("update", { id, expectedRevision: 3, patch: { summary: "OK", status: "review" }, messageSeq: 42 }, "b");
  assert.deepEqual(result.decision, { threadId: "b", messageSeq: 42 });
  assert.equal(result.links[2].environmentId, "env");
  const input = { projectId: "p", id, expectedRevision: 4, status: "done" };
  await assert.rejects(harness.callRpc("status", { ...input, summary: "" }));
  await harness.callRpc("status", input);
  const current = await tool("search", { id });
  assert.deepEqual(current, { ...result, revision: 5, updatedAt: current.updatedAt,
    status: "done", decision: "manual", statusChangedAt: current.statusChangedAt });
  assert.equal((await tool("search", { threadId: "b" })).items[0].status, "done");
  await assert.rejects(tool("update", { id, expectedRevision: 4, patch: { status: "active" } }, "b"), /конфликт/i);
  assert.deepEqual(harness.inspection.experimental_rpcInvalidations, Array(5).fill(["research:list"]));
  assert.deepEqual(await harness.callRpc("list", null), { questions: [current], projects: [] });
});

test("reject other projects, injected links, invalid paths and missing environments", async t => {
  const { tool } = setup(t);
  const { id } = await tool("create", { title: "Analyze" });
  const base = { id, expectedRevision: 1 };
  await assert.rejects(tool("search", { id }, "foreign"));
  await assert.rejects(tool("update", { ...base, patch: { links: [] } }));
  for (const link of [
    { kind: "thread", threadId: "foreign", role: "research" },
    { kind: "report", threadId: "hostless", path: "a" },
    ...["/etc/file", "C:\\file", "x/../a", "../a", "file:///a"].map(path => ({ kind: "report", threadId: "a", path })),
  ]) await assert.rejects(tool("link", { ...base, link }));
  assert.equal((await tool("search", { id })).revision, 1);
});

test("agent search is paged, project scoped and follows just one explicit edge", async t => {
  const { tool } = setup(t);
  const x = await tool("create", { title: "GetAggregates" });
  const y = await tool("create", { title: "bonus.count" }, "b");
  const z = await tool("create", { title: "C" }, "c");
  await tool("link", { id: x.id, expectedRevision: 1, link: { kind: "question", questionId: y.id } });
  await tool("link", { id: y.id, expectedRevision: 2, link: { kind: "question", questionId: z.id } });
  assert.equal((await tool("search", { threadId: "a" })).items.length, 2);
  for (let i = 0; i < 10; i++) await tool("create", { title: "Q" });
  assert.equal((await tool("search", {})).items.length, 10);
  assert.equal((await tool("search", { offset: 10 })).items.length, 3);
  assert.equal((await tool("search", {}, "foreign")).items.length, 0);
});

test("same thread can hold several questions, unlinking one role leaves the others", async t => {
  const { tool } = setup(t);
  const x = await tool("create", { title: "SQL" });
  await tool("create", { title: "SQL" });
  const link = { kind: "thread", threadId: "b", role: "research" };
  await tool("link", { id: x.id, expectedRevision: 1, link });
  await tool("link", { id: x.id, expectedRevision: 2, link: { ...link, role: "review" } });
  const result = await tool("link", { id: x.id, expectedRevision: 3, link, remove: true });
  assert.equal(result.links.length, 2);
  assert.equal(result.links[1].role, "review");
  assert.equal((await tool("search", { threadId: "a" })).total, 2);
  assert.equal((await tool("search", { threadId: "b" })).total, 1);
});

test("search finds the pending decision but ignores report-only thread IDs", async t => {
  const { tool } = setup(t);
  const { id } = await tool("create", { title: "SQL", status: "waiting", next: "Меняем лимит?" });
  await tool("link", { id, expectedRevision: 1, link: { kind: "report", threadId: "docs-only", path: "report.md" } });
  assert.equal((await tool("search", { query: "лимит" })).total, 1);
  assert.equal((await tool("search", { threadId: "docs-only" })).total, 0);
  assert.equal((await tool("search", { query: "docs-only" })).total, 0);
});

test("repeating an edit or link preserves the revision and does not invalidate readers", async t => {
  const { tool, harness } = setup(t);
  const q = await tool("create", { title: "SQL" });
  const base = { id: q.id, expectedRevision: 1 };
  assert.deepEqual(await tool("update", { ...base, patch: { title: " SQL " } }), q);
  assert.deepEqual(await harness.callRpc("status", { ...base, projectId: "p", status: q.status }), q);
  assert.deepEqual(await tool("link", { ...base, link: { kind: "thread", threadId: "a", role: "source" } }), q);
  assert.equal(harness.inspection.experimental_rpcInvalidations.length, 1);
});
