import { boardPanel } from "../shared-ui/tasks/board-tools";
import { TaskContext, TaskPanel } from "../shared-ui/tasks/task-board";
import { useState, type FormEvent } from "react";
import {
  definePluginApp, experimental_CollapsibleStackCard as StackCard,
  experimental_DetailRow as DetailRow, experimental_InfoSection as InfoSection,
  experimental_THREAD_INFO_SECTION_GROUPS as groups, experimental_useRpcKeyedQuery as useKeyedQuery,
  experimental_THREAD_ACTION_GROUPS as actions, useSettings,
  useComposer, useRpc, experimental_useSidebarNavigation, useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";

import { action, contract, modeLabels } from "./contract";
import "./app.css";

const destinations = {
  rules: "Правила", knowledge: "Знания", task: "Задача", undecided: "Место уточним",
};
const plurals = new Intl.PluralRules("ru");
const words: Record<string, string> = { one: "предложение", few: "предложения", many: "предложений" };

const sources = {
  startup: "Запуск", resume: "Возобновление", fork: "Ответвление", clear: "Очистка", compact: "Сжатие контекста",
};

function RuleStatus({ threadId }: { threadId: string }) {
  const status = useKeyedQuery({ contract, method: "rules_get", keys: [threadId] }).data?.[threadId];
  if (!status) return null;

  const { mode, refresh } = status;
  return (
    <InfoSection label="Правила Companion">
      <DetailRow label="Настройка">{modeLabels[mode]}</DetailRow>
      {refresh ? (
        <>
          <DetailRow label="Последний запуск хука">{sources[refresh.source]} · {new Date(refresh.at * 1000).toLocaleString("ru-RU")}</DetailRow>
          {refresh.mode !== mode && <DetailRow label="Режим хука">{modeLabels[refresh.mode]}</DetailRow>}
          <details className="companion-files">
            <summary>Подготовлено файлов — {refresh.files.length} · {Math.ceil(refresh.bytes / 1024)} КиБ</summary>
            {refresh.files.join(", ")}
          </details>
          {refresh.omitted.length > 0 && <p className="companion-error">Пропущены {refresh.omitted.join(", ")}</p>}
        </>
      ) : (
        <div>Нет данных хука. Проверь /hooks в Codex и доступ BB к каталогу Companion.</div>
      )}
    </InfoSection>
  );
}

function CompanionCard({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof contract>();
  const data = useKeyedQuery({ contract, method: "board_get", keys: [threadId] }).data?.[threadId];
  const [selected, setSelected] = useState<string[] | null>(null);
  const [fold, setFold] = useState(0);
  const [adding, setAdding] = useState(false);
  const [idea, setIdea] = useState("");
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const proposals = data?.proposals;
  const count = proposals?.length ?? 0;
  const applying = Boolean(data?.applying.length);
  const disabled = busy || applying;
  const currentSelection = (selected ?? data?.selected ?? []).filter(id => proposals?.some(p => p.id === id));

  if (!count || !proposals) return null;

  async function run(input: z.infer<typeof action>) {
    setBusy(true);
    setError(null);
    try {
      const next = await rpc.call("board_action", { threadId, action: input });
      if (input.kind === "add") {
        const added = next.proposals.find(p => !proposals?.some(q => q.id === p.id));
        if (added) setSelected([...currentSelection, added.id]);
        setIdea("");
        setAdding(false);
      }
      if (input.kind === "defer") {
        setSelected(next.selected);
        setFold(x => x + 1);
      }
      setClearing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось изменить список.");
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (!disabled && idea.trim()) void run({ kind: "add", text: idea.trim() });
  }

  return (
    <StackCard key={fold} label="Улучшения Companion"
      title={`Companion · ${count} ${words[plurals.select(count)] ?? "предложения"}`}
      icon="ListChecks" isActive={applying}>
      <div className="companion-board">
        {proposals.map(p => (
          <div className="companion-row" key={p.id}>
            <input type="checkbox" checked={currentSelection.includes(p.id)} disabled={disabled}
              aria-label={`Выбрать «${p.title}»`}
              onChange={e => {
                const checked = e.currentTarget.checked;
                setSelected(checked ? [...currentSelection, p.id] : currentSelection.filter(id => id !== p.id));
              }}/>
            <details>
              <summary>{p.title} <small>{destinations[p.destination]}</small></summary>
              <p>{p.description}</p>
            </details>
            <button type="button" disabled={disabled} aria-label={`Убрать «${p.title}»`}
              onClick={() => void run({ kind: "remove", id: p.id })}>×</button>
          </div>
        ))}
        {adding && (
          <form onSubmit={add} className="companion-actions">
            <input aria-label="Своё предложение" placeholder="Что стоит сохранить?" maxLength={280}
              autoFocus value={idea} onChange={event => setIdea(event.currentTarget.value)} disabled={disabled} />
            <button type="submit" disabled={disabled || !idea.trim()}>Добавить</button>
          </form>
        )}
        <div className="companion-actions">
          <button className="companion-primary" type="button" disabled={disabled || !currentSelection.length}
            onClick={() => void run({ kind: "apply", ids: currentSelection })}>
            {applying ? "Применяем…" : currentSelection.length ? `Применить · ${currentSelection.length}` : "Применить"}
          </button>
          <button type="button" disabled={disabled} aria-expanded={adding} onClick={() => setAdding(!adding)}>＋ Свой пункт</button>
          <button type="button" disabled={busy} onClick={() => void run({ kind: "defer", ids: currentSelection })}>Отложить</button>
          <button className="companion-clear" type="button" disabled={disabled} onClick={() => setClearing(true)}>Очистить</button>
        </div>
        {clearing && (
          <div className="companion-actions">
            <span>Убрать все оставшиеся предложения?</span>
            <button type="button" disabled={disabled} onClick={() => void run({ kind: "clear" })}>Убрать всё</button>
            <button type="button" onClick={() => setClearing(false)}>Отмена</button>
          </div>
        )}
        {(error || data?.error) && <p className="companion-error" role="status">{error || data?.error}</p>}
      </div>
    </StackCard>
  );
}

function Banner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <CompanionCard key={scope.threadId} threadId={scope.threadId} /> : null;
}

function useFallback() {
  const { items } = experimental_useSidebarNavigation();
  return !items.some(
    item =>
      item.id === "mr-cycle/" + boardPanel.id &&
      item.label === boardPanel.title &&
      !item.isLoading &&
      !item.isDisabled,
  );
}

function WorkContext({ threadId }: { threadId: string }) {
  return useFallback() ? <TaskContext threadId={threadId} /> : null;
}

function BoardShortcut() {
  const show = useFallback();
  const nav = useBbNavigate();
  return show ? <button onClick={() => nav.toPluginPanel("tasks")}>Открыть задачи Companion</button> : null;
}

export default definePluginApp(app => {
  app.slots.settingsSection({ id: "work", title: "Задачи", component: BoardShortcut });
  app.slots.experimental_threadAction({
    id: "work-board",
    title: "Задачи Companion",
    group: actions.open,
    icon: "companion/task-chat",
    useData: useFallback,
    item: ({ data, navigate }) =>
      data
        ? {
            label: "Задачи Companion",
            icon: "companion/task-chat",
            run: () => navigate.toPluginPanel("tasks"),
          }
        : null,
  });
  app.slots.experimental_threadAction({
    id: "add-task",
    title: "Добавить в Companion",
    icon: "companion/task-chat",
    group: actions.open,
    useData: () => {
      const project = useSettings().values?.project;
      return useFallback() ? project : undefined;
    },
    item: ({ data, thread, navigate }) =>
      thread.archivedAt || thread.isHidden || thread.projectId !== data
        ? null
        : {
            label: "Добавить в Companion",
            icon: "companion/task-chat",
            run: () => navigate.toPluginPanel("tasks", { subPath: "add/" + thread.id }),
          },
  });
  app.slots.navPanel({
    id: "tasks",
    path: "tasks",
    title: "Задачи Companion",
    icon: "companion/task-chat",
    component: TaskPanel,
    experimental_hideFromNavigation: true,
  });
  // SDK 0.6.157 requires a title for this section. Keep it for older hosts.
  const taskSection = { id: "tasks", group: "1_companion", title: "Companion", component: WorkContext };
  app.slots.experimental_threadContextCardSection(taskSection);
  app.slots.experimental_threadInfoSection({
    id: "companion-rules",
    group: groups.storage,
    component: RuleStatus,
  });
  app.composer.customize({
    id: "companion",
    scopes: ["thread"],
    banners: [{ id: "companion", chrome: "bare", component: Banner }],
  });
});
