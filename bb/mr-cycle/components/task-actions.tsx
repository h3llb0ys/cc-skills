import { useRpc } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import { peer, stepLabel } from "../routes";
import { useState } from "react";
import {
  jsonData,
  missingParticipant,
  nextStops,
  stopLabels,
  type Command,
  type Card,
  type Step,
} from "../pipeline";

export function useRunCommand(run: Card, onSuccess?: (input: Omit<Command, "id">) => void) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(input: Omit<Command, "id">) {
    setBusy(true);
    setError("");
    try {
      await rpc.call("change", jsonData({ ...input, id: run.id }));
      onSuccess?.(input);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, submit };
}

type Actions = { disabled: boolean; act: (input: Omit<Command, "id">) => Promise<void> };
export function ReviewResult({
  run,
  act,
  disabled,
  preview = false,
}: Actions & { run: Card; preview?: boolean }) {
  const [feedback, edit] = useState<string>();
  const plan = run.decision?.plan ?? true;
  const step = plan ? peer(run.step, "plan") : run.step;
  return (
    <section className={preview ? "pc-feedback" : undefined}>
      {!preview && (
        <>
          <b>{plan ? "Проверенный план · " + run.revision?.slice(0, 10) : run.label}</b>
          <p>{run.lastSummary}</p>
        </>
      )}
      {feedback === undefined ? (
        <button type="button" disabled={disabled} onClick={() => edit("")}>
          {preview ? "На доработку" : "Вернуть на доработку"}
        </button>
      ) : (
        <>
          <textarea
            aria-label="Замечания"
            placeholder="Что исправить?"
            autoFocus
            rows={3}
            maxLength={1200}
            value={feedback}
            onChange={(e) => edit(e.target.value)}
          />
          <div className="pc-flex">
            <button
              type="button"
              className="pc-primary"
              disabled={disabled || !feedback.trim()}
              onClick={() =>
                void act({ action: "repeat", step, expected: run.updated, value: feedback.trim() })
              }
            >
              Отправить замечания
            </button>
            <button type="button" disabled={disabled} onClick={() => edit(undefined)}>
              Отмена
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export function ContinueTask({ run, act, disabled }: Actions & { run: Card }) {
  const stops = nextStops(run);
  const [stop, setStop] = useState(stops[0]);
  const plan = run.profile.stop === "plan";
  const label = plan
    ? run.approval
      ? "Перейти к реализации"
      : "Согласовать и реализовать"
    : "Продолжить работу";
  return (
    <section>
      {plan && <b>Редакция плана · {run.revision?.slice(0, 10)}</b>}
      {run.lastSummary && <p>{run.lastSummary}</p>}
      {!plan && (
        <label>
          До какого этапа
          <select value={stop} onChange={(e) => setStop(e.target.value as typeof stop)}>
            {stops.map((s) => (
              <option key={s} value={s}>
                {stopLabels[s]}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="pc-flex">
        <button
          type="button"
          className="pc-primary"
          disabled={disabled || (plan && !run.revision)}
          onClick={() =>
            void act({
              action: "continue",
              stop,
              value: "Пользователь выбрал в BB «" + label + "»" + (plan ? "" : " · " + stopLabels[stop]),
              ...(plan ? { revision: run.revision } : {}),
            })
          }
        >
          {label}
        </button>
        <span className="pc-sub">{plan ? "Локально, без публикации" : "Автор и история сохранятся"}</span>
      </div>
    </section>
  );
}

export function Question({
  issue,
  disabled,
  act,
  drafts,
  draftId,
}: Actions & {
  issue: NonNullable<Card["issue"]>;
  drafts?: Map<string, string>;
  draftId: string;
}) {
  const [answer, setAnswer] = useState(drafts?.get(draftId) ?? "");
  return (
    <section>
      <b>{issue.question}</b>
      <p>Зависит от ответа — {issue.blocked}</p>
      <p>Можно продолжить — {issue.independent}</p>
      <form
        className="pc-flex"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void act({ action: "answer", value: answer });
        }}
      >
        <input
          required
          placeholder="Решение по вопросу"
          value={answer}
          onChange={(e) => {
            setAnswer(e.target.value);
            drafts?.set(draftId, e.target.value);
          }}
        />
        <button className="pc-primary" disabled={disabled || !answer.trim()}>
          Ответить
        </button>
      </form>
    </section>
  );
}

const labels = {
  repeat: "Повторить этап",
  retry: "Повторить потерянный запрос",
  transfer: "Передать управление",
  author: "Сменить автора",
  reviewer: "Сменить ревьюера",
  finish: "Остановить процесс",
};
type Action = keyof typeof labels;
export function TaskMenu({ run, disabled, act }: Actions & { run: Card }) {
  const options = run.repeatable;
  const missing = missingParticipant(run);
  const [choice, setChoice] = useState<Action>(missing ?? "repeat");
  const [value, setValue] = useState("");
  const actions = (Object.keys(labels) as Action[]).filter((action) => {
    if (action === "repeat") return !run.pending && options.length > 0;
    if (run.step === "done" || (run.direct && action === "reviewer")) return false;
    if (action === "retry") return !!run.pending && !run.pending.submitted;
    return action === "finish" || !run.pending || action === missing;
  });
  const action = actions.includes(choice) ? choice : actions[0];
  const target = ["transfer", "author", "reviewer"].includes(action);
  return (
    <form
      className="pc-stack"
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const step = new FormData(e.currentTarget).get("step") as Step | null;
        if (action === "retry") void act({ action, value, expected: run.updated });
        else void act(step ? { action, value, step } : { action, value });
      }}
    >
      <select
        aria-label="Действие"
        value={action}
        onChange={(e) => {
          setChoice(e.target.value as Action);
          setValue("");
        }}
      >
        {actions.map((k) => (
          <option key={k} value={k}>
            {k === missing
              ? "Привязать созданный тред " + (k === "author" ? "автора" : "ревьюера")
              : labels[k]}
          </option>
        ))}
      </select>
      {action === "repeat" && (
        <select name="step" aria-label="Этап" defaultValue={options.at(-1)}>
          {options.map((step) => (
            <option key={step} value={step}>
              {[run.recipe?.stages.find((s) => s.id === step)?.trail, stepLabel(run, step)]
                .filter(Boolean)
                .join(" › ")}
            </option>
          ))}
        </select>
      )}
      <input
        required
        placeholder={
          target
            ? "ID треда thr_…"
            : action === "retry"
              ? "Что проверено перед повтором?"
              : action === "finish"
                ? "Причина остановки"
                : "Основание или указания"
        }
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {action === "finish" && <p>Новые поручения не поступят. Текущий ход продолжится до завершения.</p>}
      {action === "reviewer" && !missing && <p>При ревью контекст выбранного треда будет очищен.</p>}
      <button className="pc-outline" disabled={disabled || !value.trim()}>
        Подтвердить действие
      </button>
    </form>
  );
}
