import { test } from "node:test";
import assert from "node:assert/strict";
import { activity, tree, badges, mrUrl, soloRoots, ownership } from "../task-board-model";

const threads = [
  { id: "root", displayTitle: "Root", status: "active" },
  { id: "other", displayTitle: "Other", status: "idle" },
  { id: "child", displayTitle: "Child", parentThreadId: "root", status: "idle" },
  { id: "leaf", displayTitle: "Leaf", parentThreadId: "child", status: "active", hasPendingInteraction: true },
];
test("a nested interaction wins, an idle approval remains when it clears", () => {
  const all = tree(["root"], threads);
  assert.deepEqual(
    all.map(t => t.id),
    ["root", "child", "leaf"],
  );
  const run = { step: "approval", coordinator: "child", author: "root" };
  assert.equal(activity(all, run).primary, "leaf");
  const clear = all.map(t => ({ ...t, hasPendingInteraction: false }));
  assert.equal(activity(clear, run).primary, "child");
  assert.equal(activity(clear, run).reason, "Согласовать план");
  assert.equal(activity(clear).reason, "");
  assert.equal(activity(clear).running, true);
});

test("deduplicate exact addresses, respect group priority and reject unrelated links", () => {
  const mr = "https://git.example/group/api/-/merge_requests/1",
    jira = "https://example.org/browse/A-1";
  const links = [mr, jira, mr, "https://example.org/browse/A-2", "javascript:alert(1)"];
  assert.deepEqual(
    badges("A-1", links, [], [], false).map(b => b.url),
    [jira, mr],
  );
  assert.deepEqual(
    badges("A-1", links, [], [], true).map(b => b.url),
    [mr, jira],
  );
});

test("Jira fallback is instance-specific, a shared issue key never crosses instances", () => {
  const appearance = { instance: "https://jira.example" };
  const wrong = {
    key: "DEV-1",
    url: "https://other.example/browse/DEV-1",
    workflowStatus: { id: "done", name: "Done", category: "completed" },
  };
  const link = badges("DEV-1", [], [wrong], [], false, appearance);
  assert.deepEqual(
    link.map(b => b.url),
    ["https://jira.example/browse/DEV-1"],
  );
  assert.ok(!link[0].done);
  assert.deepEqual(badges("local", [], [], [], false, appearance), []);
  assert.equal(badges("DEV-1", [], [{ ...wrong, url: link[0].url }], [], false, appearance)[0].done, true);
});

test("focus excludes pinned subtrees and keeps the group of an unpinned parent", () => {
  const items = [
    ...threads,
    { id: "p", displayTitle: "Pinned", status: "idle", isPinned: true },
    { id: "q", displayTitle: "Q", status: "idle", parentThreadId: "p" },
  ];
  assert.deepEqual(soloRoots(["leaf", "p", "q", "missing"], items), [{ id: "leaf", root: threads[0] }]);
});
test("shared pipeline participants require explicit links, including implicit authors", () => {
  assert.equal(
    ownership([
      ["author", "author"],
      ["coordinator", "author"],
    ]).get("author"),
    2,
  );
  const mr = { hostname: "git.example", project: "g/repo", iid: 1, state: "merged", pipeline: "ok", stale: false };
  assert.equal(mrUrl({ ...mr, hostname: "other@git.example" }), "");
  assert.equal(mrUrl({ ...mr, project: "g/../repo" }), "");
});

test("executor transitions keep a task out of the idle group", () => {
  for (const status of ["starting", "pending", "stopping", "active"]) {
    assert.equal(activity([{ ...threads[0], status }]).running, true, status);
  }
  assert.equal(activity([{ ...threads[0], status: "idle" }]).running, false);
});
