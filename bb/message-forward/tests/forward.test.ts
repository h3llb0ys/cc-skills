import assert from "node:assert/strict";
import test from "node:test";
import type { PluginSidebarProject, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import {
  buildFallbackThreadHref,
  buildMessageLink,
  deliverToComposer,
  tryCompleteDelivery,
  type ComposerLike,
} from "../forward.ts";
import { buildThreadTree, getThreadRows, getThreadRowsFromTree } from "../thread-tree.ts";

function makeThread(overrides: Partial<PluginSidebarThread> & { id: string; projectId: string; displayTitle: string }): PluginSidebarThread {
  return {
    href: `/projects/${overrides.projectId}/threads/${overrides.id}`,
    parentThreadId: null,
    isHidden: false,
    isArchived: false,
    updatedAt: 100,
    ...overrides,
  } as PluginSidebarThread;
}

test("builds fallback URLs for personal and project threads and attaches message hash", () => {
  assert.equal(buildFallbackThreadHref("thr_1", "proj_personal"), "/threads/thr_1");
  assert.equal(buildFallbackThreadHref("thr_2", "proj_work"), "/projects/proj_work/threads/thr_2");
  assert.equal(
    buildMessageLink("/projects/proj_work/threads/thr_2", 42, "http://127.0.0.1:4173"),
    "http://127.0.0.1:4173/projects/proj_work/threads/thr_2#msg=42",
  );
  assert.equal(buildMessageLink("/threads/thr_1", 0, "http://127.0.0.1:4173"), null);
  assert.equal(buildMessageLink(null, 5, "http://127.0.0.1:4173"), null);
});

test("waits for delayed composer mount, inserts once, and ignores focus failure after insert", () => {
  const destination = {
    threadId: "thr_target",
    content: "forwarded text",
    mode: "text" as const,
    source: { id: "msg_1" },
  };
  assert.equal(tryCompleteDelivery(destination, "thr_other", []), "waiting");
  assert.equal(tryCompleteDelivery(destination, "thr_target", []), "waiting");

  const calls: string[] = [];
  const composer: ComposerLike = {
    scope: { kind: "thread", threadId: "thr_target" },
    insert(content) {
      calls.push(`insert:${content}`);
    },
    focus() {
      calls.push("focus");
      throw new Error("focus denied");
    },
  };
  assert.equal(tryCompleteDelivery(destination, "thr_target", [composer]), "delivered");
  assert.deepEqual(calls, ["insert:forwarded text", "focus"]);
});

test("reports insert-failed for retry when composer.insert throws without calling focus", () => {
  let focused = false;
  const failing: ComposerLike = {
    scope: { kind: "thread", threadId: "thr_target" },
    insert() {
      throw new Error("editor not ready");
    },
    focus() {
      focused = true;
    },
  };
  assert.equal(deliverToComposer(failing, "payload"), false);
  assert.equal(focused, false);

  const inserted: string[] = [];
  const recovered: ComposerLike = {
    scope: { kind: "thread", threadId: "thr_target" },
    insert(content) {
      inserted.push(content);
    },
    focus() {
      focused = true;
    },
  };
  assert.equal(deliverToComposer(recovered, "payload"), true);
  assert.deepEqual(inserted, ["payload"]);
  assert.equal(focused, true);
});

test("builds thread tree once and filters, expands, and paginates rows", () => {
  const projects: PluginSidebarProject[] = [
    { id: "proj_a", name: "Alpha" } as PluginSidebarProject,
    { id: "proj_b", name: "Beta" } as PluginSidebarProject,
  ];
  const threads: PluginSidebarThread[] = [
    makeThread({ id: "t_root", projectId: "proj_a", displayTitle: "Root task", updatedAt: 300 }),
    makeThread({ id: "t_child", projectId: "proj_b", parentThreadId: "t_root", displayTitle: "Child review", updatedAt: 250 }),
    makeThread({ id: "t_other", projectId: "proj_b", displayTitle: "Other", updatedAt: 200 }),
    makeThread({ id: "t_arch", projectId: "proj_a", displayTitle: "Archived", isArchived: true, updatedAt: 400 }),
    makeThread({ id: "t_hid", projectId: "proj_a", displayTitle: "Hidden", isHidden: true, updatedAt: 400 }),
  ];

  const tree = buildThreadTree(threads, projects);
  const collapsed = getThreadRowsFromTree(tree, {
    sourceId: "t_other",
    search: "",
    expanded: new Set(),
    rootLimit: 10,
  });
  assert.deepEqual(collapsed.rows.map(row => row.thread.id), ["t_root"]);
  assert.equal(collapsed.rows[0].hasChildren, true);
  assert.equal(collapsed.hasMore, false);

  const expanded = getThreadRowsFromTree(tree, {
    sourceId: "t_other",
    search: "",
    expanded: new Set(["t_root"]),
    rootLimit: 10,
  });
  assert.deepEqual(expanded.rows.map(row => [row.thread.id, row.depth, row.otherProjectName]), [
    ["t_root", 0, undefined],
    ["t_child", 1, "Beta"],
  ]);

  const searched = getThreadRows(threads, projects, {
    sourceId: "t_root",
    search: "child",
    expanded: new Set(),
    rootLimit: 10,
  });
  assert.deepEqual(searched.rows.map(row => row.thread.id), ["t_root", "t_child"]);

  const paged = getThreadRowsFromTree(tree, {
    sourceId: "t_none",
    search: "",
    expanded: new Set(),
    rootLimit: 1,
  });
  assert.equal(paged.rows.length, 1);
  assert.equal(paged.hasMore, true);
});
