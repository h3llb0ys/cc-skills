import { useState } from "react";
import { experimental_useRpcQuery as useQuery } from "@get-bb/plugin-sdk/app";
import { ThreadPicker } from "../shared-ui/thread-picker";
import { contract } from "./contract";
import { canExecute, closeTarget } from "./task-board-model";
import type { BoardData, CloseRequest } from "./task-contract";
import type { BoardModel, Row } from "./task-hooks";

type Props = {
  data: BoardData;
  model: BoardModel;
  chosen: Row[];
  busy: boolean;
  clear(): void;
  close(request: CloseRequest): void;
};

export function CloseBar({ data, model, chosen, busy, clear, close }: Props) {
  const [picking, setPicking] = useState(false);
  const [override, setOverride] = useState<string>();
  const { threads, sidebar } = model;
  const { scope, root } = data;
  const groups = chosen.map(row => row.ids);
  const automatic = closeTarget(groups, threads, root);
  const linked = new Set(groups.flat());
  if (automatic) linked.add(automatic.id);
  const candidates = threads.filter(t => canExecute(t) && (t.environment?.path === root || linked.has(t.id)));
  const ids = candidates.map(t => t.id).sort();
  const checked = useQuery({ contract, method: "tasks_worktrees", input: { scope, ids }, enabled: !!ids.length });
  const allowed = new Map(
    candidates.filter(t => !checked.error && checked.data?.[t.id] === t.environment?.path).map(t => [t.id, t]),
  );
  const checking = !!ids.length && checked.isFetching && !checked.data;
  const recipient = override
    ? allowed.get(override)
    : (allowed.get(automatic?.id ?? "") ?? allowed.get(data.account));

  function submit() {
    if (!recipient) return setPicking(true);
    const path = recipient.environment?.path;
    close({
      scope,
      threadId: recipient.id,
      items: chosen.map(({ task: { id, version } }) => ({ id, version })),
      ...(path && path !== root ? { worktree: path } : {}),
    });
  }
  return (
    <>
      <footer>
        <span>Выбрано · {chosen.length}</span>
        <button disabled={busy} onClick={clear}>
          Снять
        </button>
        {recipient && !checking && (
          <button
            className="cb-destination"
            disabled={busy}
            aria-haspopup="dialog"
            title={"Сменить тред · " + recipient.displayTitle}
            onClick={() => setPicking(true)}
          >
            {override ? "Тред" : "Авто"} · {recipient.displayTitle} ▾
          </button>
        )}
        <button
          className="cb-primary"
          aria-haspopup={recipient ? undefined : "dialog"}
          disabled={busy || !!data.closing.length || !!checking}
          title={
            recipient
              ? "Закрыть задачи и сохранить локальный коммит в main Companion. Треды, Jira и MR останутся без изменений."
              : undefined
          }
          onClick={submit}
        >
          {checking ? "Проверяю тред…" : recipient ? "Закрыть в Companion" : "Выбрать тред…"}
        </button>
      </footer>
      {checked.error && <p role="alert">Не удалось проверить рабочие каталоги тредов.</p>}
      {picking && (
        <ThreadPicker
          title="Тред для закрытия задач"
          threads={threads}
          projects={sidebar.projects}
          status={sidebar.status}
          disabled={busy}
          eligible={t => allowed.has(t.id)}
          selectedId={recipient?.id}
          onClose={() => setPicking(false)}
          onChoose={id => {
            setOverride(id);
            setPicking(false);
          }}
          beforeSearch={<small>Только для отмеченных задач. После выбора нажми «Закрыть в Companion».</small>}
        />
      )}
    </>
  );
}
