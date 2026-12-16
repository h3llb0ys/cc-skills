// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TaskCard } from "./components/task-card";
import { Settings } from "./components/settings";
import { Board, Launch } from "./components/board";
import { TaskGroup } from "./components/task-group";
import { card, begin, launchSchema, profileSchema, type Run } from "./pipeline";

const toThread = vi.fn();
const toPluginPanel = vi.fn();
const call = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ id: "new" }));
const profile = profileSchema.parse({ reviewer: {} });
let settings = { ...profile, version: undefined as number | undefined };
let jira: Record<string, unknown[]> = {};
let rows: Run[] = [];
let pins: { threadId: string; project: string; title: string }[] = [];
const author = {
  environment: { id: "env_a" },
  id: "thr_a",
  displayTitle: "Author",
  projectId: "proj",
  status: "idle",
};
let threads: (typeof author & { parentThreadId?: string; hasPendingInteraction?: boolean })[] = [author];
const sdk = {
  providers: {
    models: async () => ({
      models: [{ id: "g", displayName: "Gemini", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }],
    }),
  },
};
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useBbNavigate: () => ({ toPluginPanel, toThread }),
  useSidebarSplitLayout: () => null,
  experimental_useRpcMutation: () => ({}),
  experimental_useRpcKeyedQuery: () => ({}),
  experimental_ThreadActionsMenu: () => null,
  UrlLink: () => null,
  useRpc: () => ({ call }),
  useSdk: () => sdk,
  experimental_FileLink: () => null,
  experimental_Icon: () => null,
  experimental_useRpcQuery: ({ method }: { method: string }) => ({
    data:
      method === "route" && rows[0]
        ? { recipe: rows[0].recipe, updated: rows[0].updated }
        : method === "board_jira"
          ? jira
          : method === "profile"
            ? settings
            : method === "runs"
              ? rows.map(card)
              : method === "pins"
                ? pins
                : method === "history"
                  ? []
                  : undefined,
    refetch: async () => {},
  }),
  experimental_useProviders: () => ({ providers: [{ id: "acp", displayName: "Antigravity" }] }),
  experimental_useSidebarThreads: () => ({ threads, projects: [] }),
}));
function run() {
  return begin("one", "proj", "thr_a", launchSchema.parse({ key: "Demo", goal: "Agreement" }), profile);
}
afterEach(() => {
  cleanup();
  settings = { ...profile, version: undefined };
  call.mockClear();
  toPluginPanel.mockClear();
  toThread.mockClear();
  rows = [];
  jira = {};
  pins = [];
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
  const row = () => (role === "author" ? <TaskCard run={task} /> : <TaskGroup runs={[task]} />);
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
  for (const [step, current] of [
    ["7.1", 8],
    ["7.2", 9],
    ["7.3", 10],
    ["9", 12],
    ["7.1", 8],
  ] as const) {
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
  fireEvent.change(screen.getByPlaceholderText("Цель и ожидаемый результат"), {
    target: { value: "target" },
  });
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(() => expect(screen.queryByText("Запустить или открыть")).toBeNull());
  expect(toPluginPanel).toHaveBeenCalledWith("pipeline", { subPath: "run/new", replace: true });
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
  expect(screen.getByText("Все").textContent).toContain("1");
  fireEvent.click(screen.getByText("Ждут тебя", { selector: "nav button" }));
  fireEvent.click(screen.getByText(/Вопрос 7\/12/));
  screen.getAllByText("Field?");
  screen.getByLabelText("История запусков · 1");
  fireEvent.click(screen.getByText("Очередь ревью", { selector: "nav button" }));
  screen.getByText("В очереди");
  fireEvent.click(screen.getByLabelText(/История запусков/));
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
  fireEvent.click(screen.getByText("Ждут тебя", { selector: "nav button" }));
  fireEvent.click(screen.getByText(/Вопрос 7\/12/));
  fireEvent.change(screen.getByPlaceholderText("Решение по вопросу"), { target: { value: "use A" } });
  const queue = screen.getByText("Очередь ревью", { selector: "nav button" });
  expect(queue.textContent).toContain("2");
  fireEvent.click(queue);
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
    expect(call).toHaveBeenCalledWith(
      "change",
      expect.objectContaining({ action: "continue", stop: "plan" }),
    ),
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
  render(<Launch profile={defaults} threadId="thr_a" done={close} cancel={vi.fn()} />);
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

it("starts from a plain pin as the author and asks for a distinct coordinator, without creating Work", async () => {
  pins = [{ threadId: author.id, project: author.projectId, title: "Pinned discussion" }];
  threads = [author, { ...author, id: "thr_coord", displayTitle: "Coordinator" }];
  render(<Board subPath="thread/thr_a" />);
  fireEvent.click(screen.getByLabelText("Запустить из треда"));
  fireEvent.click(screen.getByText("Task Pipeline", { selector: "button" }));
  expect(screen.queryByText("Вести в Companion")).toBeNull();
  expect(screen.getByDisplayValue("Pinned discussion")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Роль текущего треда"), { target: { value: "author" } });
  const select = screen.getByLabelText("Отдельный координатор") as HTMLSelectElement;
  expect(Array.from(select.options, (o) => o.value)).toEqual(["", "thr_coord"]);
  fireEvent.change(select, { target: { value: "thr_coord" } });
  fireEvent.change(screen.getByLabelText("Критерии приёмки"), { target: { value: "Unit tests" } });
  fireEvent.change(screen.getByLabelText("Задача", { selector: "input" }), { target: { value: "DEV-1" } });
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "launch",
      expect.objectContaining({
        origin: { threadId: author.id },
        coordinator: "thr_coord",
        request: expect.objectContaining({ authorThread: author.id, companion: "" }),
      }),
    ),
  );
  expect(call).toHaveBeenCalledOnce();
});

it("opens a run from its returned id without claiming that the task is closed", () => {
  rows = [run()];
  render(<Board subPath="run/one" />);
  expect(screen.queryByText(/Задача закрыта/)).toBeNull();
  expect(screen.getByText("Запуск", { selector: "button" }).getAttribute("aria-pressed")).toBe("true");
});

it("respects filters after opening a pinned thread and keeps paused launches under Runs", () => {
  pins = [{ threadId: "thr_b", project: "proj", title: "Unrelated" }];
  threads = [author, { ...author, id: "thr_b", status: "active" }];
  rows = [{ ...run(), paused: true }];
  render(<Board subPath="thread/thr_b" />);
  fireEvent.click(screen.getByText("Запуски", { selector: "nav button" }));
  expect(screen.queryByText("Unrelated", { selector: ".cb-title" })).toBeNull();
  expect(screen.getByText("Agreement", { selector: ".cb-title" })).toBeTruthy();
});

it("searches unregistered runs by their key and filters history too", () => {
  const prior = run();
  prior.step = "done";
  rows = [run(), { ...prior, id: "past", request: { ...prior.request, key: "Previous" } }];
  render(<Board subPath="run/one" />);
  fireEvent.click(screen.getByLabelText(/Поиск по задачам/));
  fireEvent.change(screen.getByLabelText("Поиск по задачам"), { target: { value: "Demo" } });
  expect(screen.getByText("Agreement", { selector: ".cb-title" })).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/История запусков/));
  expect(screen.queryByText("Previous")).toBeNull();
});

