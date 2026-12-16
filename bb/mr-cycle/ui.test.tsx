// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TaskCard } from "./components/task-card";
import { Settings } from "./components/settings";
import { Board, Launch } from "./components/board";
import { TaskGroup } from "./components/task-group";
import { card, begin, launchSchema, profileSchema, type Run } from "./pipeline";

const call = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ id: "new" }));
const profile = profileSchema.parse({ reviewer: {} });
let rows: Run[] = [];
const author = { id: "thr_a", displayTitle: "Author" };
let threads = [author];
const sdk = {
  providers: {
    models: async () => ({
      models: [{ id: "g", displayName: "Gemini", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }],
    }),
  },
};
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useBbNavigate: () => ({}),
  useRpc: () => ({ call }),
  useSdk: () => sdk,
  experimental_FileLink: () => null,
  experimental_Icon: () => null,
  experimental_useRpcQuery: ({ method }: { method: string }) => ({
    data: method === "profile" ? profile : method === "runs" ? rows.map(card) : [],
  }),
  experimental_useProviders: () => ({ providers: [{ id: "acp", displayName: "Antigravity" }] }),
  experimental_useSidebarThreads: () => ({ threads }),
}));
function run() {
  return begin("one", "proj", "thr_a", launchSchema.parse({ key: "Demo", goal: "Agreement" }), profile);
}
afterEach(() => {
  cleanup();
  call.mockClear();
  rows = [];
  threads = [author];
});
it("expands the compact task row and approves exactly the displayed plan", async () => {
  const data = run();
  data.step = "approval";
  data.revision = "a".repeat(64);
  render(<TaskCard run={card(data)} />);
  expect(screen.queryByText("Согласовать план")).toBeNull();
  fireEvent.click(screen.getByText("План"));
  fireEvent.click(screen.getByText("Согласовать план"));
  await waitFor(() => expect(screen.queryByText("Согласовать план")).toBeNull());
  expect(call).toHaveBeenCalledWith(
    "change",
    expect.objectContaining({ id: "one", action: "approve", revision: data.revision }),
  );
});

it.each(["author", "coordinator"])("shows full task progress for the %s", (role) => {
  const task = card(run());
  task.profile.mode = "task";
  task.pending = { submitted: false };
  const row = () => role === "author" ? <TaskCard run={task} /> : <TaskGroup runs={[task]} />;
  const view = render(row());
  screen.getByText("Код и юнит-тесты", { selector: ".pc-label" });
  const bar = screen.getByText("Этап 6/19");
  expect(bar.hasAttribute("data-waiting")).toBe(true);
  expect(bar.querySelectorAll("[data-state=done]")).toHaveLength(5);
  expect(bar.querySelector("[data-state=current]")?.getAttribute("title")).toContain("Код и юнит-тесты");
  expect(bar.querySelectorAll("i")).toHaveLength(19);
  task.paused = true;
  view.rerender(row());
  expect(screen.getByText("Этап 6/19").hasAttribute("data-waiting")).toBe(false);
});

it.each([
  ["research", 2, "Исследование готово"],
  ["spec", 3, "Спецификация готова"],
  ["plan", 4, "План готов"],
  ["local", 19, "Локально готово"],
] as const)("distinguishes the last stage of %s from completion", (stop, total, label) => {
  const task = card(run());
  task.profile = { mode: "task", stop };
  task.step = stop === "local" ? "accept" : stop;
  if (stop === "spec") {
    task.kind = "review";
    task.round = 2;
  }
  const view = render(<TaskCard run={task} />);
  if (stop === "spec") screen.getByText("Спецификация · раунд 2");
  const bar = screen.getByText(`Этап ${total}/${total}`);
  expect(bar.querySelectorAll("[data-state=done]")).toHaveLength(total - 1);
  view.rerender(<TaskCard run={{ ...task, step: "done", paused: true, kind: "work", round: 0 }} />);
  const done = screen.getByText(`${total}/${total}`);
  expect(done.querySelectorAll("[data-state=done]")).toHaveLength(total);
  expect(done.querySelector("[data-state=current]")).toBeNull();
  screen.getByText(label, { selector: ".pc-label" });
});

