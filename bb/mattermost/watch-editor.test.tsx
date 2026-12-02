// @vitest-environment jsdom
import { fireEvent, render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { openDestinationPicker } from "./dialog-test";
import { WatchEditor } from "./components/watch-editor";
import type { Watch } from "./contract";

const sdk = vi.hoisted(() => ({
  call: vi.fn(async () => null),
  targets: [] as string[],
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useRealtime: () => {},
  experimental_Icon: () => null,
  useBbNavigate: () => ({}),
  experimental_useRpcQuery: () => ({}),
  useRpc: () => ({ call: sdk.call }),
  useBbContext: () => ({ threadId: "bound" }),
  experimental_useSidebarThreads: () => ({
    status: sdk.targets.length ? "ready" : "loading",
    threads: sdk.targets.map(id => ({ id, projectId: "p", updatedAt: 100, displayTitle: id, environment: { id: "env" } })),
  }),
}));

it("keeps the bound destination during loading and the user selection across sidebar updates", async () => {
  const watch: Watch = { id: "a".repeat(20), chat: "bound", owner: "p", url: "https://mm.example/t/pl/a",
    interval: 5, rule: "QA", push: null, until: null, draft: false, schedule: null, timezone: "UTC",
    kind: "thread", status: "normal", paused: false };
  const editor = () => <WatchEditor watch={watch} close={() => {}} />;
  const view = render(editor());
  try {
    const target = view.getByRole("button", { name: "Куда присылать" });
    expect(target.textContent).toContain("bound");
    sdk.targets = ["another", "bound"];
    view.rerender(editor());
    expect(target.textContent).toContain("bound");
    fireEvent.click(view.getByText("Сохранить"));
    await waitFor(() => expect(sdk.call).toHaveBeenCalledTimes(1));
    expect(sdk.call).toHaveBeenLastCalledWith("edit", expect.not.objectContaining({ chat: expect.anything() }));

    fireEvent.click(openDestinationPicker().getByRole("button", { name: /^another/ }));
    sdk.targets = [];
    view.rerender(editor());
    sdk.targets = ["bound", "another"];
    view.rerender(editor());
    expect(target.textContent).toContain("another");
    fireEvent.click(view.getByText("Сохранить"));
    await waitFor(() => expect(sdk.call).toHaveBeenLastCalledWith("edit", expect.objectContaining({ chat: "another" })));
  } finally { view.unmount(); }
});


it("previews and saves a subscription accent, then allows clearing it", async () => {
  sdk.call.mockClear();
  const watch: Watch = { id: "a".repeat(20), chat: "bound", owner: "p", url: "https://mm.example/t/pl/a",
    interval: 5, rule: "QA", push: "blocker ", until: 1893456045, draft: false, schedule: null, timezone: "UTC",
    kind: "thread", status: "normal", paused: false };
  const color = "#a6a0d6";
  const editor = (value: Watch) => <WatchEditor watch={value} close={() => {}} />;
  const view = render(editor(watch));
  try {
    fireEvent.click(view.getByRole("button", { name: color }));
    const sample = view.getByLabelText("Предпросмотр цвета подписки");
    expect((sample.firstElementChild as HTMLElement).style.borderInlineStartColor).toBe("rgb(166, 160, 214)");
    expect(sdk.call).not.toHaveBeenCalled();
    view.rerender(editor({ ...watch, interval: 30, rule: "Блокеры и решения", until: null }));
    expect((view.getByLabelText("Интервал, минуты") as HTMLInputElement).value).toBe("5");
    fireEvent.click(view.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(sdk.call).toHaveBeenLastCalledWith("setWatchAccent", { id: watch.id, accent: color }));
    view.rerender(editor({ ...watch, accent: color }));
    fireEvent.click(view.getByRole("button", { name: "Без цвета" }));
    expect((sample.firstElementChild as HTMLElement).style.borderInlineStartColor).toBe("");
    fireEvent.click(view.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(sdk.call).toHaveBeenLastCalledWith("setWatchAccent", { id: watch.id, accent: null }));
  } finally { view.unmount(); }
});
