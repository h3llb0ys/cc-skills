import { ChevronDown, FolderGit2, GitBranch, MessageSquare, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { experimental_useRpcQuery as useQuery, experimental_useRpcMutation as useMutation } from "@get-bb/plugin-sdk/app";
import { ThreadPicker } from "../thread-picker";
import { work } from "../../companion/board/contract";
import { draftTask, firstMessage } from "../../companion/board/task-draft";
import { segment, type AddRequest, type BoardData } from "../../companion/board/task-contract";
import type { PickerThread } from "../thread-tree";
import type { BoardModel } from "./task-hooks";
import { canExecute } from "./task-board-model";
import { ToolButton } from "./tool-button";

export type AddSeed = { title?: string; parentId?: string; threadId?: string; taskId?: string };
type Props = {
  seed: AddSeed;
  data: BoardData;
  model: BoardModel;
  cancel(): void;
  done(): void;
};
const modes = { existing: "Существующий", new: "Новый", child: "Сабтред" } as const;

export function TaskAddForm({ seed, data, model, cancel, done }: Props) {
  const { scope, projects } = data;
  const { sidebar, workThreads: threads, rows } = model;
  const add = useMutation({ ...work, method: "tasks_add" });
  const bind = useMutation({ ...work, method: "tasks_action" });
  const sending = add.isPending;
  const parent = rows.find(row => row.task.id === seed.parentId);
  const presetRow = rows.find(row => row.task.id === seed.taskId);
  const preset = presetRow?.task;
  const [quick, setQuick] = useState(!!seed.taskId);
  const [raw, setRaw] = useState<string>();
  const [localKey, setLocalKey] = useState<string>();
  const [chosenProject, setProject] = useState("");
  const [mode, setMode] = useState<AddRequest["mode"]>(seed.parentId ? "child" : seed.threadId ? "existing" : "new");
  const [selected, select] = useState<string>();
  const [picking, setPicking] = useState(false);

  const links = model.jira.data;
  const fromThread = seed.threadId ? links?.[seed.threadId] ?? [] : [];
  const value = raw ?? preset?.key ?? seed.title ?? (fromThread.length === 1 ? fromThread[0].key : "");
  const draft = draftTask(value, model.instance);
  const key = preset?.key ?? (draft.jira ? draft.key : localKey ?? draft.key ?? "");
  const jira = !!draft.jira && !preset;
  const [lookup, setLookup] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setLookup(jira ? key : ""), 350);
    return () => clearTimeout(timer);
  }, [jira, key]);
  const detail = useQuery({ ...work, method: "tasks_issue", input: { scope, key: lookup }, enabled: !!lookup && lookup === key });
  const matches = data.tasks.filter(t => t.key === key);
  const project = parent?.task.project || preset?.project || chosenProject ||
    (matches.length === 1 ? matches[0].project : projects.length === 1 ? projects[0] : "");
  const existing = matches.find(t => t.project === project);
  const suggestions = !jira ? [] : threads.filter(t => !t.isHidden && !t.isArchived &&
    links?.[t.id]?.some(i => i.key === key && (!model.instance || i.url === model.instance + "/browse/" + key)));
  const cached = links?.[suggestions[0]?.id]?.find(i => i.key === key);
  const ticket = (lookup === key && detail.data?.key === key ? detail.data : null) ?? cached;
  const title = existing?.title || (jira ? ticket?.summary || key : value.trim());
  const targetId = selected || (mode === "child" && parent?.live.primary) || seed.threadId ||
    (suggestions.length === 1 && suggestions[0].id);
  const idle = mode === "existing" && !existing ? new Set(threads.filter(canExecute).map(t => t.id)) : null;
  const usable = (t: PickerThread) =>
    !t.isHidden && !t.isArchived && (mode !== "child" || !!t.environment?.id) &&
    !(quick && presetRow?.roots.includes(t.id)) && (!idle || idle.has(t.id));
  const target = threads.find(t => t.id === targetId && !t.isHidden && !t.isArchived);
  function choose(id: string) {
    if (quick && preset)
      return void bind.mutate({ action: "bind", scope, id: preset.id, threadId: id }).then(cancel, () => {});
    select(id);
    setPicking(false);
    add.reset();
  }
  const needsThread = mode !== "new";
  const linked = existing && mode === "existing" && target && data.bindings[existing.id]?.includes(target.id);
  const busy = needsThread && target && !usable(target);
  const conflict = seed.parentId && !parent ? "Родительская задача исчезла." :
    seed.taskId && !preset ? "Задача больше не открыта." :
    parent && existing ? "Задача уже открыта. Укажи другую подзадачу." :
    parent?.task.problem || existing?.problem || draft.error || (value.trim() && (!key || key.length > 100 || !segment.test(key)) ? "Проверь ключ задачи." : "");
  const first = firstMessage(project, key, !!existing);
  const threadId = needsThread ? target?.id : undefined;
  const requestId = useMemo(() => crypto.getRandomValues(new Uint32Array(4)).join("-"), [first, mode, threadId]);
  const label = mode === "child" ? "Родительский тред" : "Рабочий тред";
  const disabled = !key || !title || !project || !!busy || !!conflict || !!linked || (needsThread && !target) ||
    !!data.adding || !!data.closing.length || sending;
  function submit(form: HTMLFormElement) {
    if (disabled) return;
    const message = new FormData(form).get("message")?.toString().trim();
    void add.mutate({
      scope, key, project, title: title.slice(0, 500), mode, requestId,
      ...(threadId && { threadId }),
      ...(parent ? { parent: { id: parent.task.id, version: parent.task.version } } : {}),
      ...(existing ? { version: existing.version } : {}),
      ...(message && { message }),
    }).then(done, () => {}); // The mutation exposes the error below.
  }
  const choices = quick ? threads.filter(t => presetRow?.source.has(t.id)) : suggestions;
  const picker = ((quick && !!preset) || picking) && (
    <ThreadPicker title={quick ? "Привязать тред · " + key : label}
      threads={threads} projects={sidebar.projects} status={sidebar.status} eligible={usable}
      selectedId={target?.id} onChoose={choose} onClose={quick ? cancel : () => setPicking(false)}
      disabled={bind.isPending} afterSearch={bind.isPending ? <p role="status">Сохраняю выбор…</p> :
        bind.error && <p role="alert">{bind.error.message}</p>}
      beforeSearch={<div className="cb-context">
        {choices.filter(usable).map(t => <button key={t.id} disabled={bind.isPending} onClick={() => choose(t.id)}>
          {quick ? presetRow?.source.get(t.id) : "По Jira"} · {t.displayTitle}
        </button>)}
        {quick && <button disabled={bind.isPending} onClick={() => setQuick(false)}>Новый тред или сабтред</button>}
      </div>} />
  );
  if (quick && preset) return picker;
  return (
    <aside className="cb-add" onKeyDown={e => {
      if (e.key === "Escape" && !picking && !sending) cancel();
    }}>
      <form onSubmit={e => { e.preventDefault(); submit(e.currentTarget); }}>
        <div className="cb-line">
          <strong>{parent ? "Подзадача · " + parent.task.key : existing ? "Привязать тред" : "Добавить задачу"}</strong>
          <ToolButton icon={X} label="Закрыть форму" onClick={cancel} disabled={sending} />
        </div>
        <fieldset disabled={sending}>
          <div className="cb-add-fields">
            <div>
              <label>Задача
                <span className="cb-input"><Search size={15} />
                  <input autoFocus placeholder="Ключ Jira, ссылка или название" value={value}
                    maxLength={500} readOnly={!!preset} onChange={e => {
                      setRaw(e.target.value); setLocalKey(undefined); add.reset();
                    }} />
                </span>
              </label>
              {!preset && !draft.error && value.trim() && !jira && (
                <label>Локальный ключ<input value={key} maxLength={100} onChange={e => setLocalKey(e.target.value)} /></label>
              )}
              {fromThread.length > 1 && !value && fromThread.map(link =>
                <button type="button" key={link.key} onClick={() => setRaw(link.key)}>{link.key}</button>)}
              {conflict ? <p role="alert">{conflict}</p> : existing ?
                <p className="cb-found">Уже на доске · {existing.title}</p> : jira && (
                  <p className="cb-line">
                    <span>{ticket?.summary || (lookup !== key || detail.isFetching ? "Ищу в Jira…" : "Нет данных Jira · сохранится ключ")}</span>
                    {ticket?.workflowStatus && <small>{ticket.workflowStatus.name}</small>}
                  </p>
                )}
            </div>
            <label>Проект Companion
              <span className="cb-input"><FolderGit2 size={16} />
                <select value={project} disabled={!!parent || !!preset} onChange={e => setProject(e.target.value)}>
                  <option value="">Выбрать проект…</option>
                  {projects.map(p => <option key={p}>{p}</option>)}
                </select>
              </span>
              {!projects.length && <small>В Work нет проектов</small>}
            </label>
          </div>
          <div className="cb-caption">Тред</div>
          <div className="cb-modes" role="group" aria-label="Тип треда">
            {(Object.keys(modes) as AddRequest["mode"][]).map(id => (
              <button key={id} type="button" aria-pressed={mode === id} onClick={() => {
                if (mode !== id) { setMode(id); add.reset(); }
              }}>{modes[id]}</button>
            ))}
          </div>
          {needsThread && <>
            <div className="cb-caption">{label}
              {target && suggestions.includes(target) && <small>По Jira</small>}
            </div>
            <button type="button" className="cb-pick" aria-label={label} aria-haspopup="dialog" onClick={() => setPicking(true)}>
              <MessageSquare size={15} /><span>{target?.displayTitle || "Выбрать тред…"}</span><ChevronDown size={14} />
            </button>
            {mode === "child" && target?.environment?.path &&
              <p className="cb-meta"><GitBranch size={13} /> {target.environment.path}</p>}
          </>}
          {busy && <p role="alert">{mode === "child" ? "У родителя нет окружения. Выбери другой тред." :
            "Тред занят или недоступен. Выбери другой или создай сабтред."}</p>}
          {mode !== "existing" &&
            <details>
              <summary>Первое сообщение</summary>
              <textarea key={first} name="message" aria-label="Первое сообщение" rows={3} defaultValue={first} maxLength={2000} />
            </details>}
          {add.error && <p role="alert">{add.error.message}</p>}
          <div className="cb-add-actions">
            <button type="button" onClick={cancel}>Отмена</button>
            <button type="submit" className="cb-primary" disabled={disabled}>
              {sending ? "Отправляю…" : linked ? "Уже привязан" : existing ? "Привязать" :
                mode === "child" ? "Добавить с сабтредом" : mode === "new" ? "Добавить с тредом" : "Добавить"}
            </button>
          </div>
        </fieldset>
      </form>
      {picker}
    </aside>
  );
}
