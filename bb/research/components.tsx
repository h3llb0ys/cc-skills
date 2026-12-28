import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft, ChartNoAxesColumn, ChevronDown, ChevronRight, CircleCheck, CircleDashed, CirclePause,
  CodeXml, FileText, FlaskConical, GitPullRequest, Lightbulb, Link2, MessageCircleQuestion,
  MessagesSquare, Search, X,
} from "lucide-react";
import { search, status, type Question, type SavedLink, type Status } from "./model";

const statuses = {
  idea: ["Идея", Lightbulb],
  active: ["В работе", CircleDashed],
  review: ["Ревью", GitPullRequest],
  waiting: ["Ждут меня", MessageCircleQuestion],
  done: ["Решено", CircleCheck],
  deferred: ["Отложено", CirclePause],
} as const;
const destinations = {
  source: ["Источник", MessagesSquare],
  research: ["Замеры", ChartNoAxesColumn],
  implementation: ["Код", CodeXml],
  review: ["Ревью", GitPullRequest],
  report: ["Отчёт", FileText],
} as const;
const filters = ["Все", "Ждут меня", "Без задачи"] as const;
type Target = SavedLink | { kind: "decision"; threadId: string; messageSeq?: number };
type Props = {
  direct?: Question[];
  questions: Question[];
  projects: { id: string; name: string }[];
  busy: boolean;
  refreshError?: string;
  navigate: (q: Question, target: Target) => Promise<void>;
  update: (q: Question, status: Status) => Promise<Question>;
};

function StatusPicker({ q, busy, onChange }: { q: Question; busy: boolean; onChange: (value: Status) => void }) {
  const [label, Icon] = statuses[q.status];
  return <label className={"rs-status rs-" + q.status}>
    <Icon size={15} />{label}
    <select aria-label={"Статус · " + q.title} disabled={busy} value={q.status}
      onChange={event => onChange(status.parse(event.target.value))}>
      {status.options.map(s => <option value={s} key={s}>{statuses[s][0]}</option>)}
    </select>
  </label>;
}

function Details({ q, byId, project, open, follow }: {
  q: Question; byId: Map<string, Question>; project?: string;
  open: (target: Target) => void; follow: (id: string) => void;
}) {
  const roleOf = (link: SavedLink) => link.kind === "thread" ? link.role : link.kind;
  const counts = new Map<string, number>();
  for (const role of q.links.map(roleOf)) counts.set(role, (counts.get(role) ?? 0) + 1);
  const decision = q.decision;
  const showDecision = decision !== "manual" && (decision.messageSeq !== undefined ||
    !q.links.some(l => l.kind === "thread" && l.threadId === decision.threadId));
  return <div className="rs-details">
    <div className="rs-links">
      {q.links.map((link, index) => {
        const role = roleOf(link);
        const [label, Icon] = destinations[role];
        const title = link.kind === "thread" ? link.title : link.path;
        const suffix = (counts.get(role) ?? 0) > 1 ? title : role === "implementation" ? q.task : null;
        return <button type="button" key={index} title={title} onClick={() => open(link)}>
          <Icon size={14} />{suffix ? label + " · " + suffix : label}
        </button>;
      })}
      {showDecision && <button type="button" onClick={() => open({ kind: "decision", ...decision })}>
        <MessagesSquare size={14} />Смена статуса
      </button>}
      {q.relatedIds.map(id => <button type="button" key={id} onClick={() => follow(id)}>
        <Link2 size={14} />{byId.get(id)?.title}
      </button>)}
    </div>
    {q.summary && <p>{q.summary}</p>}
    {q.next && <p><strong>{q.status === "waiting" ? "Вопрос" : "Дальше"} · </strong>{q.next}</p>}
    <div className="rs-meta">
      {[project, q.task, new Date(q.statusChangedAt).toLocaleDateString("ru-RU"),
        decision === "manual" && "Статус изменён вручную"].filter(Boolean).join(" · ")}
    </div>
  </div>;
}

