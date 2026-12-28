// Initialize the SDK query cache in Node mode so its idle timers do not keep tests alive.
import "@tanstack/query-core";
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { setup } from "./host";

const dom = new JSDOM("<!doctype html><body></body>", { url: "http://localhost" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  MutationObserver: dom.window.MutationObserver, requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
});
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });

async function mount(host: ReturnType<typeof setup>, threadId?: string) {
  const { loadPluginApp, renderSlot } = await import("@get-bb/plugin-sdk/testing/app");
  const app = await loadPluginApp(() => import("../app"));
  const options = {
    context: { projectId: "p", threadId },
    rpc: {
      list: () => host.harness.callRpc("list", null),
      status: (input: unknown) => host.harness.callRpc("status", input),
    },
    sdk: { threads: { get: async ({ threadId }: { threadId: string }) =>
      makeThreadResponse({ id: threadId, projectId: "p", environmentId: "env" }) } },
    openFilePreview: () => true,
  };
  const slot = threadId ? renderSlot(app.composerCustomizations[0].banners![0], {}, options)
    : renderSlot(app.navPanels[0], { subPath: "" }, options);
  // Bridge server tag invalidations to the independent SDK client harness.
  const unsubscribe = host.harness.inspection.experimental_onRpcInvalidation(() => {
    void slot.experimental_invalidateRpc(host.harness.inspection.experimental_rpcInvalidations.at(-1)!);
  });
  return Object.assign(slot, { unsubscribe });
}

test("composer expands one record and opens measurements, code and report", async t => {
  const host = setup(t);
  const { id } = await host.tool("create", { title: "Analyze", task: "AFT-1406", summary: "OK" });
  await host.tool("link", { id, expectedRevision: 1, link: { kind: "thread", threadId: "b", role: "research" } });
  await host.tool("link", { id, expectedRevision: 2, link: { kind: "thread", threadId: "c", role: "implementation" } });
  await host.tool("link", { id, expectedRevision: 3, link: { kind: "report", threadId: "b", path: "docs/a.md" } });
  await host.tool("create", { title: "GetAggregates" });
  const slot = await mount(host, "a");
  t.after(() => slot.unmount());
  const { fireEvent, waitFor } = await import("@testing-library/react");
  fireEvent.click(await slot.findByText("Исследования"));
  fireEvent.click(slot.getByText("Analyze"));
  fireEvent.click(slot.getByText("Замеры"));
  fireEvent.click(slot.getByText("Код · AFT-1406"));
  fireEvent.click(slot.getByText("Отчёт"));
  await waitFor(() => assert.equal(slot.navigateCalls.length, 3));
  assert.deepEqual(slot.navigateCalls.filter(c => c.method === "toThread").map(c => c.threadId), ["b", "c"]);
  assert.ok(slot.navigateCalls.some(c => c.method === "experimental_openFilePreview" && c.options.target.path === "docs/a.md"));
  assert.equal(slot.sdkCalls.length, 2, "only thread links require a thread lookup");
  fireEvent.click(slot.getByText("GetAggregates"));
  assert.ok(!slot.queryByText("Замеры"));
});

test("board filters, follows an idea outside results and writes a narrow status change", async t => {
  const host = setup(t);
  const x = await host.tool("create", { title: "GetAggregates", status: "waiting", task: "AFT-1", next: "Оставить?" });
  const y = await host.tool("create", { title: "bonus.count" }, "b");
  await host.tool("link", { id: x.id, expectedRevision: 1, link: { kind: "question", questionId: y.id } });
  const slot = await mount(host);
  t.after(() => slot.unmount());
  const { fireEvent, waitFor } = await import("@testing-library/react");
  fireEvent.click(await slot.findByText("Без задачи"));
  assert.ok(!slot.queryByText("GetAggregates"));
  fireEvent.click(slot.getByRole("button", { name: /Ждут меня/ }));
  assert.ok(!slot.queryByText("bonus.count"));
  fireEvent.click(slot.getByText("GetAggregates"));
  fireEvent.click(slot.getByText("bonus.count"));
  assert.ok(slot.getByLabelText("Статус · bonus.count"));
  fireEvent.click(slot.getByText("Назад"));
  fireEvent.change(slot.getByLabelText("Статус · GetAggregates"), { target: { value: "done" } });
  await waitFor(() => assert.ok(!slot.queryByText("GetAggregates")));
  const result = await host.tool("search", { id: x.id });
  assert.equal(result.status, "done");
  assert.deepEqual(result.relatedIds, [y.id]);
  assert.equal(result.next, "Оставить?");
  fireEvent.click(slot.getByText("Все"));
  fireEvent.change(slot.getByRole("searchbox"), { target: { value: "AFT-1" } });
  assert.ok(!slot.queryByText("bonus.count"));
  slot.unsubscribe(); // Simulate missing the competing edit while disconnected.
  await host.tool("update", { id: x.id, expectedRevision: 3, patch: { summary: "Другой итог" } });
  fireEvent.change(slot.getByLabelText("Статус · GetAggregates"), { target: { value: "review" } });
  assert.match((await slot.findByRole("alert")).textContent!, /конфликт/i);
  await slot.findByText("Другой итог");
});