it("opens a waiting child for attention but keeps the pin as the launch target", () => {
  pins = [{ threadId: author.id, project: author.projectId, title: "Pinned discussion" }];
  threads = [
    author,
    {
      ...author,
      id: "thr_child",
      parentThreadId: author.id,
      hasPendingInteraction: true,
      displayTitle: "Question",
    },
  ];
  render(<Board subPath="thread/thr_a" />);
  fireEvent.click(screen.getByLabelText("Запустить из треда"));
  expect((screen.getByLabelText("Тред автора") as HTMLSelectElement).value).toBe(author.id);
});

it("keeps a pending reply above the last run and Jira color", () => {
  pins = [{ threadId: author.id, project: author.projectId, title: "Pinned" }];
  rows = [{ ...run(), step: "done", boardOrigin: { threadId: author.id } }];
  jira = {
    thr_a: [
      {
        key: "DEV-1",
        url: "https://jira.example/browse/DEV-1",
        workflowStatus: { id: "a", name: "Done", category: "done" },
      },
    ],
  };
  threads = [
    author,
    {
      ...author,
      id: "thr_child",
      parentThreadId: author.id,
      hasPendingInteraction: true,
      displayTitle: "Question",
    },
  ];
  render(<Board subPath="thread/thr_a" />);
  const button = screen.getByText("Ответить", { selector: ".cb-stage" });
  expect(button.dataset.tone).toBe("amber");
  expect(button.style.color).toBe("");
  fireEvent.click(button);
  expect(toThread).toHaveBeenCalledWith("thr_child", { split: true });
});

