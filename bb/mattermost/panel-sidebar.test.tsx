// @vitest-environment jsdom
import { act, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { expect, it, vi } from "vitest";
import { contract, defaults, type Watch } from "./contract";
import type { ListLayout } from "./settings";

it("previews all layouts and saves the choice without loading real subscriptions", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const section = app.settingsSections.find(s => s.id === "list-layout")!;
  let saved: ListLayout = "flat";
  const view = renderSlot(section, {}, { rpc: {
    colors: () => defaults, listLayout: () => saved,
    setListLayout: value => { saved = contract.setListLayout.input.parse(value); return null; },
  } });
  try {
    const preview = await view.findByLabelText("Предпросмотр списка подписок");
    expect(preview.querySelectorAll("li")).toHaveLength(4);
    expect(preview.querySelector("button, a, summary")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "По статусам" }));
    await waitFor(() => expect(saved).toBe("status"));
    await waitFor(() => expect(preview.querySelectorAll("summary")).toHaveLength(4));
    const paused = preview.querySelector("li[data-muted=true]")!;
    expect(paused.textContent).toContain("promo-support");
    expect(paused.querySelector(".mm-list-indicator i")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "По тредам BB" }));
    await waitFor(() => expect(saved).toBe("thread"));
    expect(Array.from(preview.querySelectorAll("summary"), x => x.textContent)).toEqual(["Вопросы-ответы · 2", "Дежурство промо · 2"]);
    expect(view.inspection.rpcCalls.some(c => c.method === "list")).toBe(false);
  } finally { view.lifecycle.unmount(); }
});

it("opens the shared watch editor from the panel sidebar for a subscription in another thread", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const panel = app.navPanels[0]!;
  const watch: Watch = { id: "a".repeat(20), chat: "thread1", owner: "p", title: "Релиз", kind: "thread",
    url: "https://mm.example/team/pl/a", interval: 5, rule: "QA", draft: true, timezone: "UTC", status: "normal",
    until: null, push: null, schedule: null, paused: false };
  const options = { rpc: { listLayout: () => "flat", list: () => ({ watches: [watch, { ...watch,
    id: "b".repeat(20), chat: "thread2", title: "Дежурство" }], colors: defaults }) },
    settings: { subscriptionClick: "Редактировать подписку" } };
  const view = renderSlot({ component: panel.experimental_sidebar! }, { subPath: "" }, options);
  try {
    await view.findByText("Дежурство");
    fireEvent.click(view.getByText("Релиз"));
    expect(view.inspection.navigateCalls[0]).toMatchObject({ method: "toPluginPanel", path: "subscriptions", options: { subPath: "edit/" + watch.id } });
  } finally { view.lifecycle.unmount(); }
  const editor = renderSlot(panel, { subPath: "edit/" + watch.id }, options);
  try {
    expect((await editor.findByLabelText("Интервал, минуты") as HTMLInputElement).value).toBe("5");
  } finally { editor.lifecycle.unmount(); }
});

it("switches the thread preview and collapses the channel without hiding its subscription", async () => {
  const app = await loadPluginApp(() => import("./app"));
  let saved: import("./settings").WidgetLayout = "context";
  const view = renderSlot(app.settingsSections.find(s => s.id === "widget-layout")!, {}, { rpc: {
    colors: () => defaults, widgetLayout: () => saved,
    setWidgetLayout: value => { saved = contract.setWidgetLayout.input.parse(value); return null; },
  } });
  try {
    const preview = await view.findByLabelText("Предпросмотр виджета");
    expect(preview.querySelectorAll(".mm-compact-note")).toHaveLength(1);
    fireEvent.change(view.getByRole("combobox", { name: "Виджет в треде" }), { target: { value: "single" } });
    await waitFor(() => expect(preview.querySelectorAll(".mm-compact-note")).toHaveLength(0));
    expect(saved).toBe("single");
    fireEvent.change(view.getByRole("combobox", { name: "Виджет в треде" }), { target: { value: "channel" } });
    fireEvent.click(await view.findByRole("button", { name: "Свернуть qna-team-promo-prgrow" }));
    expect(preview.querySelectorAll(".mm-compact-line")).toHaveLength(1);
    expect(preview.textContent).toContain("qna-team-promo-prgrow");
    fireEvent.click(view.getByRole("button", { name: "Развернуть qna-team-promo-prgrow" }));
    expect(preview.querySelectorAll(".mm-compact-line")).toHaveLength(2);
    fireEvent.change(view.getByRole("combobox", { name: "Виджет в треде" }), { target: { value: "off" } });
    await view.findByText("Виджет скрыт");
    expect(saved).toBe("off");
  } finally { view.lifecycle.unmount(); }
});


