import { useEffect, useState, type ComponentProps } from "react";
import {
  experimental_FileLink as FileLink,
  experimental_Icon as Icon,
  experimental_useSidebarThreads,
  useBbNavigate,
  useRpc,
  experimental_useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import { op, stepLabel } from "../routes";
import { RunRoute } from "./run-route";
import { nextStops, canAssist, isActive, stageProgress, type Command, type Card } from "../pipeline";
import { ContinueTask, Question, TaskMenu } from "./task-actions";

// The banner can be mounted inside the composer. Its controls must never submit a message.
function Button(props: ComponentProps<"button">) {
  return <button {...props} type="button" />;
}

const completed = {
  research: "Исследование готово",
  spec: "Спецификация готова",
  plan: "План готов",
  local: "Локально готово",
};

function status(r: Card) {
  if (r.stopped) return "Остановлено";
  if (r.step === "done" && r.request.endAt) return "Завершено · " + stepLabel(r, r.request.endAt);
  if (r.step === "done") return r.profile.mode === "cycle" ? "Готово" : completed[r.profile.stop];
  if (r.error) return "Сбой";
  if (r.atBreakpoint) return "Перед этапом";
  if (r.paused) return "Пауза";
  if (r.kind === "review") return r.pending ? "На ревью" : "В очереди";
  if (r.kind === "resolve") return "Разбор ревью";
  return stepLabel(r, r.step);
}

function Documents({ run }: { run: Card }) {
  const { threads } = experimental_useSidebarThreads();
  const environmentId = threads.find((t) => t.id === run.author)?.environment?.id;
  return (
    <div className="pc-links">
      {run.links.map((path) => {
        const prefix = run.workspace && run.workspace + "/";
        const local = prefix && path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
        return local && environmentId ? (
          <FileLink key={path} target={{ kind: "workspace", environmentId, path: local }}>
            {local}
          </FileLink>
        ) : (
          <span key={path}>{path}</span>
        );
      })}
    </div>
  );
}

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return [hours && hours + " ч", minutes && (minutes % 60) + " мин", !hours && (seconds % 60) + " с"]
    .filter(Boolean)
    .join(" ");
}

function Timing({ run }: { run: Card }) {
  const [now, tick] = useState(Date.now);
  const live = isActive(run) && run.startedAt !== undefined;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (run.startedAt === undefined) return null;
  return (
    <div
      className="pc-sub"
      style={{ fontVariantNumeric: "tabular-nums" }}
      title="Общее время с паузами и ожиданием. Время поручения — с момента отправки до завершения хода."
    >
      Всего · {duration((run.finishedAt ?? now) - run.startedAt)}
      {run.pending?.startedAt !== undefined && " · Текущий ход · " + duration(now - run.pending.startedAt)}
    </div>
  );
}

function Progress({ run }: { run: Card }) {
  const progress = stageProgress(run);
  if (run.stopped || !progress) return null;
  const { route, index, current, position } = progress;
  const complete = run.step === "done";
  const waiting =
    run.pending && !run.pending.submitted && !run.pending.missingReport && !run.paused && !run.error;
  const title = complete
    ? `Пройдено этапов · ${position}`
    : `Этап ${current} из ${route.length} · ${stepLabel(run, run.step)}`;
  return (
    <span className="pc-progress" title={title} data-waiting={waiting || undefined}>
      {complete ? position : `Этап ${position}`}
      <span aria-hidden="true" style={route.length > 30 ? { gap: 0 } : undefined}>
        {route.map((step, i) => (
          <i
            key={step}
            title={`${i + 1}. ${stepLabel(run, step)}`}
            data-state={i < index ? "done" : i === index ? "current" : "pending"}
          />
        ))}
      </span>
    </span>
  );
}