it("offers a new launch from a completed pin without losing the previous result", () => {
  pins = [{ threadId: author.id, project: author.projectId, title: "Pinned" }];
  rows = [{ ...run(), step: "done", boardOrigin: { threadId: author.id } }];
  render(<Board subPath="thread/thr_a" />);
  fireEvent.click(screen.getByLabelText("Запустить из треда"));
  expect((screen.getByLabelText("Тред автора") as HTMLSelectElement).value).toBe(author.id);
  fireEvent.click(screen.getByText("Завершён", { selector: ".cb-stage" }));
  expect(screen.queryByText("Новый запуск")).toBeNull();
  expect(screen.getByText("Итог", { selector: "button" }).getAttribute("aria-pressed")).toBe("true");
  expect(call).not.toHaveBeenCalled();
});

it("opens only the requested editor and keeps board controls when leaving the route", () => {
  pins = [{ threadId: author.id, project: author.projectId, title: "Context" }];
  const page = render(<Board subPath="thread/thr_a" />);
  fireEvent.click(screen.getByLabelText(/Поиск по задачам/));
  expect(page.container.querySelector(".cb-inspector")).toBeTruthy();
  page.rerender(<Board subPath="new/thr_a" />);
  expect(page.container.querySelector(".cb-inspector")).toBeNull();
  screen.getByText("Новый запуск");
  page.rerender(<Board subPath="" />);
  expect(screen.queryByText("Новый запуск")).toBeNull();
  screen.getByLabelText("Поиск по задачам");
});

it("resets the launch form if the same thread gains a board binding while editing", () => {
  const page = render(<Board subPath="new/thr_a" />);
  const goal = () => screen.getByPlaceholderText("Цель и ожидаемый результат") as HTMLInputElement;
  fireEvent.change(goal(), { target: { value: "Previous draft" } });
  pins = [{ threadId: author.id, project: author.projectId, title: "Bound task" }];
  page.rerender(<Board subPath="new/thr_a" />);
  expect(goal().value).toBe("Bound task");
});

it("changes the spawn request for a new destination but reuses it on uncertain retries", async ({
  onTestFinished,
}) => {
  const dialog = HTMLDialogElement.prototype;
  Object.assign(dialog, { showModal: vi.fn(), close: vi.fn() });
  onTestFinished(() => {
    Reflect.deleteProperty(dialog, "showModal");
    Reflect.deleteProperty(dialog, "close");
  });
  const page = render(<Board subPath="" />);
  fireEvent.click(screen.getByLabelText("Добавить задачу"));
  fireEvent.click(screen.getByText("Новый"));
  fireEvent.click(screen.getByText("Выбрать тред…"));
  fireEvent.click(screen.getByText("Author", { selector: ".cc-thread-picker-target span" }));
  fireEvent.change(screen.getByPlaceholderText("Название задачи"), { target: { value: "Title" } });
  fireEvent.change(screen.getByLabelText("Первое сообщение"), { target: { value: "Start" } });
  async function attempt() {
    call.mockRejectedValueOnce(new Error("No response"));
    fireEvent.submit(page.container.querySelector("form")!);
    await screen.findByText(/No response/);
    return (call.mock.calls.at(-1)?.[1] as { requestId: string }).requestId;
  }
  const first = await attempt();
  expect(first).toBeTruthy();
  fireEvent.click(screen.getByText("Сабтред"));
  expect(await attempt()).not.toBe(first);
  fireEvent.click(screen.getByText("Новый"));
  expect(await attempt()).toBe(first);
});