test("no unrelated composer banner", async t => {
  const host = setup(t);
  await host.tool("create", { title: "Analyze" });
  const slot = await mount(host, "no-links");
  t.after(() => slot.unmount());
  await slot.experimental_invalidateRpc(["research:list"]);
  assert.equal(slot.container.textContent, "");
});

test("only direct open questions trigger the banner, with neighbors reachable by link", async t => {
  const host = setup(t);
  const x = await host.tool("create", { title: "Замер", status: "active" });
  const neighbor = await host.tool("create", { title: "Сосед", status: "waiting", next: "Да?" }, "b");
  await host.tool("create", { title: "История", status: "done" });
  await host.tool("create", { title: "Позже", status: "deferred" });
  await host.tool("link", { id: x.id, expectedRevision: 1, link: { kind: "question", questionId: neighbor.id } });
  await host.tool("link", { id: x.id, expectedRevision: 2, link: { kind: "report", threadId: "c", path: "notes.md" } });
  const slot = await mount(host, "a");
  t.after(() => slot.unmount());
  const { fireEvent, waitFor } = await import("@testing-library/react");
  fireEvent.click(await slot.findByText("Исследования"));
  assert.ok(slot.getByText("Открыто · 1"));
  assert.doesNotMatch(slot.container.textContent!, /Сосед|Ждут ·|История|Позже/);
  fireEvent.click(slot.getByText("Замер"));
  fireEvent.click(slot.getByText("Сосед"));
  assert.ok(slot.getByLabelText("Статус · Сосед"));
  const go = (threadId: string) => slot.setComposerScope({ kind: "thread", threadId, projectId: "p", environmentId: null });
  await go("c");
  assert.equal(slot.container.textContent, "");
  await go("a");
  const header = await slot.findByText("Исследования");
  assert.equal(header.closest("button")?.getAttribute("aria-expanded"), "false");
  fireEvent.click(header);
  fireEvent.change(slot.getByLabelText("Статус · Замер"), { target: { value: "done" } });
  await waitFor(() => assert.equal(slot.container.textContent, ""));
  assert.equal((await host.tool("search", { id: x.id })).status, "done");
  const board = await mount(host);
  t.after(() => board.unmount());
  await board.findByText("История");
  assert.ok(board.getByText("Позже"));
  fireEvent.change(board.getByRole("searchbox"), { target: { value: "Да?" } });
  assert.ok(board.getByText("Сосед"));
  assert.ok(!board.queryByText("История"));
});

test("failed initial read stays silent in unrelated composers and offers retry on the board", async t => {
  const { renderSlot, loadPluginApp } = await import("@get-bb/plugin-sdk/testing/app");
  const app = await loadPluginApp(() => import("../app"));
  const options = { context: { projectId: "p", threadId: "a" }, rpc: {
    list: () => { throw new Error("unavailable"); },
  } };
  const banner = renderSlot(app.composerCustomizations[0].banners![0], {}, options);
  t.after(() => banner.unmount());
  await banner.experimental_invalidateRpc(["research:list"]);
  assert.equal(banner.container.textContent, "");
  const board = renderSlot(app.navPanels[0], { subPath: "" }, options);
  t.after(() => board.unmount());
  await board.findByText(/Повторить/);
});

test("back follows the question chain and a removed link drops the stale detail", async t => {
  const host = setup(t);
  const [a, b, c] = await Promise.all(["A", "B", "C"].map(title => host.tool("create", { title }, title)));
  const link = { kind: "question", questionId: b.id };
  await host.tool("link", { id: a.id, expectedRevision: 1, link });
  await host.tool("link", { id: b.id, expectedRevision: 2, link: { ...link, questionId: c.id } });
  const slot = await mount(host, "A");
  t.after(() => slot.unmount());
  const { fireEvent } = await import("@testing-library/react");
  fireEvent.click(await slot.findByText("Исследования"));
  for (const title of ["A", "B", "C", "Назад"]) fireEvent.click(slot.getByText(title));
  assert.ok(slot.getByLabelText("Статус · B"));
  await host.tool("link", { id: a.id, expectedRevision: 2, link, remove: true });
  await slot.findByLabelText("Статус · A");
  assert.ok(!slot.queryByText("B"));
});
