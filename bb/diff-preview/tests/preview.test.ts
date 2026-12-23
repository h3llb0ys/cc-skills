import assert from "node:assert/strict";
import test from "node:test";

import { patchKey, selectFallbackTarget, selectTarget } from "../git";
import {
  createPresenceTracker,
  linkPreviewPosition,
  parseTimelineFileChange,
  previewPosition,
  resolveGitThread,
} from "../hooks/hover";

const bounds = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRectReadOnly;
const viewport = { width: 800, height: 600 };

test("overlay anchors above the selected row and keeps it clickable", () => {
  const list = bounds(40, 360, 690, 170);
  const row = bounds(45, 435, 680, 25);
  assert.deepEqual(previewPosition(row, list, viewport, true), {
    left: 46, width: 678, maxHeight: 320, bottom: 169,
  });
  assert.equal(previewPosition(row, list, viewport, false)?.bottom, 247);
});

test("the preview fits a narrow viewport and flips when the list is near the top", () => {
  const list = bounds(0, 24, 360, 120);
  const row = bounds(4, 30, 352, 24);
  const mobile = { width: 360, height: 480 };
  assert.deepEqual(previewPosition(row, list, mobile, true), {
    left: 8, width: 344, maxHeight: 320, top: 58,
  });
  assert.equal(previewPosition(row, list, mobile, false)?.top, 151);
  assert.equal(previewPosition(bounds(4, 145, 352, 24), list, mobile, true), null);
});

test("the preview uses the Git comparison shown in the native list", () => {
  const mergeBase = { fileCount: 3, mergeBaseBranch: "release" };
  const workingTree = { fileCount: 1 };
  assert.deepEqual(selectTarget({ workingTree, mergeBase }), { type: "uncommitted" });
  const committed = selectTarget({ workingTree: { fileCount: 0 }, mergeBase });
  assert.deepEqual(committed, { type: "branch_committed", mergeBaseBranch: "release" });
  assert.equal(selectTarget({ workingTree: { fileCount: 0 }, mergeBase: null }), null);
  assert.ok(committed);
  assert.equal(patchKey("env", committed, "src/old\nname.go", "rev"),
    '["env",{"type":"branch_committed","mergeBaseBranch":"release"},false,"src/old\\nname.go","rev"]');
  assert.deepEqual(selectFallbackTarget({ workingTree, mergeBase }, { type: "uncommitted" }), committed);
  assert.equal(selectFallbackTarget({ workingTree, mergeBase: null }, { type: "uncommitted" }), null);
  assert.equal(selectFallbackTarget({ workingTree: { fileCount: 0 }, mergeBase }, committed), null);
});

test("resolves Git preview thread from the enclosing split pane and skips unmatched panes", () => {
  const fakeRow = (paneId: string | null, bannerCount = 1) => ({
    closest: (selector: string) =>
      selector === "[data-split-pane-id]" && paneId !== null
        ? ({ getAttribute: () => paneId } as unknown as HTMLElement)
        : null,
    ownerDocument: {
      querySelectorAll: () => Array.from({ length: bannerCount }),
    },
  }) as unknown as Pick<Element, "closest" | "ownerDocument">;

  const panes = [
    { paneId: "pane-left", threadId: "thr_left" },
    { paneId: "pane-right", threadId: "thr_right" },
    { paneId: "pane-empty", threadId: null },
  ];

  assert.deepEqual(resolveGitThread(fakeRow("pane-right", 2), panes, "thr_left"), {
    threadId: "thr_right",
    paneId: "pane-right",
  });
  assert.equal(resolveGitThread(fakeRow("pane-empty", 2), panes, "thr_left"), null);
  assert.equal(resolveGitThread(fakeRow("pane-unknown", 2), panes, "thr_left"), null);
  assert.equal(resolveGitThread(fakeRow("pane-right", 2), null, "thr_left"), null);
  assert.equal(resolveGitThread(fakeRow(null, 2), panes, "thr_left"), null);
  assert.equal(resolveGitThread(fakeRow(null, 2), null, "thr_left"), null);
  assert.deepEqual(resolveGitThread(fakeRow("pane-single", 1), null, "thr_single"), {
    threadId: "thr_single",
    paneId: null,
  });
  assert.deepEqual(resolveGitThread(fakeRow(null, 1), null, "thr_single"), {
    threadId: "thr_single",
    paneId: null,
  });
});

test("keeps preview open while either pointer hover or keyboard focus remains active", () => {
  const presence = createPresenceTracker();
  presence.enter("focus");
  presence.enter("pointer");
  assert.equal(presence.leave("pointer"), false);
  assert.equal(presence.isEmpty(), false);
  assert.equal(presence.leave("focus"), true);
  assert.equal(presence.isEmpty(), true);

  presence.enter("pointer");
  presence.enter("focus");
  assert.equal(presence.leave("focus"), false);
  assert.equal(presence.leave("pointer"), true);
});

test("parses file-change timeline titles and rejects unrelated labels", () => {
  assert.equal(parseTimelineFileChange("Edited NOTES.md +55 -20", "NOTES.md"), "NOTES.md");
  assert.equal(parseTimelineFileChange("Edited docs/NOTES.md +55 -20", "NOTES.md"), "docs/NOTES.md");
  assert.equal(parseTimelineFileChange("Created src/new file.ts +12", "new file.ts"), "src/new file.ts");
  assert.equal(parseTimelineFileChange("Deleted old/README.md -10", "README.md"), "old/README.md");
  assert.equal(parseTimelineFileChange("Renamed a/old.ts -> b/new.ts +1 -1", "old.ts -> new.ts"), "b/new.ts");
  assert.equal(parseTimelineFileChange("Editing src/app.tsx", "app.tsx"), "src/app.tsx");
  assert.equal(parseTimelineFileChange("Failed to edit src/app.tsx (error)", "app.tsx"), "src/app.tsx");
  assert.equal(parseTimelineFileChange("Edited /tmp/notes.md +3 -1", "notes.md"), "/tmp/notes.md");

  assert.equal(parseTimelineFileChange("Read NOTES.md", "NOTES.md"), null);
  assert.equal(parseTimelineFileChange("Edited docs/OTHER.md +1 -1", "NOTES.md"), null);
  assert.equal(parseTimelineFileChange("Edited dir/ +1", "dir/"), null);
  assert.equal(parseTimelineFileChange("Edited NOTES.md", ""), null);
});

test("inline diff preview uses wider max width than chat file-link preview", () => {
  const row = bounds(20, 100, 120, 20);
  assert.equal(linkPreviewPosition(row, viewport)?.width, 560);
  assert.equal(linkPreviewPosition(row, viewport, 720)?.width, 720);
});
