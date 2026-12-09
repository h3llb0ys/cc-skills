import assert from "node:assert/strict";
import test from "node:test";
import { childRequest, promptInput, sendToSubthread } from "../subthreads.ts";

const draft = {
  text: "Review @spec",
  mentions: [{ kind: "plugin", from: 7, to: 12, label: "@spec", pluginId: "docs", provider: "pages", id: "42" }],
  attachments: [{ type: "localImage", name: "layout.png", path: "/layout.png", hostId: "host" }],
};

function setup(spawn) {
  let current = draft;
  const opened = [];
  const composer = {
    key: "thread:parent", scope: { kind: "thread", threadId: "parent", projectId: "project", environmentId: "checkout" },
    get draft() { return current; },
    replace(next) {
      // The BB getter wraps the snapshot given to a replacement callback.
      current = typeof next === "function" ? next({ ...current }) : next;
    },
    selection: { model: "selected" },
  };
  const context = { composer, sdk: { threads: { spawn } }, navigate: { toThread: id => opened.push(id) } };
  return { context, composer, opened };
}

test("sends input to a child in the same environment and clears the submitted draft", async () => {
  const { context, composer, opened } = setup(async args => {
    assert.equal(args.parentThreadId, "parent");
    assert.equal(args.projectId, "project");
    assert.deepEqual(args.environment, { type: "reuse", environmentId: "checkout" });
    assert.equal(args.model, "selected");
    assert.deepEqual(args.input, [
      { type: "text", text: draft.text, mentions: [{ start: 7, end: 12,
        resource: { kind: "plugin", pluginId: "docs", label: "@spec", itemId: "pages:42" } }] },
      ...draft.attachments,
    ]);
    return { id: "child" };
  });
  await sendToSubthread(context);
  assert.deepEqual(composer.draft, { text: "", mentions: [], attachments: [] });
  assert.deepEqual(opened, ["child"]);
});

test("failure keeps the draft available for retry", async () => {
  const { context, composer, opened } = setup(async () => { throw new Error("offline"); });
  await assert.rejects(sendToSubthread(context), /offline/);
  assert.equal(composer.draft, draft);
  assert.deepEqual(opened, []);
  context.sdk.threads.spawn = async () => ({ id: "retry" });
  await sendToSubthread(context);
  assert.deepEqual(opened, ["retry"]);
});

test("a repeated click creates one child and edits during submission survive", async () => {
  let calls = 0;
  const result = Promise.withResolvers();
  const { context, composer } = setup(() => { calls++; return result.promise; });
  const first = sendToSubthread(context);
  await sendToSubthread(context);
  const next = { ...draft, text: "next prompt", mentions: [] };
  composer.replace(next);
  result.resolve({ id: "child" });
  await first;
  assert.equal(composer.draft, next);
  assert.equal(calls, 1);
});

test("attachment-only draft stays attachment-only", () => {
  assert.deepEqual(promptInput({ ...draft, text: "", mentions: [] }), draft.attachments);
});

test("the menu editor binds the clicked parent and preserves the native submission", () => {
  const parent = { id: "clicked", projectId: "p", environmentId: "e" };
  const request = { projectId: "p", environment: { type: "reuse", environmentId: "e" },
    input: promptInput(draft), sendAt: 12345, providerId: "codex", model: "selected" };
  assert.deepEqual(childRequest(request, parent), { ...request, parentThreadId: "clicked" });
  assert.throws(() => childRequest({ ...request, projectId: "other" }, parent), /parent thread/);
  assert.throws(() => childRequest({ ...request, environment: { type: "project-default" } }, parent), /environment/);
});

test("a closed source editor cannot hide a successfully created child", async () => {
  const { context, composer, opened } = setup(async () => ({ id: "created" }));
  composer.replace = () => { throw new Error("Editor closed"); };
  await assert.rejects(sendToSubthread(context), /Editor closed/);
  assert.deepEqual(opened, ["created"]);
});