it("honors the action's launch mode without sending a request", () => {
  const page = render(<Board subPath="task/thr_a" />);
  screen.getByLabelText("Критерии приёмки");
  expect((screen.getByLabelText("Координатор") as HTMLSelectElement).value).toBe(author.id);
  page.rerender(<Board subPath="cycle/thr_a" />);
  expect((screen.getByLabelText("Тред автора") as HTMLSelectElement).value).toBe(author.id);
  expect(screen.queryByLabelText("Критерии приёмки")).toBeNull();
  expect(call).not.toHaveBeenCalled();
});

it("quick actions target the displayed run and never retry a missing report", async () => {
  rows = [run()];
  const page = render(<Board subPath="thread/thr_a" />);
  fireEvent.click(screen.getByLabelText("Пауза после текущего хода"));
  await waitFor(() => expect(call).toHaveBeenCalledWith("change", { id: "one", action: "pause" }));
  rows[0].paused = true;
  page.rerender(<Board subPath="thread/thr_a" />);
  fireEvent.click(screen.getByLabelText("Продолжить"));
  await waitFor(() => expect(call).toHaveBeenCalledWith("change", { id: "one", action: "resume" }));
  rows[0].pending = { token: "lost", actor: author.id, missingReport: true };
  page.rerender(<Board subPath="thread/thr_a" />);
  screen.getByText("Ход завершён без отчёта");
  expect(screen.queryByLabelText("Продолжить")).toBeNull();
  fireEvent.click(screen.getByText(/Проверить 1\/12/));
  expect(call).toHaveBeenCalledTimes(2);
});

it("steps through visible tasks without capturing arrows in an answer field", () => {
  const a = run();
  a.issue = { question: "Why?", blocked: "test", independent: "demo" };
  rows = [a, { ...run(), id: "two", request: { ...a.request, key: "Two", goal: "Second" } }];
  const page = render(<Board subPath="run/one" />);
  const field = screen.getByPlaceholderText("Решение по вопросу");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(page.container.querySelector(".cb-inspector-title")?.textContent).toBe("Agreement");
  fireEvent.keyDown(page.container.querySelector(".cb-board")!, { key: "ArrowDown" });
  expect(page.container.querySelector(".cb-inspector-title")?.textContent).toBe("Second");
  fireEvent.click(screen.getByLabelText("Предыдущая задача · ↑"));
  expect(page.container.querySelector(".cb-inspector-title")?.textContent).toBe("Agreement");
  expect(call).not.toHaveBeenCalled();
});