it("moves forwards and back through individual code stages and never counts a stop as success", () => {
  const data = run();
  const view = render(<TaskCard run={card(data)} />);
  screen.getByText("Этап 1/12");
  for (const [step, current] of [["7.1", 8], ["7.2", 9], ["7.3", 10], ["9", 12], ["7.1", 8]] as const) {
    data.step = step;
    view.rerender(<TaskCard run={card(data)} />);
    screen.getByText(`Этап ${current}/12`);
    expect(view.container.querySelectorAll(".pc-progress [data-state=done]")).toHaveLength(current - 1);
  }
  data.stopped = true;
  view.rerender(<TaskCard run={card(data)} />);
  expect(view.container.querySelector(".pc-progress")).toBeNull();
});

it("allows a question alongside progress, a direct answer, then pause", async () => {
  const data = run();
  data.step = "7.2";
  data.issue = { question: "Which?", blocked: "contract", independent: "storage" };
  render(<TaskCard run={card(data)} />);
  screen.getByText("Этап 9/12");
  fireEvent.click(screen.getByTitle("Which?"));
  fireEvent.change(screen.getByPlaceholderText("Решение по вопросу"), { target: { value: "use A" } });
  fireEvent.click(screen.getByText("Ответить"));
  await waitFor(() => expect(screen.queryByText("Ответить")).toBeNull());
  expect(call).toHaveBeenCalledWith("change", { id: "one", action: "answer", value: "use A" });
  fireEvent.click(screen.getByTitle("Пауза после текущего хода"));
  await waitFor(() => expect(call).toHaveBeenLastCalledWith("change", { id: "one", action: "pause" }));
});
it("uses the chosen provider's models and efforts and saves refresh choices", async () => {
  render(<Settings />);
  const select = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText("Ревьюер · " + name), { target: { value } });
  select("провайдер", "acp");
  await screen.findByText("Gemini");
  select("модель", "g");
  await screen.findByText("high");
  select("усилие", "high");
  fireEvent.click(screen.getByLabelText("Перед планом"));
  call.mockResolvedValueOnce(profile);
  fireEvent.click(screen.getByText("Сохранить"));
  await screen.findByText(/Настройки сохранены/);
  expect(call).toHaveBeenCalledWith(
    "save_profile",
    expect.objectContaining({
      reviewer: { providerId: "acp", model: "g", reasoningLevel: "high" },
      refresh: profile.refresh.filter((x) => x !== "plan"),
    }),
  );
});
it("previews all defaults, restores unsaved edits on undo and only persists on save", async () => {
  render(<Settings />);
  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  change("Режим по умолчанию", "task");
  change("Точка остановки", "plan");
  change("Корень Companion на машине автора", "/work/companion");
  change("Повторное ревью кода", "off");
  fireEvent.click(screen.getByLabelText("Перед планом"));

  fireEvent.click(screen.getByText("Сбросить настройки"));
  screen.getByText(/Выбраны значения по умолчанию/);
  expect(screen.queryByLabelText("Точка остановки")).toBeNull();
  expect((screen.getByLabelText("Перед планом") as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText("Повторное ревью кода") as HTMLSelectElement).value).toBe("block");
  fireEvent.click(screen.getByText("Отменить сброс"));
  screen.getByDisplayValue("/work/companion");
  expect((screen.getByLabelText("Точка остановки") as HTMLSelectElement).value).toBe("plan");
  expect((screen.getByLabelText("Перед планом") as HTMLInputElement).checked).toBe(false);

  fireEvent.click(screen.getByText("Сбросить настройки"));
  expect(call).not.toHaveBeenCalled();
  const defaults = profileSchema.parse({});
  call.mockResolvedValueOnce(defaults);
  fireEvent.click(screen.getByText("Сохранить"));
  await screen.findByText(/Настройки сохранены/);
  expect(call.mock.calls).toEqual([["save_profile", defaults]]);
  expect(screen.queryByText("Отменить сброс")).toBeNull();
});

