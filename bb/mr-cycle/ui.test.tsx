// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import { PlanPreview } from "./components/documents";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RunRoute } from "./components/run-route";
import { TaskCard } from "./components/task-card";
import { Settings } from "./components/settings";
import { Board, Launch } from "./components/board";
import { TaskGroup } from "./components/task-group";
import { rerunDraft, card, begin, launchSchema, profileSchema, type SettingsData, type Run } from "./pipeline";

const toThread = vi.fn();
const openFile = vi.fn(()=>true);
let documentText = "# Plan";
const toPluginPanel = vi.fn();
const call = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ id: "new" }));
const profile = profileSchema.parse({ reviewer: {} });
let settings: SettingsData = { ...profile, version: undefined as number | undefined };
const checkout = {
  path: "/repo/DEV-1",
  branch: "feature/DEV-1",
  hostId: "host_a",
  repository: "/repo",
  baseBranch: "origin/main",
};
let contexts: Record<string, typeof checkout> = {};
let criteriaData: { id: string; hash: string; criteria: string } | undefined;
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
let threads: (typeof author & { host?: {id:string}; environment: {id:string; path?:string}; parentThreadId?: string; hasPendingInteraction?: boolean; queuedWork?: string })[] = [author];
let chat: string | null = "thr_active";
let workKeys: string[] = [];
let closedKeys: string[] = [];
const send = vi.fn();
const rereadWork = vi.fn();
const sdk = {
  threads: { send },
};
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useBbContext: () => ({ threadId: chat }),
  useBbNavigate: () => ({ toPluginPanel, toThread, experimental_openFilePreview:openFile }),
  useSidebarSplitLayout: () => null,
  experimental_useRpcMutation: () => ({}),
  experimental_useRpcKeyedQuery: ({ method }: { method: string }) =>
    method === "worktreeContexts" ? { data: contexts } : { refetch: async () => {} },
  experimental_ThreadActionsMenu: () => null,
  UrlLink: () => null,
  useRpc: () => ({ call }),
  useSdk: () => sdk,
  experimental_FileLink: () => null,
  experimental_FilePreview: ({renderPreview}: {renderPreview: (file: {content:string})=>React.ReactNode}) => renderPreview({content:documentText}),
  Markdown: ({content}:{content:string}) => <article>{content}</article>,
  experimental_Icon: () => null,
  experimental_useRpcQuery: ({ method }: { method: string }) => ({
    data:
      method === "tasks_closed" ? closedKeys : method === "rerunDraft" && rows[0] ? rerunDraft(rows[0]) : method === "tasks_get" && workKeys.length
        ? {
            project: "proj", scope: "scope", root: "/companion", bindings: {}, threads: [],
            results: [], closing: [], projects: ["api"],
            tasks: workKeys.map(key => ({
              key, title: key, id: "api/" + key, project: "api", docs: [], links: [], suggestions: [],
              stage: "", summary: "", updated: "", next: "", parent: "", problem: "",
            })),
          }
        : method === "work_criteria"
        ? criteriaData
        : method === "route" && rows[0]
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
                    ? rows[0]?.history ?? []
                    : undefined,
    refetch: method === "tasks_get" ? rereadWork : async () => {},
  }),
  experimental_useSidebarThreads: () => ({ threads, projects: [] }),
}));
function run() {
  return begin("one", "proj", "thr_a", launchSchema.parse({ key: "Demo", goal: "Agreement" }), profile);
}
afterEach(() => {
  cleanup();
  settings = { ...profile, version: undefined };
  call.mockClear();
  openFile.mockClear();
  vi.unstubAllGlobals();
  send.mockReset();
  rereadWork.mockClear();
  chat = "thr_active";
  workKeys = [];
  closedKeys = [];
  toPluginPanel.mockClear();
  toThread.mockClear();
  rows = [];
  jira = {};
  contexts = {};
  criteriaData = undefined;
  pins = [];
  threads = [author];
});
it("shows thread contention without asking the user to intervene", () => {
  const data = run();
  data.waitingForThread = true;
  const view = render(<TaskGroup runs={[card(data)]} />);
  expect(screen.getByText("Ожидает освобождения треда")).toBeTruthy();
  expect(screen.getByText("Этап 1/12")).toBeTruthy();
  expect(screen.queryByText(/Ждут тебя/)).toBeNull();
  delete data.waitingForThread;
  view.rerender(<TaskGroup runs={[card(data)]} />);
  expect(screen.queryByText("Ожидает освобождения треда")).toBeNull();
});

it.each([false, true])("shows the actual wait state without a time-based retry (queued=%s)", queued => {
  const data = run();
  data.waitingForThread = true;
  data.wait = { since: Date.now() - 360000, reason: queued ? "В очереди сообщение" : "Автор работает", queued };
  const view = render(<TaskCard run={card(data)} />);
  expect(screen.getByText(data.wait.reason)).toBeTruthy();
  expect(view.container.querySelector(".pc-dot")?.getAttribute("data-state")).toBe(queued ? "attention" : "active");
  expect(screen.queryByText("Повторить")).toBeNull();
});

it("asks to verify delivery before retrying and removes retry after a receipt", async () => {
  const data = run();
  data.paused = true;
  data.error = "lost acknowledgement";
  data.pending = { actor: "thr_a", token: "secret", sendFailed: true };
  const task = card(data);
  const view = render(<TaskCard run={task} />);
  expect(screen.getByText("Ошибка отправки")).toBeTruthy();
  fireEvent.click(screen.getByText("Повторить"));
  expect(call).not.toHaveBeenCalledWith("change", expect.anything());
  fireEvent.change(screen.getByPlaceholderText("Что проверено перед повтором?"), { target: { value: "Сверил" } });
  fireEvent.click(screen.getByText("Подтвердить действие"));
  await waitFor(() => expect(call).toHaveBeenCalledWith("change", {
    id: task.id, action: "retry", value: "Сверил", expected: task.updated,
  }));
  view.rerender(<TaskCard run={{ ...task, pending: { ...task.pending!, submitted: true } }} />);
  expect(screen.queryByText("Повторить")).toBeNull();
});