export function Research({ questions, projects, direct, update, navigate, busy, refreshError }: Props) {
  const banner = !!direct;
  const [expanded, setExpanded] = useState(!banner);
  const [project, setProject] = useState("");
  const [filter, setFilter] = useState<typeof filters[number]>("Все");
  const [query, setQuery] = useState("");
  const [path, setPath] = useState<string[]>([]);
  const selected = path.at(-1);
  const back = () => setPath(path.slice(0, -1));
  const expandedRow = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const row = expandedRow.current;
    const panel = row?.parentElement;
    if (!panel || !row) return;
    const top = row.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    if (top < 0 || top + row.offsetHeight > panel.clientHeight) panel.scrollTop += top;
  }, [selected, expanded, banner]);
  const [error, setError] = useState("");
  const scope = direct ?? search(questions, { query }).filter(q => !project || q.projectId === project);
  const byId = new Map(questions.map(q => [q.id, q]));
  const projectName = (id: string) => projects.find(p => p.id === id)?.name || id;
  const waiting = scope.filter(q => q.status === "waiting").length;
  const rows = filter === "Все" ? scope : scope.filter(q => filter === "Ждут меня" ? q.status === "waiting" : !q.task);
  // A refresh may remove the original row or unlink a step in the open path.
  const invalid = path.findIndex((id, i) => i === 0
    ? !rows.some(q => q.id === id)
    : !byId.get(path[i - 1])?.relatedIds.includes(id));
  if (invalid >= 0) setPath(path.slice(0, invalid));
  const target = path.length > 1 && selected && byId.get(selected);

  function run(action: Promise<unknown>) {
    setError("");
    void action.catch(e => setError(e instanceof Error ? e.message : String(e)));
  }

  return <section className={"rs-root " + (banner ? "rs-banner" : "rs-board")}>
    {banner ? <div className="rs-head">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <strong>Исследования</strong><span>Открыто · {scope.length}</span>
        {!!waiting && <span className="rs-waiting">Ждут · {waiting}</span>}
      </button>
    </div> : <>
      <h2><FlaskConical size={19} />Исследования</h2>
      <div className="rs-tools">
        <label><Search size={15} /><input type="search" aria-label="Поиск исследований"
          placeholder="Вопрос, итог, задача или тред" value={query} onChange={event => { setPath([]); setQuery(event.target.value); }} /></label>
        <select aria-label="Проект" value={project} onChange={event => { setPath([]); setProject(event.target.value); }}>
          <option value="">Все проекты</option>
          {[...new Set(questions.map(q => q.projectId))].map(id => <option key={id} value={id}>{projectName(id)}</option>)}
        </select>
      </div>
      <div className="rs-filters">{filters.map(f => <button type="button" key={f}
        aria-pressed={f === filter} onClick={() => { setPath([]); setFilter(f); }}>
        {f}{f === "Ждут меня" && !!waiting && <span>{waiting}</span>}
      </button>)}</div>
    </>}
    {expanded && <>
      {(error || refreshError) && <div role="alert">{error || refreshError}
        {error && <button type="button" aria-label="Скрыть ошибку" onClick={() => setError("")}><X size={14} /></button>}
      </div>}
      {target && <button type="button" className="rs-back" onClick={back}><ArrowLeft size={14} />Назад</button>}
      <div className="rs-list">
        {!target && !rows.length && <p className="rs-empty">{questions.length ? "По этим условиям ничего нет." : "Попроси агента в треде записать идею или начать исследование."}</p>}
        {(target ? [target] : rows).map(q => {
          const active = q.id === selected;
          const Chevron = active ? ChevronDown : ChevronRight;
          const hint = q.status === "waiting" ? q.next || q.summary : q.summary || q.next;
          return <article key={q.id} ref={banner && active ? expandedRow : null}>
            <div className="rs-row">
              <StatusPicker q={q} busy={busy} onChange={s => run(update(q, s))} />
              <button type="button" className="rs-subject" aria-expanded={active} onClick={active ? back : () => setPath([q.id])}>
                <strong title={q.title}>{q.title}</strong>
                {!active && <span title={hint}>{hint || q.task}</span>}
                <Chevron size={15} />
              </button>
            </div>
            {active && <Details q={q} byId={byId} project={banner ? undefined : projectName(q.projectId)}
              open={link => run(navigate(q, link))} follow={id => setPath([...path, id])} />}
          </article>;
        })}
      </div>
    </>}
  </section>;
}