it("keeps the previous draft available if saving the defaults fails", async () => {
  render(<Settings />);
  fireEvent.change(screen.getByLabelText("Корень Companion на машине автора"), {
    target: { value: "/work/draft" },
  });
  fireEvent.click(screen.getByText("Сбросить настройки"));
  call.mockRejectedValueOnce(new Error("Save failed"));
  fireEvent.click(screen.getByText("Сохранить"));
  await screen.findByText(/Save failed/);
  fireEvent.click(screen.getByText("Отменить сброс"));
  screen.getByDisplayValue("/work/draft");
  expect(call).toHaveBeenCalledTimes(1);
});

it("labels the defaults and preserves the task milestone while editing the code-only mode", () => {
  render(<Settings />);
  const mode = screen.getByLabelText("Режим по умолчанию");
  expect(screen.queryByLabelText("Точка остановки")).toBeNull();
  fireEvent.change(mode, { target: { value: "task" } });
  fireEvent.change(screen.getByLabelText("Точка остановки"), { target: { value: "plan" } });
  fireEvent.change(mode, { target: { value: "cycle" } });
  expect(screen.queryByLabelText("Точка остановки")).toBeNull();
  fireEvent.change(mode, { target: { value: "task" } });
  expect((screen.getByLabelText("Точка остановки") as HTMLSelectElement).value).toBe("plan");
  expect(call).not.toHaveBeenCalled();
});