it("shows the nested path and global progress in the compact and expanded card", () => {
  const data = run();
  data.recipe!.stages[0].trail = "Разработка 4/7 › Ревью 2/3";
  const path = data.recipe!.stages[0].trail + " › " + data.recipe!.stages[0].title;
  const view = render(<TaskCard run={card(data)} />);
  expect(screen.getByText(path)).toBeTruthy();
  expect(screen.getByText("Этап 1/12")).toBeTruthy();
  view.unmount();
  render(<TaskCard run={card(data)} expanded />);
  expect(screen.getByText(path)).toBeTruthy();
});
it("sends feedback directly to the current stage without the control menu", async () => {
  const data = run();
  data.decision = { receipt: 3, plan: false };
  render(<TaskCard run={card(data)} />);
  fireEvent.click(screen.getByText("Результат"));
  fireEvent.click(screen.getByText("Вернуть на доработку"));
  expect(screen.queryByLabelText("Действие")).toBeNull();
  fireEvent.change(screen.getByLabelText("Замечания"), {target: {value: "Проверь даты"}});
  fireEvent.click(screen.getByText("Отправить замечания"));
  await waitFor(() => expect(call).toHaveBeenCalledWith("change", expect.objectContaining({
    action: "repeat", step: data.step, expected: data.updated, value: "Проверь даты",
  })));
});
it("approves the displayed revision directly from the compact row", async () => {
  const data = run();
  data.step = "approval";
  data.revision = "a".repeat(64);
  render(<TaskCard run={card(data)} />);
  fireEvent.click(screen.getByText("Согласовать"));
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  expect(call.mock.calls[0][1]).not.toHaveProperty("receipt");
  expect(call).toHaveBeenCalledWith(
    "change",
    expect.objectContaining({ id: "one", action: "approve", revision: data.revision }),
  );
});

it.each([false, true])("keeps pause controls inside the approval menu (paused %s)", async (paused) => {
  const data = run();
  data.step = "t1:approval";
  data.revision = "a".repeat(64);
  data.paused = paused;
  render(<TaskCard run={card(data)} />);
  const label = paused ? "Снять паузу" : "Поставить на паузу";
  expect(screen.queryByText(label)).toBeNull();
  expect(screen.queryByTitle(paused ? "Продолжить" : "Пауза после текущего хода")).toBeNull();
  screen.getByText("Согласовать");
  fireEvent.click(screen.getByTitle("Управление"));
  fireEvent.click(screen.getByText(label));
  await waitFor(() => expect(call).toHaveBeenCalledWith("change", { id: data.id, action: paused ? "resume" : "pause" }));
  expect(call).toHaveBeenCalledOnce();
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
  const view = render(<TaskCard run={card(data)} />);
  screen.getByText("Этап 9/12");
  fireEvent.click(screen.getByTitle("Управление"));
  screen.getByText("Поставить на паузу");
  fireEvent.click(screen.getByTitle("Which?"));
  fireEvent.change(screen.getByPlaceholderText("Решение по вопросу"), { target: { value: "use A" } });
  fireEvent.click(screen.getByText("Ответить"));
  await waitFor(() => expect(screen.queryByText("Ответить")).toBeNull());
  expect(call).toHaveBeenCalledWith("change", { id: "one", action: "answer", value: "use A" });
  data.issue = undefined;
  view.rerender(<TaskCard run={card(data)} />);
  fireEvent.click(screen.getByTitle("Пауза после текущего хода"));
  await waitFor(() => expect(call).toHaveBeenLastCalledWith("change", { id: "one", action: "pause" }));
});
function backToModes() {
  fireEvent.click(screen.getByText("‹ К режимам"));
}

it("keeps only mode preferences and lets the user undo a reset before saving", async () => {
  render(<Settings />);
  expect(screen.queryByRole("tab")).toBeNull();
  const mode = screen.getByLabelText("По умолчанию · Task Pipeline");
  fireEvent.click(mode);
  fireEvent.click(screen.getByText("Сбросить настройки"));
  expect(mode.getAttribute("aria-pressed")).toBe("false");
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Отменить сброс"));
  expect(mode.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByText("Сохранить"));
  await waitFor(() => expect(call).toHaveBeenCalledWith("save_profile", expect.objectContaining({ mode: "task" })));
});

it("labels the defaults and preserves the task milestone while editing the code-only mode", () => {
  render(<Settings />);
  const mode = screen.getByLabelText("По умолчанию · Task Pipeline");
  expect(screen.queryByLabelText("Точка остановки")).toBeNull();
  fireEvent.click(mode);
  fireEvent.change(screen.getByLabelText("Точка остановки"), { target: { value: "plan" } });
  fireEvent.click(screen.getByLabelText("По умолчанию · MR Cycle"));
  expect(screen.queryByLabelText("Точка остановки")).toBeNull();
  fireEvent.click(mode);
  expect((screen.getByLabelText("Точка остановки") as HTMLSelectElement).value).toBe("plan");
  expect(call).not.toHaveBeenCalled();
});