export function TaskCard({
  run: r,
  expanded = false,
  drafts,
}: {
  run: Card;
  expanded?: boolean;
  drafts?: Map<string, string>;
}) {
  const [view, setView] = useState(expanded ? "detail" : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const nav = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const done = !isActive(r);
  const label = status(r);
  const modeName = r.recipe?.name ?? (r.profile.mode === "cycle" ? "MR Cycle" : "Task Pipeline");
  const hint = !done && (r.paused || r.error) ? stepLabel(r, r.step) : r.request.goal;
  const plan = op(r.step) === "approval";
  const trail = r.recipe?.stages.find((s) => s.id === r.step)?.trail;
  const path = trail && trail + " › " + stepLabel(r, r.step) + (r.round ? " · раунд " + r.round : "");
  const extend = nextStops(r).length > 0;
  const assist = canAssist(r);
  const toggle = (to: string) => {
    setView(view === to ? (expanded ? "detail" : "") : to);
    setError("");
  };
  async function act(input: Omit<Command, "id">) {
    setBusy(true);
    setError("");
    try {
      await rpc.call("change", { ...input, id: r.id });
      if (input.action === "answer" && r.issue) drafts?.delete(r.id + "#" + r.issue.question);
      setView(expanded ? "detail" : "");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="pc pc-card" aria-busy={busy}>
      <div className="pc-row">
        {expanded ? (
          <strong className="pc-board-step">{label}</strong>
        ) : (
          <>
            <Button
              className="pc-main"
              aria-expanded={!!view}
              title={path ?? r.request.goal}
              onClick={() => toggle("detail")}
            >
              <i
                className="pc-dot"
                data-state={done ? "done" : r.paused || r.error || r.issue || plan ? "attention" : "active"}
              />
              <strong>{r.request.key}</strong>
              {(!path || label !== stepLabel(r, r.step)) && <span className="pc-label">{label}</span>}
              <Progress run={r} />
              {path ? (
                <span className="pc-hint pc-crumb" title={path}>
                  <bdi>{path}</bdi>
                </span>
              ) : (
                <span className="pc-hint">
                  {r.round ? `${stepLabel(r, r.step)} · раунд ${r.round}` : hint}
                </span>
              )}
            </Button>
            {extend && (
              <Button className="pc-next" onClick={() => toggle("continue")}>
                Продолжить
                <Icon name="ArrowRight" />
              </Button>
            )}
            {assist && (
              <Button className="pc-warn" onClick={() => toggle("help")}>
                {r.assistance === "uncertain" ? "Сверить тред" : r.assistance ? "Отправлено" : "Разобраться"}
              </Button>
            )}
            {r.issue && (
              <Button className="pc-warn" title={r.issue.question} onClick={() => toggle("question")}>
                <Icon name="CircleHelp" />1<span> вопрос</span>
              </Button>
            )}
            {plan && !done && (
              <Button className="pc-warn" onClick={() => toggle("plan")}>
                План
              </Button>
            )}
          </>
        )}
        {!done && !r.afterAnswer && (!assist || !r.paused) && (
          <Button
            disabled={busy}
            title={r.paused ? "Продолжить" : "Пауза после текущего хода"}
            onClick={() => void act({ action: r.paused ? "resume" : "pause" })}
          >
            <Icon name={r.paused ? "Play" : "Pause"} />
          </Button>
        )}
        {!r.stopped && (
          <Button title="Управление" onClick={() => toggle("menu")}>
            <Icon name="Ellipsis" />
          </Button>
        )}
        {!expanded && (
          <Button title={view ? "Свернуть" : "Развернуть"} onClick={() => toggle(view || "detail")}>
            <Icon name={view ? "ChevronUp" : "ChevronDown"} />
          </Button>
        )}
      </div>
      {(error || ((!assist || view) && (r.error || r.warning))) && (
        <div role="status" className="pc-error">
          {error || r.error || r.warning}
        </div>
      )}
      {view && (
        <div className="pc-details">
          <Timing run={r} />
          {r.request.endAt && (
            <span className="pc-sub">До шага «{stepLabel(r, r.request.endAt)}» включительно</span>
          )}
          {r.request.startAt && <span className="pc-sub">Старт · {stepLabel(r, r.request.startAt)}</span>}
          {path && <div className="pc-sub pc-path">{path}</div>}
          {expanded ? (
            <>
              <div className="pc-board-meta">
                <span>
                  {modeName}
                  {r.round ? " · раунд " + r.round : ""}
                </span>
                <Progress run={r} />
              </div>
              {r.pending?.submitted && <span className="pc-sub">Отчёт получен, ждём конца хода</span>}
            </>
          ) : (
            <>
              <strong>{r.request.goal}</strong>
              <div className="pc-sub">
                {extend ? label : stepLabel(r, r.step)}
                {r.round ? " · раунд " + r.round : ""} · {modeName}
                {r.pending?.submitted ? " · отчёт получен, ждём конца хода" : ""}
              </div>
            </>
          )}
          {r.issue && (
            <Question
              key={r.issue.question}
              drafts={drafts}
              draftId={r.id + "#" + r.issue.question}
              issue={r.issue}
              act={act}
              disabled={busy || done}
            />
          )}
          {r.author && r.links.length > 0 && <Documents run={r} />}
          {extend && view !== "menu" && (
            <ContinueTask key={r.profile.stop} run={r} act={act} disabled={busy} />
          )}
          {assist && view !== "menu" && (
            <section>
              <b>
                {r.assistance === "uncertain"
                  ? "Доставка не подтверждена"
                  : r.assistance
                    ? "Запрос отправлен координатору"
                    : "Проверка у координатора"}
              </b>
              <p>
                {r.assistance === "uncertain"
                  ? "Проверьте тред координатора. Повторный запрос автоматически не отправляется."
                  : "Координатор сверит историю, файлы и разрешения. Если продолжать безопасно, он возобновит работу."}
              </p>
              <div className="pc-flex">
                {!r.assistance && (
                  <Button
                    className="pc-primary"
                    disabled={busy}
                    onClick={() => void act({ action: "assist" })}
                  >
                    Разобраться и продолжить
                  </Button>
                )}
                <Button onClick={() => setView("menu")}>Вручную</Button>
                {r.paused && !r.needsRepeat && (!r.pending || r.pending.submitted) && (
                  <Button disabled={busy} onClick={() => void act({ action: "resume" })}>
                    Я проверил, продолжить
                  </Button>
                )}
              </div>
            </section>
          )}
          {plan && !done && view !== "menu" && (
            <section>
              <b>Проверенный план · {r.revision?.slice(0, 10)}</b>
              <p>{r.lastSummary}</p>
              <div className="pc-flex">
                <Button
                  className="pc-primary"
                  disabled={busy || !!r.issue}
                  onClick={() =>
                    void act({
                      action: "approve",
                      value: "Пользователь подтвердил план в BB",
                      revision: r.revision,
                    })
                  }
                >
                  Согласовать план
                </Button>
                <Button onClick={() => setView("menu")}>Вернуть на доработку</Button>
              </div>
            </section>
          )}
          {view !== "menu" && (
            <div className="pc-flex">
              {r.step === "done" && !r.stopped && (
                <Button
                  className="pc-outline"
                  onClick={() => nav.toPluginPanel("pipeline", { subPath: "rerun/" + r.id })}
                >
                  Повторить запуск
                </Button>
              )}
              <Button className="pc-outline" onClick={() => toggle("route")}>
                {view === "route"
                  ? "Закрыть этапы"
                  : r.atBreakpoint
                    ? "Проверить поручение"
                    : "Этапы и вводные"}
              </Button>
              {r.atBreakpoint && (
                <span className="pc-sub">
                  Запланированная пауза. После правок примените изменения и продолжите запуск.
                </span>
              )}
            </div>
          )}
          {view === "route" && <RunRoute key={r.id} run={r} act={act} disabled={busy} />}
          {view === "menu" && !r.stopped && (
            <TaskMenu
              key={[r.step, r.kind, r.round, !!r.pending, !!r.pending?.submitted].join("-")}
              run={r}
              act={act}
              disabled={busy}
            />
          )}
          {view === "detail" &&
            (expanded ? (
              <details className="pc-evidence">
                <summary>Цель, критерии и история</summary>
                <p>{r.request.goal}</p>
                <History run={r} />
              </details>
            ) : (
              <History run={r} />
            ))}
          <div className="pc-flex pc-nav">
            {Object.entries({
              Координатор: r.coordinator !== r.author ? r.coordinator : undefined,
              Автор: r.author,
              Ревьюер: r.reviewer,
            }).map(
              ([label, id]) =>
                id && (
                  <Button key={label} onClick={() => nav.toThread(id, { split: true })}>
                    {label}
                  </Button>
                ),
            )}
            {!expanded && <Button onClick={() => nav.toPluginPanel("pipeline")}>Все задачи</Button>}
          </div>
        </div>
      )}
    </article>
  );
}

function History({ run: r }: { run: Card }) {
  const { data: history = [], error } = experimental_useRpcQuery({
    contract: rpcContract,
    method: "history",
    input: { id: r.id },
  });
  return (
    <>
      {r.workspace && (
        <div className="pc-sub">
          {r.workspace} · {r.baseline}
        </div>
      )}
      {r.request.criteria.map((criterion, i) => (
        <div key={i}>
          {i + 1}. {criterion}
        </div>
      ))}
      {r.answers.map((x, i) => (
        <p key={i}>{x}</p>
      ))}
      {r.approval && <p>Основание реализации — {r.approval}</p>}
      {error && <p role="alert">{String(error)}</p>}
      {history.length > 0 && (
        <div className="pc-history">
          {r.step === "done" && <p>{history.at(-1)?.report.summary}</p>}
          {history.map((h) => (
            <details key={h.report.token}>
              <summary>
                {h.title ?? stepLabel(r, h.step)}{" "}
                {h.kind === "review" ? "· ревью" : h.kind === "resolve" ? "· разбор" : ""} {h.round || ""} ·{" "}
                {h.report.outcome === "skipped" ? "Пропущен" : h.report.outcome}{" "}
                {h.durationMs !== undefined && <span className="pc-sub">· {duration(h.durationMs)} </span>}
                <code>{h.report.revision?.slice(0, 8)}</code>
              </summary>
              <p>{h.report.summary}</p>
              {h.report.workCommit && (
                <p>
                  Companion · main · <code>{h.report.workCommit}</code>
                </p>
              )}
              <p>{h.report.proof}</p>
              <p className="pc-sub">{h.report.rules}</p>
              {h.report.evidence?.map((e, i) => (
                <p key={i}>
                  {i + 1}. {e}
                </p>
              ))}
              {h.warning && <p className="pc-error">{h.warning}</p>}
            </details>
          ))}
        </div>
      )}
    </>
  );
}