it("explains all four checks on hover, focus and tap without saving or changing their values", async () => {
  render(<Settings />);
  const checks = [
    ["Перечитывание правил", "warn", /файлы правил/],
    ["Доказательства проверок", "block", /каждого критерия/],
    ["Дополнительные раунды документов", "block", /спецификации или плана/],
    ["Повторное ревью кода", "block", /третий раунд/],
  ] as const;
  for (const [label, value, hint] of checks) {
    const help = screen.getByRole("button", { name: "Подробнее · " + label });
    if (label === "Перечитывание правил") fireEvent.pointerMove(help, { pointerType: "mouse" });
    else if (label === "Доказательства проверок") fireEvent.click(help);
    else fireEvent.focus(help);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toMatch(hint);
    fireEvent.keyDown(help, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    expect((screen.getByLabelText(label) as HTMLSelectElement).value).toBe(value);
  }
  expect(call).not.toHaveBeenCalled();
});

it("opens the launcher for the selected thread and sends a JSON-safe request", async () => {
  render(<Board subPath="new/thr_a" />);
  fireEvent.change(screen.getByPlaceholderText("Ключ задачи или ветка"), { target: { value: "key" } });
  fireEvent.change(screen.getByPlaceholderText("Цель и ожидаемый результат"), { target: { value: "target" } });
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(() => expect(screen.queryByText("Запустить или открыть")).toBeNull());
  expect(call.mock.calls[0]).toStrictEqual([
    "launch",
    {
      coordinator: "thr_a",
      request: { mode: "cycle", key: "key", goal: "target", criteria: [], sources: [], stop: "local" },
    },
  ]);
});

it("offers the latest visited step without choices from an abandoned later round", () => {
  const data = run();
  data.step = "2";
  data.paused = true;
  data.history = (["0", "1", "2", "3", "2"] as const).map((step, i) => ({
    step,
    kind: "work",
    round: 0,
    actor: "thr_a",
    report: { token: String(i), outcome: "done", summary: "ok" },
  }));
  render(<TaskCard run={card(data)} />);
  fireEvent.click(screen.getByTitle("Управление"));
  const choice = screen.getByRole("option", { name: "Упрощение" }) as HTMLOptionElement;
  expect(choice.selected).toBe(true);
  expect(screen.queryByRole("option", { name: "Стиль и архитектура" })).toBeNull();
});

it("uses the current thread when a second launch action opens in the same panel", () => {
  const page = render(<Board subPath="" />);
  page.rerender(<Board subPath="new/thr_a" />);
  expect((screen.getByLabelText("Тред автора") as HTMLSelectElement).value).toBe("thr_a");
});

it("keeps finished work out of the active queue and shows questions alongside review", () => {
  const ready = run(),
    waiting = run();
  ready.step = "done";
  waiting.id = "other";
  waiting.step = "6";
  waiting.kind = "review";
  waiting.issue = { question: "Field?", blocked: "contract", independent: "storage" };
  rows = [ready, waiting];
  render(<Board subPath="" />);
  screen.getByText("Обзор · 1");
  screen.getByText("Завершены · 1");
  fireEvent.click(screen.getByText("Нужен ответ · 1"));
  screen.getByText("Field?");
  fireEvent.click(screen.getByText("Очередь · 1"));
  screen.getByText("В очереди");
  fireEvent.click(screen.getByText("Завершены · 1"));
  screen.getByText("Готово");
});

it("preserves the launch target while sidebar threads load", () => {
  threads = [];
  const page = render(<Board subPath="new/thr_a" />);
  threads = [author];
  page.rerender(<Board subPath="new/thr_a" />);
  expect((screen.getByLabelText("Тред автора") as HTMLSelectElement).value).toBe("thr_a");
});
it("counts only waiting reviews and keeps the answer draft when switching tabs", () => {
  const waiting = run();
  waiting.kind = "review";
  waiting.step = "6";
  waiting.round = 1;
  waiting.issue = { question: "Field?", blocked: "contract", independent: "storage" };
  rows = [waiting, { ...waiting, id: "other", pending: { token: "current" }, issue: undefined }];
  render(<Board subPath="" />);
  fireEvent.click(screen.getByText("Нужен ответ · 1"));
  fireEvent.change(screen.getByPlaceholderText("Решение по вопросу"), { target: { value: "use A" } });
  fireEvent.click(screen.getByText("Очередь · 2"));
  screen.getByText(/^№ 1 в очереди .*раунд 1$/);
  expect((screen.getByPlaceholderText("Решение по вопросу") as HTMLInputElement).value).toBe("use A");
});

it("offers the missing role for a lost spawn but no unrelated role", () => {
  const data = run();
  data.author = undefined;
  data.paused = true;
  data.pending = { token: "lost" };
  render(<TaskCard run={card(data)} />);
  fireEvent.click(screen.getByTitle("Управление"));
  screen.getByRole("option", { name: "Привязать созданный тред автора" });
  expect(screen.queryByRole("option", { name: "Сменить ревьюера" })).toBeNull();
});

it("keeps the answer draft and count in a collapsed coordinator group", () => {
  const active = run(),
    plan = run(),
    question = run();
  plan.id = "two";
  plan.profile.mode = "task";
  plan.profile.stop = "plan";
  plan.step = "done";
  question.id = "three";
  question.issue = { question: "Boundary?", blocked: "dates", independent: "tests" };
  render(<TaskGroup runs={[active, plan, question].map(card)} />);
  screen.getByText("Нужно внимание · 1");
  const toggle = screen.getByRole("button", { name: /Задачи 3/ });
  fireEvent.click(screen.getByTitle("Boundary?"));
  fireEvent.change(screen.getByPlaceholderText("Решение по вопросу"), { target: { value: "draft" } });
  fireEvent.click(toggle);
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  fireEvent.click(toggle);
  expect(screen.getAllByRole("article")).toHaveLength(3);
  screen.getByDisplayValue("draft");
  expect(call).not.toHaveBeenCalled();
});
it("requires a deliberate click to approve the exact finished plan and start local work", async () => {
  const r = run();
  r.step = "done";
  r.profile.mode = "task";
  r.profile.stop = "plan";
  r.revision = "b".repeat(64);
  render(<TaskCard run={card(r)} />);
  fireEvent.click(screen.getByText("Продолжить"));
  screen.getByText(/Редакция плана · bbbbbbbbbb/);
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Согласовать и реализовать"));
  await waitFor(() => expect(screen.queryByText("Согласовать и реализовать")).toBeNull());
  expect(call).toHaveBeenCalledWith(
    "change",
    expect.objectContaining({ id: r.id, action: "continue", stop: "local", revision: r.revision }),
  );
});
it("only offers later milestones for a completed investigation", async () => {
  const r = run();
  r.step = "done";
  r.profile.mode = "task";
  r.profile.stop = "research";
  render(<TaskCard run={card(r)} expanded />);
  expect(screen.queryByRole("option", { name: "Исследование" })).toBeNull();
  fireEvent.change(screen.getByLabelText("До какого этапа"), { target: { value: "plan" } });
  fireEvent.click(screen.getByText("Продолжить работу"));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("change", expect.objectContaining({ action: "continue", stop: "plan" })),
  );
});
it("asks the coordinator once without retrying an assignment and shows an uncertain send", async () => {
  const r = run();
  r.error = "No response";
  r.paused = true;
  r.pending = { token: "unique", actor: "thr_a" };
  const page = render(<TaskCard run={card(r)} />);
  fireEvent.click(screen.getByText("Разобраться"));
  expect(call).not.toHaveBeenCalled();
  expect(screen.queryByText("Я проверил, продолжить")).toBeNull();
  fireEvent.click(screen.getByText("Разобраться и продолжить"));
  await waitFor(() => expect(screen.queryByText("Разобраться и продолжить")).toBeNull());
  expect(call.mock.calls).toEqual([["change", { id: r.id, action: "assist" }]]);
  r.assistance = "uncertain";
  page.rerender(<TaskCard run={card(r)} />);
  fireEvent.click(screen.getByText("Сверить тред"));
  screen.getByText("Доставка не подтверждена");
  expect(screen.queryByText("Разобраться и продолжить")).toBeNull();
  fireEvent.click(screen.getByText("Вручную"));
  screen.getByRole("option", { name: "Повторить потерянный запрос" });
  expect(call).toHaveBeenCalledTimes(1);
});
it("launches a task with explicit author creation and optional fields collapsed", async () => {
  const close = vi.fn();
  const defaults = profileSchema.parse({ mode: "task", stop: "plan", companion: "/canonical" });
  render(<Launch profile={defaults} initial="thr_a" close={close} />);
  expect(screen.getByText("Дополнительные параметры").closest("details")?.open).toBe(false);
  screen.getByText(/локальным коммитом в main Companion/);
  fireEvent.change(screen.getByLabelText("Корень Companion"), { target: { value: "" } });
  expect(screen.queryByText(/локальным коммитом в main Companion/)).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("Ключ задачи или ветка"), { target: { value: "DEMO" } });
  fireEvent.change(screen.getByPlaceholderText("Цель и ожидаемый результат"), { target: { value: "goal" } });
  const button = screen.getByText("Создать автора и запустить");
  fireEvent.click(button);
  expect(call).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Критерии приёмки"), { target: { value: "one\ntwo" } });
  fireEvent.click(button);
  await waitFor(() => expect(close).toHaveBeenCalledWith("new"));
  expect(call).toHaveBeenCalledWith("launch", {
    coordinator: "thr_a",
    request: {
      mode: "task",
      key: "DEMO",
      companion: "",
      goal: "goal",
      criteria: ["one", "two"],
      sources: [],
      authorThread: "new",
      stop: "plan",
    },
  });
});