it("opens the launcher for the selected thread and sends a JSON-safe request", async () => {
  render(<Board subPath="new/thr_a" />);
  expect(screen.queryByLabelText("Общий ревьюер")).toBeNull();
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
  screen.getByText("Ждут тебя · 1");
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
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Согласовать и реализовать"));
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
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
  expect(screen.queryByLabelText("Общий ревьюер")).toBeNull();
  screen.getByText(/локальным коммитом в main Companion/);
  fireEvent.change(screen.getByLabelText("Корень Companion"), { target: { value: "" } });
  expect(screen.queryByText(/локальным коммитом в main Companion/)).toBeNull();
  const input = screen.getByPlaceholderText("Ключ задачи или ветка");
  for (const value of ["D", "DE", "DEM", "DEMO"]) fireEvent.change(input, { target: { value } });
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
  fireEvent.change(screen.getByLabelText("Режим"), { target: { value: "task" } });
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

it("preserves manual input when the same thread gains a late board binding", () => {
  const page = render(<Board subPath="new/thr_a" />);
  const goal = () => screen.getByPlaceholderText("Цель и ожидаемый результат") as HTMLInputElement;
  fireEvent.change(goal(), { target: { value: "Previous draft" } });
  pins = [{ threadId: author.id, project: author.projectId, title: "Bound task" }];
  page.rerender(<Board subPath="new/thr_a" />);
  expect(goal().value).toBe("Previous draft");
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
  backToModes();
  fireEvent.click(screen.getByText("Сбросить настройки"));
  fireEvent.click(screen.getByLabelText("Редактировать Проверка"));
  expect((screen.getByLabelText("Название режима") as HTMLInputElement).value).toBe("Проверка");
  settings = { ...profile, version: 2 };
  view.rerender(<Settings />);
  expect((screen.getByText("Сохранить") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText(/Отменить свои правки/));
  expect(screen.queryByLabelText("Редактировать Проверка")).toBeNull();
  expect((screen.getByText("Сохранить") as HTMLButtonElement).disabled).toBe(true);
});
it("uses the same editable fields for every Task Pipeline assignment", async () => {
  render(<Settings />);
  fireEvent.click(screen.getByLabelText("Редактировать Task Pipeline"));
  for (const name of ["Окружение", "Спецификация", "План", "Согласование плана"]) {
    fireEvent.click(screen.getByText(name, { selector: ".tp-route span" }));
    for (const field of ["Название", "Промпт", "Перечитать правила"])
      expect((screen.getByLabelText(field) as HTMLInputElement).disabled).toBe(false);
  }
  expect((screen.getByLabelText("Требовать согласования результата") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByText(/К шагам · 5/));
  expect(document.querySelector(".tp-grid")?.getAttribute("data-detail")).toBe("false");
  fireEvent.click(screen.getByText("Согласование плана", { selector: ".tp-route span" }));
  expect(document.querySelector(".tp-grid")?.getAttribute("data-detail")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Автор" }));
  fireEvent.change(screen.getByLabelText("Промпт"), { target: { value: "Покажи риски" } });
  fireEvent.click(screen.getByText("Итоговый промпт"));
  expect(screen.getByRole("button", { name: "Автор", pressed: true })).toBeTruthy();
  await waitFor(() => expect(screen.getByText("Итоговый промпт").parentElement?.textContent).toContain("Покажи риски"));
});
it("shows the review loop in the author prompt for both built-in modes", () => {
  render(<Settings />);
  for (const mode of ["MR Cycle", "Task Pipeline"]) {
    fireEvent.click(screen.getByLabelText("Редактировать " + mode));
    if (mode === "Task Pipeline") {
      fireEvent.click(screen.getByText("MR Cycle", {selector:".tp-route span"}));
      fireEvent.click(screen.getByText("Редактировать сценарий ↗"));
    }
    fireEvent.click(screen.getByText("Внешний ревьюер"));
    expect(screen.getByRole("button", { name: "Автор", pressed: true })).toBeTruthy();
    expect((screen.getByLabelText("Промпт") as HTMLTextAreaElement).value).toContain("до трёх раундов");
    expect(screen.queryByLabelText("Раунды ревью")).toBeNull();
    if (mode === "Task Pipeline") fireEvent.click(screen.getByText("‹ Назад"));
    backToModes();
  }
});
it("edits the shared pyramid from Task Pipeline through MR Cycle and only saves the source", async () => {
  render(<Settings />);
  fireEvent.click(screen.getByLabelText("Редактировать Task Pipeline"));
  for (const name of ["MR Cycle", "Пирамида тестирования"]) {
    fireEvent.click(screen.getByText(name, {selector:".tp-route span"}));
    fireEvent.click(screen.getByText("Редактировать сценарий ↗"));
  }
  // Both candidate parents would introduce a cycle, including Task Pipeline via MR Cycle.
  expect(screen.queryByLabelText("Вставить сценарий")).toBeNull();
  fireEvent.change(screen.getByLabelText("Промпт"),{target:{value:"Проверь дату начисления"}});
  for (let i=0; i<2; i++) {
    fireEvent.click(screen.getByText("‹ Назад"));
    expect(screen.getByText("Проверь дату начисления")).toBeTruthy();
  }
  fireEvent.click(screen.getByText("Сохранить"));
  await waitFor(() => expect(call).toHaveBeenCalledWith("save_profile",expect.objectContaining({
    overrides: { pyramid: expect.arrayContaining([expect.objectContaining({prompt:"Проверь дату начисления"})]) },
  })));
});
it("inserts a linked scenario and guards the referenced mode against deletion", async () => {
  render(<Settings />);
  fireEvent.click(screen.getByText("＋ Создать режим"));
  fireEvent.change(screen.getByLabelText("Название режима"), { target: { value: "Контроль" } });
  fireEvent.change(screen.getByLabelText("Промпт"), { target: { value: "Сверь даты" } });
  backToModes();
  fireEvent.click(screen.getByLabelText("Редактировать MR Cycle"));
  const picker = screen.getByLabelText("Вставить сценарий");
  const include = (within(picker).getByText("Контроль") as HTMLOptionElement).value;
  fireEvent.change(picker, { target: { value: include } });
  expect(screen.queryByLabelText("Промпт")).toBeNull();
  fireEvent.change(screen.getByLabelText("Дополнительные инструкции"), {target:{value:"Проверь SQL"}});
  expect(screen.getByText(/Сверь даты.*Проверь SQL/)).toBeTruthy();
  fireEvent.click(screen.getByText("Редактировать сценарий ↗"));
  expect((screen.getByLabelText("Промпт") as HTMLTextAreaElement).value).toBe("Сверь даты");
  fireEvent.click(screen.getByText("‹ Назад"));
  expect((screen.getByLabelText("Дополнительные инструкции") as HTMLTextAreaElement).value).toBe("Проверь SQL");
  backToModes();
  fireEvent.click(screen.getByLabelText("Редактировать Контроль"));
  expect((screen.getByText("Удалить режим") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Сохранить"));
  await waitFor(() => expect(call).toHaveBeenCalledWith("save_profile",expect.objectContaining({
    overrides: {cycle: expect.arrayContaining([expect.objectContaining({ include })])},
  })));
});
it("keeps review settings in the prompt and allows coordinator handoff", async () => {
  render(<Settings />);
  fireEvent.click(screen.getByText("＋ Создать режим"));
  const input = (key: string, value: string) =>
    fireEvent.change(screen.getByLabelText(key), { target: { value } });
  input("Название режима", "Контроль");
  input("Название", "Проверка дат");
  input("Промпт", "Сверь дни");
  expect(screen.queryByLabelText("Раунды ревью")).toBeNull();
  fireEvent.click(screen.getByLabelText("Требовать согласования результата"));
  fireEvent.click(screen.getByTitle("Дублировать как поручение"));
  expect((screen.getByLabelText("Требовать согласования результата") as HTMLInputElement).checked).toBe(true);
  input("Название", "Ревью дат");
  expect(screen.queryByRole("option", { name: "Ревьюер" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Координатор" }));
  expect(screen.queryByLabelText("Раунды ревью")).toBeNull();
  fireEvent.click(screen.getByTitle("Поднять"));
  backToModes();
  fireEvent.click(screen.getByLabelText("По умолчанию · Контроль"));
  call.mockResolvedValueOnce(profile);
  fireEvent.click(screen.getByText("Сохранить"));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "save_profile",
      expect.objectContaining({
        defaultId: expect.stringMatching(/^x-/),
        presets: [
          expect.objectContaining({
            name: "Контроль",
            stages: [
              expect.objectContaining({ role: "coordinator", title: "Ревью дат" }),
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
it("inherits BB models without per-launch selectors", async () => {
  const cfg = { ...profile, reviewer: { providerId: "acp", model: "g", reasoningLevel: "high" } };
  const root = render(<Launch profile={cfg} threadId="thr_a" done={vi.fn()} cancel={vi.fn()} />);
  const form = root.container.querySelector("form")!;
  fireEvent.change(form.querySelector('[name="key"]')!, { target: { value: "Demo" } });
  expect(screen.queryByText("Модели и усилие")).toBeNull();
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
  backToModes();
  click("Редактировать Task Pipeline");
  fireEvent.change(prompt(), { target: { value: "Проверить контекст" } });
  backToModes();
  expect(screen.getAllByText(/Изменён ·/)).toHaveLength(2);
  click("Редактировать MR Cycle");
  expect(prompt().value).toBe("Проверить даты");
  click("Восстановить оригинал");
  click("Подтвердить восстановление");
  expect(prompt().value).toBe(original);
  backToModes();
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

it("prefills a child task, uses its parent as coordinator and keeps edits across late responses", async () => {
  threads = [
    { ...author, parentThreadId: "thr_parent" },
    { ...author, id: "thr_parent", displayTitle: "Parent" },
  ];
  jira = { thr_a: [{ key: "DEV-1", summary: "Fix dates", url: "https://example.test/DEV-1" }] };
  contexts = { thr_a: checkout };
  const view = render(<Board subPath="task/thr_a" />);
  expect((screen.getByLabelText("Отдельный координатор") as HTMLSelectElement).value).toBe("thr_parent");
  screen.getByDisplayValue("DEV-1");
  screen.getByDisplayValue("Fix dates");
  screen.getByText(checkout.branch);
  screen.getByText(checkout.path);
  screen.getByDisplayValue("origin/main");
  fireEvent.change(screen.getByLabelText("Цель"), { target: { value: "Manual" } });
  jira = { thr_a: [{ key: "DEV-1", summary: "Late", url: "https://example.test/DEV-1" }] };
  view.rerender(<Board subPath="task/thr_a" />);
  fireEvent.change(screen.getByLabelText("Критерии приёмки"), { target: { value: "UTC" } });
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "launch",
      expect.objectContaining({
        coordinator: "thr_parent",
        request: expect.objectContaining({
          authorThread: "thr_a",
          key: "DEV-1",
          goal: "Manual",
          worktree: checkout,
          baseline: "origin/main",
          sources: ["https://example.test/DEV-1"],
        }),
      }),
    ),
  );
});
it("requires a choice for multiple issues and drops the previous checkout on thread switch", () => {
  threads = [author, { ...author, id: "thr_b", displayTitle: "Second" }];
  jira = {
    thr_a: [
      { key: "DEV-1", summary: "First" },
      { key: "DEV-2", summary: "Second" },
    ],
  };
  contexts = { thr_a: checkout };
  render(<Launch profile={profile} threadId="thr_a" done={vi.fn()} cancel={vi.fn()} />);
  const key = screen.getByPlaceholderText("Ключ задачи или ветка") as HTMLInputElement;
  expect(key.value).toBe("");
  fireEvent.click(screen.getByText("DEV-2"));
  const fields = [
    screen.getByPlaceholderText("Область работ, разрешения и запреты"),
    screen.getByPlaceholderText("Согласованные решения и открытые вопросы"),
    screen.getByPlaceholderText("Критерии приёмки, по одному на строку"),
    screen.getByLabelText("Закреплённые вводные"),
  ];
  for (const field of fields) fireEvent.change(field, { target: { value: "Only DEV-2" } });
  expect((screen.getByLabelText("Использовать ворктри автора") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByText("DEV-1"));
  expect(screen.queryAllByDisplayValue("Only DEV-2")).toHaveLength(0);
  screen.getByDisplayValue("origin/main");
  fireEvent.change(screen.getByLabelText("Тред автора"), { target: { value: "thr_b" } });
  expect(key.value).toBe("");
  expect(screen.queryByText(checkout.path)).toBeNull();
  expect(screen.queryByDisplayValue("origin/main")).toBeNull();
});

it("loads only matching Companion criteria and keeps manual edits when Work refreshes", () => {
  const task = {
    id: "svc/DEV-1",
    key: "DEV-1",
    docs: ["TASK.md"],
    file: "TASK.md",
    title: "Work goal",
    documentHash: "rev",
    next: "Ask for approval",
  };
  const work = {
    project: "proj",
    scope: "scope",
    root: "/companion",
    tasks: [task],
    bindings: { [task.id]: [author.id] },
  } as unknown as import("../companion/board/task-contract").BoardData;
  const form = () => (
    <Launch profile={profile} threadId="thr_a" work={work} done={vi.fn()} cancel={vi.fn()} />
  );
  const view = render(form());
  const criteria = () =>
    screen.getByPlaceholderText("Критерии приёмки, по одному на строку") as HTMLTextAreaElement;
  expect(criteria().value).toBe("");
  screen.getByDisplayValue("/companion/Work/svc/DEV-1/TASK.md");
  criteriaData = { id: task.id, hash: "old", criteria: "stale" };
  view.rerender(form());
  expect(criteria().value).toBe("");
  criteriaData = { id: task.id, hash: "rev", criteria: "Check dates" };
  view.rerender(form());
  expect(criteria().value).toBe("Check dates");
  fireEvent.change(criteria(), { target: { value: "Manual" } });
  criteriaData = { ...criteriaData, criteria: "Updated" };
  view.rerender(form());
  expect(criteria().value).toBe("Manual");
});

it("detects concurrent changes during reset even without prior edits", () => {
  const view = render(<Settings />);
  fireEvent.click(screen.getByText("Сбросить настройки"));
  settings = { ...profile, version: 2 };
  view.rerender(<Settings />);
  screen.getByText(/Отменить свои правки/);
  expect((screen.getByText("Сохранить") as HTMLButtonElement).disabled).toBe(true);
});

it("hides confirmed closed runs while preserving other runs", () => {
  workKeys = ["DEV-1"];
  closedKeys = ["DEV-2"];
  const base = run();
  rows = [
    { ...base, id: "closed", project: "proj", request: { ...base.request, key: "DEV-2", goal: "Closed task" } },
    { ...base, id: "standalone", project: "proj", request: { ...base.request, key: "DEV-3", goal: "Standalone task" } },
    { ...base, id: "other", project: "other", request: { ...base.request, key: "DEV-2", goal: "Other project" } },
  ];
  render(<Board subPath="" />);
  expect(screen.queryByText("Closed task")).toBeNull();
  screen.getByText("Standalone task");
  screen.getByText("Other project");
});

it.each([
  { step: "done" },
  { step: "4", paused: true, error: "HTTP 409: Thread is already active" },
  { step: "4", paused: false },
])("allows manual Companion closure via the linked author with run %j", async (state) => {
  chat = null;
  workKeys = ["DEV-1"];
  threads = [{ ...author, displayTitle: "DEV-1 · Author" }];
  const task = run();
  task.request.key = "DEV-1";
  rows = [{ ...task, ...state, author: author.id }];
  send.mockResolvedValue({ delivery: "sent" });
  render(<Board subPath="" />);
  const row = within(screen.getByLabelText("Выбрать DEV-1").closest("article")!);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: vi.fn(), configurable: true });
  try {
    fireEvent.click(row.getByLabelText("Действия · DEV-1"));
    fireEvent.click(row.getByText("Закрыть в Companion"));
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
  await row.findByText("Отправлено в чат");
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0].threadId).toBe(author.id);
});

it("offers the linked thread explicitly without a focused chat and retries in the same thread", async () => {
  chat = null;
  workKeys = ["DEV-1"];
  threads = [{ ...author, displayTitle: "DEV-1 · Author" }];
  send.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce({ delivery: "sent" });
  const view = render(<Board subPath="" />);
  const row = within(screen.getByLabelText("Выбрать DEV-1").closest("article")!);
  fireEvent.click(screen.getByLabelText("Выбрать DEV-1"));
  fireEvent.click(screen.getByText("Закрыть в Companion"));
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(row.getByText("Отправить в DEV-1 · Author"));
  await row.findByText(/offline/);
  chat = "thr_other";
  view.rerender(<Board subPath="" />);
  fireEvent.click(row.getByText("Повторить"));
  await row.findByText("Отправлено в чат");
  expect(send.mock.calls.map(([args]) => args.threadId)).toEqual(["thr_a", "thr_a"]);
  threads = [{ ...threads[0], status: "active" }];
  view.rerender(<Board subPath="" />);
  row.getByText("Закрывается…");
  expect((screen.getByLabelText("Выбрать DEV-1") as HTMLInputElement).disabled).toBe(true);
});

it("sends a visible close request for only the clicked row to the active chat", async () => {
  workKeys = ["DEV-1", "DEV-2"];
  send.mockResolvedValue({ delivery: "sent" });
  render(<Board subPath="" />);
  fireEvent.click(screen.getByLabelText("Выбрать DEV-2"));
  const row = screen.getByLabelText("Выбрать DEV-1").closest("article")!;
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: vi.fn(), configurable: true });
  try {
    fireEvent.contextMenu(row);
    fireEvent.click(within(row).getByText("Закрыть в Companion"));
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
  await within(row).findByText("Отправлено в чат");
  fireEvent.click(within(row).getByText("thr_active"));
  expect(toThread).toHaveBeenCalledWith("thr_active", { split: true });
  expect(send).toHaveBeenCalledOnce();
  const [{ threadId, mode, input }] = send.mock.calls[0];
  expect(threadId).toBe("thr_active");
  expect(mode).toBe("queue-if-active");
  expect(input[0].visibility).toBeUndefined();
  expect(input[0].text).toContain("/companion");
  expect(input[0].text).toContain("api/DEV-1");
  expect(input[0].text).toContain("локальный main");
  expect(input[0].text).not.toMatch(/DEV-2|begin_close|jobId/);
  expect((screen.getByLabelText("Выбрать DEV-2") as HTMLInputElement).checked).toBe(true);
});

it("keeps the selection until the active chat accepts one batch", async () => {
  workKeys = ["DEV-1", "DEV-2"];
  chat = null;
  const view = render(<Board subPath="" />);
  for (const key of workKeys) fireEvent.click(screen.getByLabelText("Выбрать " + key));
  const close = () => fireEvent.click(screen.getByText("Закрыть в Companion"));
  close();
  expect(screen.getAllByText(/Открой чат/)).toHaveLength(2);
  expect(send).not.toHaveBeenCalled();
  chat = "thr_busy";
  view.rerender(<Board subPath="" />);
  send.mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce({ delivery: "queued" });
  close();
  expect(await screen.findAllByText(/offline/)).toHaveLength(2);
  close();
  expect(await screen.findAllByText("В очереди чата")).toHaveLength(2);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0]).toMatchObject({ threadId: "thr_busy", mode: "queue-if-active" });
  expect(send.mock.calls[1][0].input[0].text).toContain("api/DEV-1, api/DEV-2");
  expect(screen.queryByText("Закрыть в Companion")).toBeNull();
  const active = { ...author, id: chat, status: "active", queuedWork: "waiting" };
  threads = [active];
  view.rerender(<Board subPath="" />);
  threads = [{ ...active, queuedWork: "none" }];
  view.rerender(<Board subPath="" />);
  expect(screen.getAllByText("Закрывается…")).toHaveLength(2);
  rereadWork.mockClear();
  const idle = { ...active, status: "idle", queuedWork: "waiting" };
  threads = [idle];
  view.rerender(<Board subPath="" />);
  expect(rereadWork).toHaveBeenCalledOnce();
});

it("copies long prompts intact and keeps checkout steps in their original modes", () => {
  render(<Settings />);
  for (const mode of ["Task Pipeline", "MR Cycle"]) {
    fireEvent.click(screen.getByLabelText("Редактировать " + mode));
    expect(screen.queryByText("Выделить в сценарий")).toBeNull();
    backToModes();
  }
  fireEvent.click(screen.getByLabelText("Редактировать MR Cycle"));
  const text = "a".repeat(8400);
  fireEvent.change(screen.getByLabelText("Промпт"), { target: { value: text } });
  fireEvent.click(screen.getByTitle("Дублировать как поручение"));
  expect((screen.getByLabelText("Промпт") as HTMLTextAreaElement).value.length).toBe(text.length);
});
it("extracts adjacent steps and previews the same inherited instructions in the source editor", async () => {
  render(<Settings />);
  fireEvent.click(screen.getByLabelText("Редактировать MR Cycle"));
  fireEvent.click(screen.getByText("Ревью", {selector:".tp-route span"}));
  const input = (label:string, value:string) => fireEvent.change(screen.getByLabelText(label),{target:{value}});
  input("До шага включительно","2");
  input("Название сценария","Качество");
  fireEvent.click(screen.getByText("Заменить шаги 2–3 ссылкой"));
  input("Дополнительные инструкции","Только HTTP");
  fireEvent.click(screen.getByText("Редактировать сценарий ↗"));
  const preview = screen.getByText("Итоговый промпт").closest("details")!;
  preview.open = true;
  await waitFor(()=>expect(preview.textContent).toContain("Только HTTP"));
  expect(preview.textContent).toContain("mr_cycle_result");
  expect(preview.textContent).toContain("token={token}");
  fireEvent.click(screen.getByText("Сохранить"));
  await waitFor(()=>expect(call).toHaveBeenCalledOnce());
  const cfg = call.mock.calls[0][1] as import("./pipeline").SettingsData;
  const child = cfg.presets![0];
  expect(child.stages.map(s=>"title" in s && s.title)).toEqual(["Ревью","Упрощение"]);
  expect(cfg.overrides!.cycle![1]).toMatchObject({include:child.id,extra:"Только HTTP"});
  expect(JSON.stringify(child)).not.toContain("Только HTTP");
});

it("previews and submits the same prefilled checkout and goal without opening the full form", async () => {
  jira = {thr_a:[{key:"DEV-1", summary:"Fix dates"}]};
  contexts = {thr_a:checkout};
  render(<Launch profile={profile} threadId="thr_a" done={vi.fn()} cancel={vi.fn()} />);
  expect(screen.queryByLabelText("Цель")).toBeNull();
  fireEvent.click(screen.getByText("Изменить данные"));
  fireEvent.change(screen.getByLabelText("Цель"), {target:{value:"Fix dates in UTC"}});
  fireEvent.click(screen.getByText("Свернуть"));
  fireEvent.change(screen.getByLabelText("Закреплённые вводные"),{target:{value:"API only"}});
  const preview = screen.getByText("Итоговый промпт").closest("details")!;
  preview.open = true;
  await waitFor(()=>expect(preview.textContent).toContain("Fix dates in UTC"));
  expect(preview.textContent).toContain(checkout.path);
  expect(preview.textContent).toContain("API only");
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(()=>expect(call).toHaveBeenCalledOnce());
  expect(call.mock.calls[0][1]).toMatchObject({coordinator:"thr_a",request:{
    key:"DEV-1",goal:"Fix dates in UTC",notes:"API only",worktree:checkout
  }});
});

it("shows expanded counts and identifies an empty step in the editor", () => {
  render(<Settings/>);
  screen.getByText("Этапов 19");
  screen.getByText("Этапов 12");
  fireEvent.click(screen.getByLabelText("Редактировать MR Cycle"));
  fireEvent.change(screen.getByLabelText("Промпт"),{target:{value:"  "}});
  screen.getByText("Шаг 1 · заполните промпт");
  expect(screen.getByText("Код и юнит-тесты").closest("button")?.getAttribute("aria-invalid")).toBe("true");
});

it("keeps Task Pipeline compact only when a separate coordinator and criteria are available", async () => {
  threads = [{ ...author, parentThreadId: "thr_parent" },{...author,id:"thr_parent",displayTitle:"Parent"}];
  contexts = {thr_a:checkout};
  jira = {thr_a:[{key:"DEV-1",summary:"Date"}]};
  render(<Launch profile={{...profile,mode:"task"}} threadId="thr_a" done={vi.fn()} cancel={vi.fn()}/>);
  expect(screen.queryByText("Изменить данные")).toBeNull();
  fireEvent.change(screen.getByLabelText("Критерии приёмки"),{target:{value:"UTC"}});
  expect(screen.getByLabelText("Критерии приёмки")).toBeTruthy();
  fireEvent.click(screen.getByText("Свернуть"));
  expect(screen.queryByLabelText("Критерии приёмки")).toBeNull();
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(()=>expect(call).toHaveBeenCalledOnce());
  expect(call.mock.calls[0][1]).toMatchObject({coordinator:"thr_parent",request:{criteria:["UTC"],authorThread:"thr_a",worktree:checkout}});
});

it("starts at a selected step without sending earlier pauses", async () => {
  render(<Launch profile={profile} threadId="thr_a" done={vi.fn()} cancel={vi.fn()}/>);
  fireEvent.change(screen.getByPlaceholderText("Ключ задачи или ветка"),{target:{value:"TMP"}});
  fireEvent.click(screen.getByLabelText("Пауза перед этапом"));
  fireEvent.change(screen.getByLabelText("Начать с шага"),{target:{value:"1"}});
  screen.getByText(/этапов 11 · с шага «Ревью»/);
  expect((screen.getByLabelText("Название") as HTMLInputElement).value).toBe("Ревью");
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(()=>expect(call).toHaveBeenCalledOnce());
  const {request}=call.mock.calls[0][1] as {request:Parameters<typeof begin>[3]};
  const r=begin("run","proj","thr_a",request,profile);
  expect(r.step).toBe("1");
  expect(r.paused).toBe(false);
  expect(card(r).position).toBe("1/11");
});
it("shows the fixed elapsed time and individual turns on a completed card",()=>{
  const r=run();
  r.startedAt=1000;
  r.finishedAt=126000;
  r.step="done";
  r.history=[{step:"9",kind:"work",round:0,actor:"thr_a",durationMs:12000,report:{token:"test",outcome:"done",summary:"OK"}}];
  rows=[r];
  render(<TaskCard run={card(r)} expanded/>);
  screen.getByText("Всего · 2 мин 5 с");
  screen.getByText("· 12 с");
});

it("opens a rerun draft without dispatch and can bound it to one step",async()=>{
  const previous=run();
  previous.step="done";
  previous.notes="Europe/Istanbul";
  previous.request.scope="Push allowed";
  previous.request.sources=["/work/source"];
  rows=[previous];
  const view=render(<TaskCard run={card(previous)} expanded/>);
  fireEvent.click(screen.getByText("Повторить запуск"));
  expect(toPluginPanel).toHaveBeenCalledWith("pipeline",{subPath:"rerun/one"});
  view.rerender(<Board subPath="rerun/one"/>);
  screen.getByDisplayValue("Agreement");
  screen.getByText(/Push allowed/);
  screen.getByDisplayValue("Europe/Istanbul");
  screen.getByDisplayValue("/work/source");
  fireEvent.change(screen.getByLabelText("Начать с шага"),{target:{value:"2"}});
  fireEvent.change(screen.getByLabelText("Закончить после"),{target:{value:"2"}});
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Запустить или открыть"));
  await waitFor(()=>expect(call).toHaveBeenCalledOnce());
  expect(call.mock.calls[0][1]).not.toHaveProperty("request.scope");
  expect(call.mock.calls[0][1]).toMatchObject({coordinator:"thr_a",request:{modeId:"cycle",goal:"Agreement",notes:"Europe/Istanbul",key:"Demo",startAt:"2",endAt:"2"}});
  expect(toPluginPanel).toHaveBeenCalledWith("pipeline",{subPath:"run/new",replace:true});
});

it.each(["research", "4"])("protects the selected stop %s in a running route", async end => {
  const r = begin("one", "proj", "thr_parent", launchSchema.parse({
    key: "T", goal: "Fix", mode: "task", criteria: ["API"], authorThread: "thr_a",
    ...(end === "research" ? { stop: end } : { endAt: end }),
  }), profile);
  rows = [r];
  render(<RunRoute run={card(r)} act={vi.fn()} disabled={false} />);
  const step = r.recipe!.stages.find(s => s.id === end)!;
  fireEvent.click(await screen.findByText(step.title));
  expect((screen.getByTitle("Удалить этап") as HTMLButtonElement).disabled).toBe(true);
});

it("opens Work outside the checkout, then the exact plan from the author environment", () => {
  threads = [{...author, environment:{id:"env_a",path:"/repo"}, host:{id:"host_a"}}];
  const r = run();
  r.request.sources = ["/companion/Work/demo/TASK.md"];
  r.step = "research";
  const view = render(<TaskCard run={card(r)}/>);
  fireEvent.click(screen.getByLabelText("Открыть · Задача"));
  expect(openFile).toHaveBeenCalledWith({target:{kind:"host",hostId:"host_a",path:r.request.sources[0]},location:null});
  expect(screen.queryByText("Согласовать")).toBeNull();
  r.step = "approval";
  r.revision = "a".repeat(64);
  r.plan = {path:"/repo/docs/plan.md",revision:r.revision};
  view.rerender(<TaskCard run={card(r)}/>);
  fireEvent.click(screen.getByLabelText("Открыть · План"));
  expect(openFile).toHaveBeenCalledWith({target:{kind:"workspace",environmentId:"env_a",path:"docs/plan.md"},location:null,opener:"pipeline-plan"});
  expect(call).not.toHaveBeenCalled();
});
it("only approves the version visible in the matching preview", async () => {
  vi.stubGlobal("crypto",webcrypto);
  const r = run();
  r.step="approval";
  r.revision = createHash("sha256").update("# Plan").digest("hex");
  r.plan = {path:"/repo/plan.md",revision:r.revision};
  rows = [r];
  threads = [{...author, environment:{id:"env_a",path:"/repo"}}];
  const preview = () => <PlanPreview path="plan.md" source={{kind:"workspace",environmentId:"env_a",threadId:null,projectId:"proj"}} Original={()=> <span>Обычный просмотр</span>}/>;
  documentText = "# Changed";
  const view = render(preview());
  await screen.findByText(/Файл изменился/);
  const button = () => screen.getByText("Согласовать") as HTMLButtonElement;
  expect(button().disabled).toBe(true);
  documentText = "# Plan";
  view.rerender(preview());
  await waitFor(()=>expect(button().disabled).toBe(false));
  fireEvent.click(button());
  expect(call).toHaveBeenCalledWith("change",expect.objectContaining({id:r.id,action:"approve",revision:r.revision}));
  r.step="0";
  view.rerender(preview());
  screen.getByText("Обычный просмотр");
});

it("shows only actionable approvals on the board and sends the exact receipt", async () => {
  const r = run();
  r.step = "approval";
  r.presenting = true;
  rows = [r];
  threads = [{...author, environment:{id:"env_a",path:"/repo"}}];
  const view = render(<Board subPath="" />);
  expect(screen.queryByText("Согласовать")).toBeNull();
  r.step = "spec";
  r.presenting = undefined;
  r.decision = { plan:false, receipt:3, file:{path:"/repo/spec.md",revision:"a".repeat(64)} };
  rows = [{...r}];
  view.rerender(<Board subPath="" />);
  fireEvent.click(screen.getByText("Ждут тебя", {selector:"nav button"}));
  screen.getByText(/Ждёт решения/, {selector:".cb-stage"});
  fireEvent.click(screen.getByText("Согласовать"));
  expect(call).toHaveBeenCalledWith("change",expect.objectContaining({id:r.id,action:"approve",receipt:3,revision:r.decision.file!.revision}));
});

it.each([false,true])("returns a document for revision without leaving the preview (changed %s)", async (changed) => {
  vi.stubGlobal("crypto",webcrypto);
  const r = run();
  r.step="approval";
  documentText = "# Plan";
  r.revision = createHash("sha256").update(changed ? "previous" : documentText).digest("hex");
  r.plan = {path:"/repo/plan.md",revision:r.revision};
  rows = [r];
  threads = [{...author, environment:{id:"env_a",path:"/repo"}}];
  render(<PlanPreview path="plan.md" source={{kind:"workspace",environmentId:"env_a",threadId:null,projectId:"proj"}} Original={()=>null}/>);
  if (changed) await screen.findByText(/Файл изменился/);
  const revise = screen.getByText("На доработку") as HTMLButtonElement;
  await waitFor(()=>expect(revise.disabled).toBe(false));
  fireEvent.click(revise);
  fireEvent.change(screen.getByLabelText("Замечания"), {target:{value:"Проверь границы"}});
  fireEvent.click(screen.getByText("Отправить замечания"));
  expect(call).toHaveBeenCalledWith("change",{id:r.id,action:"repeat",step:"plan",expected:r.updated,value:"Проверь границы"});
});

it("requires a fresh confirmation for each deleted mode", () => {
  render(<Settings />);
  for (const name of ["Один", "Два"]) {
    fireEvent.click(screen.getByText("＋ Создать режим"));
    fireEvent.change(screen.getByLabelText("Название режима"), { target: { value: name } });
    backToModes();
  }
  for (const name of ["Один", "Два"]) {
    fireEvent.click(screen.getByLabelText("Редактировать " + name));
    fireEvent.click(screen.getByText("Удалить режим"));
    fireEvent.click(screen.getByText("Подтвердить удаление"));
  }
});

it("keeps the mode clean when clicking the already selected role", () => {
  settings = { ...settings, presets: [{
    id: "x-old", name: "Архив", base: "custom",
    stages: [{ id: "x-review", title: "Ревью", role: "reviewer", prompt: "Проверь", refresh: true, rounds: 2 }],
  }] };
  render(<Settings />);
  fireEvent.click(screen.getByLabelText("Редактировать Архив"));
  fireEvent.click(screen.getByRole("button", { name: "Ревьюер", pressed: true }));
  expect((screen.getByText("Сохранить") as HTMLButtonElement).disabled).toBe(true);
});

it("opens a text-only decision without approving it", () => {
  const r = run();
  r.decision = { plan: false, receipt: 1 };
  rows = [r];
  render(<Board subPath="" />);
  fireEvent.click(screen.getByText("Открыть результат"));
  screen.getByText("Вернуть на доработку");
  expect(call).not.toHaveBeenCalled();
});

it("allows selecting the first mode after the selected preset was deleted", () => {
  settings = { ...settings, presets: [{
    id: "x-old", name: "Архив", base: "custom",
    stages: [{ id: "x-review", title: "Ревью", role: "author", prompt: "Проверь", refresh: true }],
  }] };
  const view = render(<Board subPath="new/thr_a" />);
  const mode = screen.getByLabelText("Режим") as HTMLSelectElement;
  fireEvent.change(mode, { target: { value: "x-old" } });
  settings = { ...settings, presets: [] };
  view.rerender(<Board subPath="new/thr_a" />);
  expect(mode.selectedOptions[0].text).toBe("Режим удалён");
  fireEvent.change(mode, { target: { value: "task" } });
  screen.getByLabelText("Роль текущего треда");
});
