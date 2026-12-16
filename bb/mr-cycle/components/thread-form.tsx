import { useState } from "react";
import { experimental_useSidebarThreads, useRpc } from "@get-bb/plugin-sdk/app";
import { ThreadPicker } from "../../shared-ui/thread-picker";
import { rpcContract } from "../contract";
import type { EditorProps } from "../../shared-ui/tasks/board-tools";

const kinds = ["Существующий", "Новый", "Сабтред"];

export function ThreadForm({ done, cancel }: EditorProps) {
  const sidebar = experimental_useSidebarThreads();
  const rpc = useRpc<typeof rpcContract>();
  const [kind, setKind] = useState(0);
  const [id, choose] = useState("");
  const [picker, pick] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [requests] = useState(() => new Map<string, string>());
  const target = sidebar.threads.find((t) => t.id === id && !t.isHidden && !t.isArchived);
  const eligible = target && (!kind || target.environment?.id);
  const label = ["Рабочий тред", "Взять окружение из треда", "Родительский тред"][kind];
  return (
    <>
      <form
        className="pc-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!eligible || busy) return;
          const form = new FormData(e.currentTarget);
          const title = String(form.get("title") ?? "").trim();
          // A retry to the same destination may already have sent its first message.
          const destination = kind + ":" + id;
          const requestId = requests.get(destination) ?? crypto.randomUUID();
          if (kind) requests.set(destination, requestId);
          setBusy(true);
          fail("");
          try {
            const thread = await rpc.call(
              "pin",
              kind
                ? {
                    action: "spawn",
                    project: target.projectId,
                    requestId,
                    base: target.id,
                    child: kind === 2,
                    title,
                    message: String(form.get("message") ?? "").trim(),
                  }
                : { action: "pin", threadId: target.id, title },
            );
            done(thread, "thread");
          } catch (e) {
            fail(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="cb-modes">
          {kinds.map((name, i) => (
            <button
              key={name}
              type="button"
              disabled={busy}
              aria-pressed={kind === i}
              onClick={() => setKind(i)}
            >
              {name}
            </button>
          ))}
        </div>
        <label>
          Название{!kind && " · необязательно"}
          <input
            name="title"
            maxLength={200}
            required={!!kind}
            placeholder={kind ? "Название задачи" : target?.displayTitle}
          />
        </label>
        <div>
          <div className="cb-caption">{label}</div>
          <button type="button" className="cb-pick" disabled={busy} onClick={() => pick(true)}>
            {target?.displayTitle || "Выбрать тред…"}
          </button>
          {!!kind && target && <small>{target.environment?.path || "Нужно рабочее окружение"}</small>}
        </div>
        {kind ? (
          <label>
            Первое сообщение
            <textarea name="message" maxLength={12000} required />
          </label>
        ) : (
          <p className="pc-sub">Только ссылка на тред. Без отправки сообщений и регистрации в Work.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="pc-flex">
          <button className="pc-primary" disabled={busy || !eligible}>
            {kind ? "Отправить и добавить" : "На доску"}
          </button>
          <button type="button" disabled={busy} onClick={cancel}>
            Отмена
          </button>
        </div>
      </form>
      {picker && (
        <ThreadPicker
          title={label}
          threads={sidebar.threads}
          projects={sidebar.projects}
          status={sidebar.status}
          selectedId={id}
          eligible={(t) => !kind || !!t.environment?.id}
          onChoose={(thread) => {
            choose(thread);
            pick(false);
          }}
          onClose={() => pick(false)}
        />
      )}
    </>
  );
}
