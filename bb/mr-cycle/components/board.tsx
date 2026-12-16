import { useState } from "react";
import {
  experimental_useRpcQuery,
  experimental_useSidebarThreads,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import { jsonData, launchSchema, names, isActive, reviewOrder, type Profile } from "../pipeline";
import { needsAttention } from "./task-group";
import { TaskCard } from "./task-card";
import { Mode, Stop } from "./settings";

export function Launch({
  profile,
  initial,
  close,
}: {
  profile: Profile;
  initial: string;
  close: (id?: string) => void;
}) {
  const { threads } = experimental_useSidebarThreads();
  const rpc = useRpc<typeof rpcContract>();
  const [thread, setThread] = useState(initial);
  const [author, setAuthor] = useState("new");
  const [mode, setMode] = useState(profile.mode);
  const [companion, setCompanion] = useState(profile.companion);
  const [stop, setStop] = useState(profile.stop);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = threads.map((t) => (
    <option key={t.id} value={t.id}>
      {t.displayTitle}
    </option>
  ));
  return (
    <form
      className="pc-card pc-stack pc-launch"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const field = (k: string) => String(form.get(k) ?? "").trim();
        const lines = (k: string) =>
          field(k)
            .split("\n")
            .map((x) => x.trim())
            .filter(Boolean);
        setBusy(true);
        try {
          const request = launchSchema.parse({
            mode,
            key: field("key"),
            goal: field("goal"),
            criteria: lines("criteria"),
            sources: lines("sources"),
            scope: field("scope") || undefined,
            decisions: field("decisions") || undefined,
            baseline: field("baseline") || undefined,
            companion: mode === "task" ? companion.trim() : undefined,
            stop,
            authorThread: field("author") || undefined,
            reviewerThread: field("reviewer") || undefined,
          });
          const run = await rpc.call("launch", { coordinator: field("thread"), request: jsonData(request) });
          close(run.id);
        } catch (e) {
          setError(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="pc-flex pc-launch-head">
        <h3>Новый запуск</h3>
        <span className="pc-sub">Без коммитов в сервис и публикации</span>
      </div>
      <div className="pc-flex pc-fields">
        <label>
          Режим
          <Mode value={mode} change={setMode} />
        </label>
        {mode === "task" && (
          <label>
            Точка остановки
            <Stop value={stop} change={setStop} />
          </label>
        )}
      </div>
      <div className="pc-flex pc-fields">
        <label>
          {mode === "task" ? "Координатор" : "Тред автора"}
          <select name="thread" required value={thread} onChange={(e) => setThread(e.target.value)}>
            <option value="">Выберите тред</option>
            {thread && !threads.some((t) => t.id === thread) && <option value={thread}>{thread}</option>}
            {options}
          </select>
        </label>
        <label>
          Задача
          <input required name="key" placeholder="Ключ задачи или ветка" />
        </label>
      </div>
      <label>
        Цель
        <input required name="goal" placeholder="Цель и ожидаемый результат" />
      </label>
      {mode === "task" && (
        <label>
          Критерии приёмки
          <textarea required name="criteria" placeholder="Критерии приёмки, по одному на строку" />
        </label>
      )}
      <details className="pc-advanced">
        <summary>Дополнительные параметры</summary>
        <div className="pc-stack">
          <div className="pc-flex pc-fields">
            {mode === "task" && (
              <label>
                Автор
                <select name="author" value={author} onChange={(e) => setAuthor(e.target.value)}>
                  <option value="new">Создать отдельный тред автора</option>
                  {options}
                </select>
              </label>
            )}
            <label>
              Общий ревьюер
              <select name="reviewer">
                <option value="">Переиспользовать выделенный или создать</option>
                {options}
              </select>
            </label>
          </div>
          <p className="pc-sub">При смене задачи и каждом ревью кода контекст ревьюера очищается.</p>
          {mode === "cycle" && <textarea name="criteria" placeholder="Критерии приёмки, по одному на строку" />}
          <textarea name="sources" placeholder="План, спецификация и другие источники, по одному на строку" />
          <input name="baseline" placeholder="Базовая ветка / SHA" />
          {mode === "task" && (
            <input
              aria-label="Корень Companion"
              value={companion}
              onChange={(e) => setCompanion(e.target.value)}
              placeholder="Путь к каноническому Companion, если используется"
            />
          )}
          <textarea name="decisions" placeholder="Согласованные решения и открытые вопросы" />
          <textarea name="scope" placeholder="Область работ, разрешения и запреты" />
        </div>
      </details>
      {mode === "task" && companion.trim() && (
        <p className="pc-sub">
          При старте автор сохранит реестр и документы задачи локальным коммитом в main Companion.
          Чтобы отключить Companion для этого запуска, очистите путь в дополнительных параметрах.
        </p>
      )}
      <p className="pc-sub">
        {mode === "cycle" ? "Запуск по согласованному плану." : "План требует отдельного согласования."} При
        совпадении ключа откроется текущая задача.
      </p>
      {error && <div role="alert">{error}</div>}
      <div className="pc-flex">
        <button disabled={busy} className="pc-primary">
          {mode === "task" && author === "new" ? "Создать автора и запустить" : "Запустить или открыть"}
        </button>
        <button type="button" onClick={() => close()}>
          Отмена
        </button>
      </div>
    </form>
  );
}

export function Board({ subPath }: { subPath: string }) {
  return <Tasks key={subPath} initial={subPath.split("/")[1] ?? ""} />;
}
function Tasks({ initial }: { initial: string }) {
  const nav = useBbNavigate();
  const settings = "experimental_toSettings" in nav && nav.experimental_toSettings;
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "runs", input: null });
  const profile = experimental_useRpcQuery({ contract: rpcContract, method: "profile", input: null });
  const [form, setForm] = useState(!!initial);
  const [selected, select] = useState("");
  const [filter, setFilter] = useState(0);
  const tasks = data ?? [];
  const active = tasks.filter(isActive);
  const queue = active.filter((r) => r.kind === "review").sort(reviewOrder);
  const tabs = [
    { label: "Обзор", items: active, empty: "Запустите цикл в треде или создайте задачу." },
    {
      label: "Нужен ответ",
      items: active.filter(needsAttention),
      empty: "Открытых вопросов нет.",
    },
    { label: "Очередь", items: queue, empty: "Нет запросов на ревью." },
    { label: "Завершены", items: tasks.filter((r) => !isActive(r)), empty: "Нет завершённых задач." },
  ];
  const { items, empty } = tabs[filter];
  let waiting = 0;
  return (
    <div className="pc pc-page">
      <main className="pc-stack">
        <div className="pc-flex">
          <h2>Task Pipeline</h2>
          {typeof settings === "function" && <button onClick={() => settings.call(nav)}>Настройки</button>}
          <button className="pc-primary" onClick={() => setForm(!form)}>
            + Запустить
          </button>
        </div>
        {form && profile.data && (
          <Launch
            profile={profile.data}
            initial={initial}
            close={(id) => {
              setForm(false);
              if (id) {
                select(id);
                setFilter(0);
              }
            }}
          />
        )}
        {(error || profile.error) && <p role="alert">{String(error || profile.error)}</p>}
        <nav className="pc-flex">
          {tabs.map(({ label, items }, i) => (
            <button
              key={label}
              aria-pressed={i === filter}
              onClick={() => {
                setFilter(i);
                select("");
              }}
            >
              {label} · {items.length}
            </button>
          ))}
        </nav>
        {filter === 2 && (
          <p className="pc-sub">
            Один общий ревьюер. Вердикты поступают прямо автору. Ожидающие запросы идут по очереди.
          </p>
        )}
        {data && !items.length && <p className="pc-empty">{empty}</p>}
        {items.map((r) => {
          const expanded = r.id === selected || filter === 1;
          return (
            <div key={r.id}>
              <div className="pc-sub pc-title">
                {filter === 2
                  ? [
                      r.paused ? "Пауза" : r.pending ? "На ревью" : `№ ${++waiting} в очереди`,
                      names[r.step],
                      "раунд " + r.round,
                      r.revision?.slice(0, 10),
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : r.request.goal}
              </div>
              <TaskCard run={r} expanded={expanded} />
            </div>
          );
        })}
      </main>
    </div>
  );
}