it("filters only active subscriptions waiting for the owner and displays aliases", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const row: Watch = { id: "a".repeat(20), chat: "thread1", owner: "p", title: "Исходный заголовок", alias: "Короткое имя",
    kind: "thread", url: "https://mm.example/team/pl/a", interval: 5, rule: "QA", draft: false, timezone: "UTC",
    status: "answer", until: null, push: null, schedule: "schedule", paused: false };
  const view = renderSlot({ component: app.navPanels[0]!.experimental_sidebar! }, { subPath: "" }, {
    rpc: { listLayout: () => "flat", list: () => ({ watches: [row,
      { ...row, id: "b".repeat(20), alias: "На паузе", suspended: true }], colors: defaults }) },
  });
  try {
    await view.findByText("Короткое имя");
    fireEvent.click(view.getByRole("button", { name: "Ждут меня · 1" }));
    expect(view.queryByText("На паузе")).toBeNull();
    expect(view.getByText("Короткое имя")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Все · 2" }));
    expect(view.getByText("На паузе")).toBeTruthy();
  } finally { view.lifecycle.unmount(); }
});

it("lazily reads multiple subscriptions and can compact each row or the entire block", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const threadId = "target";
  const watch: Watch = { id: "a".repeat(20), chat: threadId, owner: "p", title: "Ветка A", accent: "#a6a0d6",
    kind: "thread", url: "https://mm.example/team/pl/" + "a".repeat(26), interval: 5, rule: "QA",
    draft: false, timezone: "UTC", status: "normal", until: null, push: null, schedule: null, paused: false };
  const second = { ...watch, id: "b".repeat(20), title: "Ветка B", accent: null };
  const original = { id: "a".repeat(26), author: "Виктория", time: "2026-12-02T17:20:00Z",
    message: "Исходный пост", url: watch.url, edited: false, files: [], reactions: {} };
  const reply = { ...original, id: "b".repeat(26), message: "Последний ответ", edited: true, reactions: { wave: 1 } };
  const cursor = { id: reply.id, at: Date.parse(reply.time) };
  const view = renderSlot(app.threadInfoSections[0]!, { threadId, projectId: "p", environment: null }, {
    rpc: {
      list: () => ({ watches: [watch, second], colors: defaults }),
      preview: value => {
        const input = contract.preview.input.parse(value);
        expect(input.chat).toBe(threadId);
        return { root: { ...original, message: input.id === watch.id ? original.message : "Пост второй ветки" },
          posts: input.before ? [{ ...reply, id: "c".repeat(26), time: "2026-12-02T17:19:00Z", edited: false, message: "Ранний ответ" }] : [reply],
          before: input.before ? null : cursor, channel_cursor: null };
      },
    },
  });
  try {
    const first = await view.findByRole("button", { name: "Показать переписку: Ветка A" });
    expect(view.inspection.rpcCalls.some(call => call.method === "preview")).toBe(false);
    const row = first.closest(".mm-context-item");
    expect(row?.classList.contains("mm-watch-accent")).toBe(true);
    expect((row as HTMLElement).style.borderInlineStartColor).toBe("rgb(166, 160, 214)");
    expect(Array.from(view.container.querySelectorAll<HTMLElement>(".mm-watch-accent"), item => item.style.borderInlineStartColor))
      .toEqual(["rgb(166, 160, 214)", ""]);
    fireEvent.click(first);
    expect(row?.contains(await view.findByText("Исходный пост"))).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "Загрузить предыдущие" }));
    await view.findByText("Ранний ответ");
    expect(view.getByText("Изменено")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Показать переписку: Ветка B" }));
    await view.findByText("Пост второй ветки");

    const block = view.getByRole("button", { name: "2 подписки" });
    fireEvent.click(block);
    expect(view.queryByText("Ветка A")).toBeNull();
    fireEvent.click(block);
    await view.findByText("Пост второй ветки");
    fireEvent.click(view.getByRole("button", { name: "Свернуть: Ветка A" }));
    expect(view.queryByText("Исходный пост")).toBeNull();
    expect(view.getByText("Пост второй ветки")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Свернуть все подписки" }));
    expect(view.queryByText("Пост второй ветки")).toBeNull();
    expect(view.getByRole("button", { name: "Показать переписку: Ветка A" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Показать переписку: Ветка B" })).toBeTruthy();
  } finally { view.lifecycle.unmount(); }
});

it("opens channel replies on demand and refreshes the reader after a connection change", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const watch: Watch = { id: "a".repeat(20), chat: "target", owner: "p", title: "Промо",
    kind: "channel", url: "https://mm.example/team/channels/promo", interval: 5, rule: "QA",
    draft: false, timezone: "UTC", status: "normal", until: null, push: null, schedule: null, paused: false };
  const root = { id: "b".repeat(26), author: "Виктория", time: "2026-12-02T17:20:00Z",
    message: "Вопрос из канала", url: "https://mm.example/team/pl/" + "b".repeat(26),
    edited: false, files: [], reactions: {}, replies: 1 };
  let changed = false;
  const view = renderSlot(app.threadInfoSections[0]!, { threadId: watch.chat, projectId: "p", environment: null }, {
    rpc: {
      list: () => ({ watches: [watch], colors: defaults }),
      preview: value => {
        const input = contract.preview.input.parse(value);
        const posts = input.root
          ? [{ ...root, id: "c".repeat(26), message: "Ответ в канале" }]
          : [{ ...root, message: changed ? "Обновлённый пост" : root.message }];
        return { root: input.root ? root : null, posts, before: null, channel_cursor: null };
      },
    },
  });
  try {
    fireEvent.click(await view.findByRole("button", { name: "Показать переписку: Промо" }));
    await view.findByText("Вопрос из канала");
    const previewCalls = () => view.inspection.rpcCalls.filter(call => call.method === "preview");
    expect(previewCalls()).toHaveLength(1);
    fireEvent.click(view.getByRole("button", { name: "Ответы · 1" }));
    await view.findByText("Ответ в канале");
    expect(previewCalls()).toHaveLength(2);
    changed = true;
    await view.behavior.emitRealtime("connection-changed", {});
    await view.findByText("Обновлённый пост");
    expect(view.queryByText("Ответ в канале")).toBeNull();
    expect(previewCalls()).toHaveLength(3);
  } finally { view.lifecycle.unmount(); }
});

it("keeps the viewport on the old page until the reader chooses to see new posts", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const watch: Watch = { id: "a".repeat(20), chat: "target", owner: "p", title: "Промо",
    kind: "channel", url: "https://mm.example/team/channels/promo", interval: 5, rule: "QA",
    draft: false, timezone: "UTC", status: "normal", until: null, push: null, schedule: null, paused: false };
  const post = (id: string, minute: string, message: string) => ({
    id: id.repeat(26), time: `2026-12-02T17:${minute}:00Z`, author: "Виктория", message,
    url: `https://mm.example/team/pl/${id.repeat(26)}`, edited: false, files: [], reactions: {},
  });
  const boundary = post("b", "20", "Сообщение на границе");
  const recent = post("c", "21", "Следующее сообщение");
  const cursor = { before: recent.id, page: 0, last_ids: [recent.id, boundary.id] };
  const earlierCursor = { before: boundary.id, page: 0, last_ids: ["a".repeat(26)] };
  const oldestCursor = { ...earlierCursor, page: 1 };
  let finishOlder: (() => void) | undefined;
  let updated = false;
  let failed = false;
  const intervals = vi.spyOn(window, "setInterval");
  const view = renderSlot(app.threadInfoSections[0]!, { threadId: watch.chat, projectId: "p", environment: null }, {
    rpc: {
      list: () => ({ watches: [watch], colors: defaults }),
      preview: value => {
        const input = contract.preview.input.parse(value);
        if (input.channel_cursor?.before === earlierCursor.before) {
          return new Promise(resolve => { finishOlder = () => resolve({
            root: null, posts: [], before: null, channel_cursor: input.channel_cursor?.page === 0 ? oldestCursor : null,
          }); });
        }
        if (input.channel_cursor) return { root: null,
          posts: [post("a", "19", "Старое сообщение"), boundary, post("e", "20", "Тот же момент")],
          before: null, channel_cursor: earlierCursor };
        if (failed) throw new Error("Тестовый сбой соединения");
        return { root: null, posts: updated ? [recent, post("d", "22", "Новое сообщение")] : [boundary, recent],
          before: null, channel_cursor: updated ? null : cursor };
      },
    },
  });
  try {
    fireEvent.click(await view.findByRole("button", { name: "Показать переписку: Промо" }));
    await view.findByText("Следующее сообщение");
    fireEvent.click(view.getByRole("button", { name: "Загрузить предыдущие" }));
    await view.findByText("Старое сообщение");
    expect(view.getByText("Тот же момент")).toBeTruthy();
    expect(view.getAllByText("Сообщение на границе")).toHaveLength(1);
    const scroll = view.container.querySelector(".mm-reader-scroll") as HTMLDivElement;
    Object.defineProperty(scroll, "scrollHeight", { value: 700 });
    Object.defineProperty(scroll, "clientHeight", { value: 260 });
    scroll.scrollTop = 45;
    fireEvent.scroll(scroll);

    const tick = intervals.mock.calls.filter(([, delay]) => delay === 60_000).at(-1)?.[0];
    if (typeof tick !== "function") throw new Error("Reader poll was not scheduled");
    failed = true;
    await act(async () => { tick(); });
    await view.findByRole("alert");
    expect(view.getByText("Старое сообщение")).toBeTruthy();
    expect(scroll.scrollTop).toBe(45);
    fireEvent.click(view.getByRole("button", { name: "Загрузить предыдущие" }));
    await waitFor(() => expect(finishOlder).toBeTypeOf("function"));
    const retry = view.getByRole("button", { name: "Повторить" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    await act(async () => { finishOlder?.(); });
    failed = false;
    updated = true;
    fireEvent.click(retry);
    const jump = await view.findByRole("button", { name: "↓ Новые сообщения · 1" });
    expect(scroll.scrollTop).toBe(45);
    expect(view.queryByText("Новое сообщение")).toBeNull();

    finishOlder = undefined;
    fireEvent.click(view.getByRole("button", { name: "Загрузить предыдущие" }));
    await waitFor(() => expect(finishOlder).toBeTypeOf("function"));
    fireEvent.click(jump);
    expect(view.queryByText("Новое сообщение")).toBeNull();
    await act(async () => { finishOlder?.(); });
    await view.findByText("Новое сообщение");
    expect(view.queryByText("Сообщение на границе")).toBeNull();
    expect(view.queryByRole("button", { name: "↓ Новые сообщения · 1" })).toBeNull();
  } finally {
    view.lifecycle.unmount();
    intervals.mockRestore();
  }
});