it("keeps a favorite visible once and restores the inspector width on remount", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
  });
  try {
    rows = [run()];
    const page = render(<Board subPath="run/one" />);
    fireEvent.click(screen.getByLabelText("Закрепить наверху"));
    fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
    page.unmount();
    const again = render(<Board subPath="run/one" />);
    expect(again.container.querySelectorAll("[data-task]")).toHaveLength(1);
    expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("38");
    screen.getByText("Закреплено");
    fireEvent.click(screen.getByLabelText("Открепить"));
    expect(screen.queryByText("Закреплено")).toBeNull();
    expect(call).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("retains draft modes on reset and allows reloading a conflicting profile", () => {
  const view = render(<Settings />);
  fireEvent.click(screen.getByText("＋ Создать режим"));
  fireEvent.change(screen.getByLabelText("Название режима"), { target: { value: "Проверка" } });
  fireEvent.click(screen.getByText("Сбросить настройки"));
  expect((screen.getByLabelText("Название режима") as HTMLInputElement).value).toBe("Проверка");
  settings = { ...profile, version: 2 };
  view.rerender(<Settings />);
  expect((screen.getByText("Сохранить") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText(/Отменить свои правки/));
  expect(screen.queryByDisplayValue("Проверка")).toBeNull();
  expect((screen.getByText("Сохранить") as HTMLButtonElement).disabled).toBe(false);
});
it("creates a mode from four fields and keeps round controls specific to the reviewer", async () => {
  render(<Settings />);
  fireEvent.click(screen.getByText("＋ Создать режим"));
  const input = (key: string, value: string) =>
    fireEvent.change(screen.getByLabelText(key), { target: { value } });
  input("Название режима", "Контроль");
  input("Название", "Проверка дат");
  input("Промпт", "Сверь дни");
  expect(screen.queryByLabelText("Раунды ревью")).toBeNull();
  fireEvent.click(screen.getByTitle("Дублировать как поручение"));
  input("Название", "Ревью дат");
  input("Исполнитель", "reviewer");
  input("Раунды ревью", "3");
  fireEvent.click(screen.getByTitle("Поднять"));
  const selector = screen.getByLabelText("Режим по умолчанию") as HTMLSelectElement;
  const modeId = selector.options[2].value;
  input("Режим по умолчанию", modeId);
  call.mockResolvedValueOnce(profile);
  fireEvent.click(screen.getByText("Сохранить"));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "save_profile",
      expect.objectContaining({
        defaultId: modeId,
        presets: [
          expect.objectContaining({
            name: "Контроль",
            stages: [
              expect.objectContaining({ role: "reviewer", rounds: 3, title: "Ревью дат" }),
              expect.objectContaining({ role: "author", title: "Проверка дат" }),
            ],
          }),
        ],
      }),
    ),
  );
});
it("overrides a single launch with a pause and a pinned instruction", async () => {
  const preset = {
    id: "x-check",
    name: "Даты",
    base: "custom" as const,
    stages: [{ id: "x-a", title: "Тесты", role: "author" as const, refresh: false, prompt: "Проверь SQL" }],
  };
  const root = render(
    <Launch profile={profile} preset={preset} threadId="thr_a" done={vi.fn()} cancel={vi.fn()} />,
  );
  const form = root.container.querySelector("form")!;
  fireEvent.change(form.querySelector('[name="key"]')!, { target: { value: "Demo" } });
  fireEvent.change(screen.getByLabelText("Промпт"), { target: { value: "Перепроверь" } });
  fireEvent.change(screen.getByLabelText("Закреплённые вводные"), { target: { value: "UTC" } });
  fireEvent.click(screen.getByLabelText("Пауза перед этапом"));
  fireEvent.submit(form);
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "launch",
      expect.objectContaining({
        request: expect.objectContaining({
          modeId: preset.id,
          notes: "UTC",
          breakpoints: ["x-a"],
          route: expect.objectContaining({ stages: [expect.objectContaining({ prompt: "Перепроверь" })] }),
        }),
      }),
    ),
  );
  expect(preset.stages[0].prompt).toBe("Проверь SQL");
});

it("previews a copy without carrying pinned notes or the run's brief into settings", async () => {
  const task = run();
  task.notes = "Только январь";
  task.step = "done";
  rows = [task];
  render(<TaskCard run={card(task)} expanded />);
  fireEvent.click(screen.getByText("Этапы и вводные"));
  expect((screen.getByLabelText("Промпт") as HTMLTextAreaElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Сохранить как режим…"));
  expect(call).not.toHaveBeenCalled();
  expect((screen.getByLabelText("Промпт") as HTMLTextAreaElement).disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Название режима"), { target: { value: "Проверка релиза" } });
  call.mockResolvedValueOnce(profile).mockResolvedValueOnce(profile);
  fireEvent.click(screen.getByText("Сохранить режим"));
  await screen.findByText("Режим сохранён в настройках.");
  const saved = call.mock.calls[1][1] as { presets: unknown[] };
  expect(saved.presets).toMatchObject([
    { name: "Проверка релиза", base: "cycle", stages: task.recipe!.stages },
  ]);
  expect(JSON.stringify(saved)).not.toContain(task.notes);
  expect(JSON.stringify(saved)).not.toContain(task.request.goal);
});
it("edits the pre-dispatch prompt and sends a versioned change without resuming", async () => {
  const task = run();
  task.atBreakpoint = task.paused = true;
  rows = [task];
  render(<TaskCard run={card(task)} expanded />);
  fireEvent.click(screen.getByText("Проверить поручение"));
  fireEvent.change(screen.getByLabelText("Промпт"), { target: { value: "Сверь границы периода" } });
  fireEvent.click(screen.getByText("Применить к запуску"));
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  expect(call.mock.calls[0]).toMatchObject([
    "change",
    { id: task.id, expected: task.updated, action: "edit" },
  ]);
});

it("waits for a matching route and preserves edits when the run advances", () => {
  const task = run();
  rows = [{ ...task, updated: task.updated - 1 }];
  const view = render(<TaskCard run={card(task)} expanded />);
  fireEvent.click(screen.getByText("Этапы и вводные"));
  screen.getByText("Загрузка этапов…");
  rows = [task];
  view.rerender(<TaskCard run={card(task)} expanded />);
  fireEvent.change(screen.getByLabelText("Закреплённые вводные"), { target: { value: "UTC" } });
  view.rerender(<TaskCard run={card({ ...task, updated: task.updated + 1 })} expanded />);
  expect(screen.getByDisplayValue("UTC")).toBeTruthy();
  expect((screen.getByText("Применить к запуску") as HTMLButtonElement).disabled).toBe(true);
});
it("resets a role for one launch even after JSON serialization", async () => {
  const cfg = { ...profile, reviewer: { providerId: "acp", model: "g", reasoningLevel: "high" } };
  const root = render(<Launch profile={cfg} threadId="thr_a" done={vi.fn()} cancel={vi.fn()} />);
  const form = root.container.querySelector("form")!;
  fireEvent.change(form.querySelector('[name="key"]')!, { target: { value: "Demo" } });
  fireEvent.change(screen.getByLabelText("Ревьюер · провайдер"), { target: { value: "" } });
  fireEvent.submit(form);
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  const request = launchSchema.parse({
    ...JSON.parse(JSON.stringify(call.mock.calls[0][1])).request,
    goal: "Test",
  });
  expect(begin("one", "proj", "thr_a", request, cfg).profile.reviewer).toEqual({});
});

it("edits both built-ins directly and restores only the selected mode", async () => {
  render(<Settings />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const prompt = () => screen.getByLabelText("Промпт") as HTMLTextAreaElement;
  click("Редактировать MR Cycle");
  const original = prompt().value;
  fireEvent.change(prompt(), { target: { value: "Проверить даты" } });
  click("Редактировать Task Pipeline");
  fireEvent.change(prompt(), { target: { value: "Проверить контекст" } });
  expect(screen.getAllByText(/Изменён ·/)).toHaveLength(2);
  click("Редактировать MR Cycle");
  expect(prompt().value).toBe("Проверить даты");
  click("Восстановить оригинал");
  click("Подтвердить восстановление");
  expect(prompt().value).toBe(original);
  click("Сбросить настройки");
  click("Сохранить");
  await screen.findByText(/Настройки сохранены/);
  const saved = call.mock.calls[0][1] as { overrides: Record<string, { prompt: string }[]> };
  expect(Object.keys(saved.overrides)).toEqual(["task"]);
  expect(saved.overrides.task[0].prompt).toBe("Проверить контекст");
});

it("collapses completed tasks, reopens on new work and sends the displayed ids on dismissal", async () => {
  const first = card(run());
  const second = { ...first, id: "two", step: "done" };
  const finished = [{ ...first, step: "done" }, second];
  const view = render(<TaskGroup runs={[first, second]} />);
  expect(screen.getAllByRole("article")).toHaveLength(2);
  view.rerender(<TaskGroup runs={finished} />);
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  fireEvent.click(screen.getByText("2 из 2"));
  expect(screen.getAllByRole("article")).toHaveLength(2);
  fireEvent.click(screen.getByTitle("Скрыть задачи до нового запуска"));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("dismiss_group", {
      coordinator: first.coordinator,
      ids: ["one", "two"],
    }),
  );
  view.rerender(<TaskGroup runs={[]} />);
  expect(screen.queryByText("Задачи")).toBeNull();
  view.rerender(<TaskGroup runs={[{ ...first, id: "three" }, ...finished]} />);
  expect(screen.getAllByRole("article")).toHaveLength(3);
  screen.getByText("2 из 3");
});
