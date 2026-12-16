import { canonicalUrl, jiraKey, type JiraIssue, type MR, type PipelineRun } from "./task-integrations";
import { hasWork, type Task } from "./task-contract";

export type LiveThread = {
  id: string;
  displayTitle: string;
  parentThreadId?: string | null;
  status: string;
  hasPendingInteraction?: boolean;
  queuedWork?: string;
  isArchived?: boolean;
  isHidden?: boolean;
};
type Executor = Omit<LiveThread, "displayTitle"> & { environment?: { path: string | null } | null };

export function canExecute(t: Executor) {
  return (
    !!t.environment?.path &&
    !t.isArchived &&
    !t.isHidden &&
    t.status === "idle" &&
    (!t.queuedWork || t.queuedWork === "none") &&
    !t.hasPendingInteraction
  );
}

// Each selected task must lead to the same executor. Never pick a sibling by list order.
export function closeTarget<T extends Executor>(groups: string[][], threads: readonly T[], root: string) {
  if (!groups.length || groups.some(ids => !ids.length)) return;
  const byId = new Map(threads.map(t => [t.id, t]));
  const ids = [...new Set(groups.flat())];
  const paths = ids.map(id => {
    const parents = new Set<string>();
    let node = byId.get(id);
    while (node && !parents.has(node.id)) {
      parents.add(node.id);
      node = node.parentThreadId ? byId.get(node.parentThreadId) : undefined;
    }
    return parents;
  });
  const common = [...paths[0]]
    .filter(id => paths.every(path => path.has(id)))
    .map(id => byId.get(id)!)
    .filter(canExecute);
  return common.find(t => t.environment?.path === root) ?? common[0];
}

export const pipelineId = (run: PipelineRun) => "pipeline:" + run.id;

// A task run has one key per BB project. It need not have a Work directory yet.
export function pipelineTasks(work: Task[], project: string, runs: PipelineRun[]) {
  const active = new Map<string, PipelineRun>();
  const normalize = (key: string) => jiraKey.test(key.toUpperCase()) ? key.toUpperCase() : key;
  for (const run of runs) {
    if (run.project !== project || run.stopped || run.step === "done") continue;
    const key = normalize(run.request.key);
    if (!active.has(key)) active.set(key, run);
  }
  const counts = ownership(work.map(t => [normalize(t.key)]));
  const rows = work.map(task => {
    const key = normalize(task.key);
    return { task, run: active.get(key), temporary: false, uniqueKey: counts.get(key) === 1 };
  });
  for (const [key, run] of active) {
    if (counts.has(key) || run.profile.mode !== "task") continue;
    const summary = run.request.goal.trim();
    const task: Task = {
      id: pipelineId(run), project: "Task Pipeline", key, summary,
      title: summary.split("\n", 1)[0] || key, next: "Пока нет записи в Work",
      stage: "", parent: "", updated: "", problem: "", version: "", documentHash: "",
      file: "", docs: [], links: [], suggestions: [],
    };
    rows.push({ task, run, temporary: true, uniqueKey: true });
  }
  return rows;
}

// Repeated keys across Work projects and ordinary MR cycles require a thread match.
export function linkPipeline(
  run: PipelineRun | undefined,
  uniqueKey: boolean,
  links: ReturnType<typeof resolveThreads>,
  detached: string[],
) {
  const { roots, source } = links;
  if (!run || detached.includes(run.coordinator) || (run.author && detached.includes(run.author))) return;
  if ((!uniqueKey || run.profile.mode !== "task") && !roots.some(id => id === run.author || id === run.coordinator))
    return;
  for (const id of [run.author, run.coordinator]) {
    if (!id || roots.includes(id)) continue;
    roots.push(id);
    source.set(id, id === run.author ? "Автор" : "Координатор");
  }
  return run;
}

type Progress = Pick<PipelineRun, "author" | "coordinator" | "step" | "issue" | "error" | "position" | "label"> &
  { paused?: boolean };

export function indexThreads(threads: readonly LiveThread[]) {
  const byId = new Map(threads.map(t => [t.id, t]));
  const children = new Map<string, string[]>();
  for (const t of threads) {
    if (!t.parentThreadId || t.isArchived || t.isHidden) continue;
    const siblings = children.get(t.parentThreadId) ?? [];
    siblings.push(t.id);
    children.set(t.parentThreadId, siblings);
  }
  return (roots: string[], detached: string[] = []) => {
    const ids = new Set(roots.filter(id => !detached.includes(id)));
    for (const id of ids) {
      for (const child of children.get(id) ?? []) if (!detached.includes(child)) ids.add(child);
    }
    return [...ids].flatMap(id => byId.get(id) ?? []);
  };
}

const phases: Record<string, string> = {
  setup: "Окружение",
  research: "Исследование",
  spec: "Спецификация",
  plan: "План",
  approval: "Согласование",
  verify: "Проверка",
  accept: "Приёмка",
};
export function activity(threads: LiveThread[], run?: Progress) {
  const live = threads.filter(t => !t.isArchived);
  const pending = live.filter(t => t.hasPendingInteraction);
  const failure = live.find(t => t.status === "error" || t.queuedWork === "failed");
  const work = live.find(hasWork);
  const approval = run?.step === "approval";
  const decision = run?.issue?.question || (approval ? "Согласовать план" : run?.error);
  const primary = pending[0]?.id || (decision && run?.coordinator) || failure?.id || work?.id || live[0]?.id ||
    run?.author || run?.coordinator;
  const reason = pending[0]?.displayTitle || decision || (failure && "Ошибка · " + failure.displayTitle) || "";
  const label = pending.length
    ? "Ждёт ответа"
    : decision
      ? approval
        ? "Согласовать"
        : "Нужен ответ"
      : failure
        ? "Ошибка"
        : work
          ? "Работает"
          : "";
  // Older providers only send a step ID. It is not a position in the selected route.
  const stage = run && (run.paused ? "Пауза" : run.position || run.label || phases[run.step] || "Шаг " + run.step);
  const signals = [
    ...pending.map(t => t.id),
    ...(decision ? [run!.coordinator + decision] : []),
    ...(failure ? [failure.id + "!"] : []),
  ];
  return {
    primary,
    label,
    reason,
    signals,
    stage,
    approval: approval && !pending.length,
    running: !!work,
    count: live.length,
  };
}

type Issue = JiraIssue & { stale?: boolean };
type Snapshots = Record<string, { links: MR[] }>;
export type Badge = {
  kind: "jira" | "mr";
  url: string;
  text: string;
  hint: string;
  status?: string;
  done?: boolean;
  color?: string;
  stale?: boolean;
};
export function mrUrl(m: MR) {
  if (
    !/^[a-z0-9.-]+$/i.test(m.hostname) ||
    !/^[\w.-]+(?:\/[\w.-]+)+$/.test(m.project) ||
    m.project.split("/").some(p => p === ".." || p === ".")
  )
    return "";
  return "https://" + m.hostname + "/" + m.project + "/-/merge_requests/" + m.iid;
}
export function explicitMrs(links: string[]) {
  return new Set(
    links.flatMap(raw => {
      const url = canonicalUrl(raw);
      return url && /^\/(?:[\w.-]+\/){2,}-\/merge_requests\/(\d+)$/.test(new URL(url).pathname) ? [url] : [];
    }),
  );
}

// Weaker matches remain suggestions, so a general discussion cannot replace a documented work thread.
export function resolveThreads(
  task: Pick<Task, "key" | "suggestions" | "links">,
  threads: readonly LiveThread[],
  options: {
    manual?: string[];
    detached?: string[];
    account?: string;
    jira?: string[];
    snapshots?: Snapshots;
    uniqueKey?: boolean;
  },
) {
  const { manual = [], detached = [], account, jira = [], snapshots = {}, uniqueKey = true } = options;
  const eligible = threads.filter(t => t.id !== account && !t.isHidden && !t.isArchived);
  const available = new Set(eligible.map(t => t.id));
  const explicit = explicitMrs(task.links);
  const source = new Map<string, string>();
  function add(reason: string, ids: string[]) {
    for (const id of ids) if (available.has(id) && !source.has(id)) source.set(id, reason);
  }
  add("Документ", task.suggestions);
  if (uniqueKey) add("Jira", jira);
  if (explicit.size) {
    const matches = eligible.filter(t => snapshots[t.id]?.links.some(m => explicit.has(mrUrl(m))));
    add("MR", matches.map(t => t.id));
  }
  if (uniqueKey && jiraKey.test(task.key)) {
    const pattern = new RegExp("(^|[^\\p{L}\\p{N}_])" + task.key + "(?![\\p{L}\\p{N}_])", "iu");
    add("Название", eligible.filter(t => pattern.test(t.displayTitle)).map(t => t.id));
  }
  // Choose the tier before removing detached threads so weaker matches cannot take their place.
  const strongest = source.values().next().value;
  const roots = new Set(manual);
  for (const [id, reason] of source) if (reason === strongest) roots.add(id);
  for (const id of detached) roots.delete(id);
  for (const id of manual) source.delete(id);
  return { roots: [...roots], source };
}

export function resolveMrs(
  ids: string[],
  links: string[],
  owners: Map<string, number>,
  snapshots: Snapshots | null,
  automatic: ReadonlyMap<string, string> = new Map(),
) {
  const explicit = explicitMrs(links);
  // null means the plugin is disabled. A missing row in an enabled plugin is still unknown.
  if (!snapshots) return { mrs: [], threads: [], known: !explicit.size };
  const threads = new Set<string>();
  const matches = new Map<string, MR>();
  let known = ids.every(id => !!snapshots[id]);
  for (const [id, snapshot] of Object.entries(snapshots)) {
    const bound = ids.includes(id);
    const exclusive = bound && owners.get(id) === 1 && (!automatic.has(id) || !explicit.size);
    for (const mr of snapshot.links) {
      const url = mrUrl(mr);
      if (!url || (!explicit.has(url) && !exclusive)) {
        if (bound) known = false;
        continue;
      }
      threads.add(id);
      const old = matches.get(url);
      if (old && !old.stale && !mr.stale && (old.state !== mr.state || old.pipeline !== mr.pipeline)) known = false;
      if (!old || old.stale) matches.set(url, mr);
    }
  }
  return {
    mrs: [...matches.values()],
    threads: [...threads],
    known: known && [...explicit].every(url => matches.has(url)),
  };
}

const mrStates: Record<string, string> = { merged: "Merged", closed: "Closed", locked: "Locked", opened: "Open" };
const jiraColors: Record<string, string> = {
  new: "#8290A2",
  "in-flight": "#579AFF",
  indeterminate: "#579AFF",
  completed: "#45B886",
  done: "#45B886",
};

export function badges(
  key: string,
  links: string[],
  issues: Issue[],
  mrs: MR[],
  mrFirst: boolean,
  appearance?: { instance?: string; statusColors?: Record<string, string>; color?: string | null },
) {
  const jira = new Map<string, Badge>(),
    mr = new Map<string, Badge>();
  for (const url of explicitMrs(links)) {
    mr.set(url, { url, text: "!" + url.split("/").pop(), kind: "mr", hint: url });
  }
  for (const raw of links) {
    const url = canonicalUrl(raw);
    if (url?.endsWith("/browse/" + key)) jira.set(url, { url, text: key, kind: "jira", hint: url });
  }
  const suffix = "/browse/" + key;
  if (
    !jira.size &&
    jiraKey.test(key) &&
    appearance?.instance &&
    /^https:\/\/[^/@]+\//.test(appearance.instance + suffix)
  ) {
    const url = appearance.instance + suffix;
    jira.set(url, { url, text: key, kind: "jira", hint: "Открыть " + key });
  }
  for (const item of issues) {
    if (item.key !== key || !item.url.endsWith(suffix) || !/^https:\/\/[^/@]+\//.test(item.url)) continue;
    if (appearance?.instance && item.url !== appearance.instance + suffix) continue;
    if (jira.size && !jira.has(item.url)) continue;
    const status = item.workflowStatus;
    jira.set(item.url, {
      url: item.url,
      text: key,
      kind: "jira",
      status: status?.name,
      stale: item.stale,
      hint: "Jira · " + (status?.name ?? key) + (item.stale ? " (кеш, не удалось обновить)" : ""),
      done: !item.stale && ["done", "completed"].includes(status?.category ?? ""),
      color:
        (status && appearance?.statusColors?.[status.id]) ||
        jiraColors[status?.category ?? ""] ||
        appearance?.color ||
        undefined,
    });
  }
  for (const m of mrs) {
    const url = mrUrl(m);
    if (!url) continue;
    mr.set(url, {
      kind: "mr",
      url,
      text: "!" + m.iid,
      stale: m.stale,
      status: mrStates[m.state] || m.state,
      done: !m.stale && m.state === "merged",
      hint: [m.project, m.state, m.pipeline, m.stale ? "устарело" : ""].filter(Boolean).join(" · "),
      color: m.stale
        ? "var(--cb-dim)"
        : m.state === "merged"
          ? "var(--cb-purple)"
          : m.state !== "opened"
            ? "var(--cb-dim)"
            : m.pipeline === "failed"
              ? "var(--cb-red)"
              : m.pipeline === "warning"
                ? "var(--cb-amber)"
                : m.pipeline === "passed"
                  ? "var(--cb-green)"
                  : "var(--cb-dim)",
    });
  }
  // Reserve one visible link per plugin, keeping the configured Section Style order.
  const groups = mrFirst ? [mr, jira] : [jira, mr];
  const ordered = groups.map(group => [...group.values()]);
  return [...ordered.flatMap(group => group.slice(0, 1)), ...ordered.flatMap(group => group.slice(1))];
}

// Project names are non-empty. The empty key is the board's attention section.
export function taskSections<T extends { task: { project: string }; live: { reason: string } }>(
  rows: T[],
  liftAttention: boolean,
) {
  const sections = new Map<string, T[]>([["", []]]);
  for (const row of rows) {
    const key = liftAttention && row.live.reason ? "" : row.task.project;
    const group = sections.get(key);
    if (group) group.push(row);
    else sections.set(key, [row]);
  }
  if (!sections.get("")!.length) sections.delete("");
  return sections;
}

export function ownership(groups: string[][]) {
  const counts = new Map<string, number>();
  for (const ids of groups) for (const id of new Set(ids)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

// Sidebar Solo groups subthreads with their top-level thread and skips pinned trees.
export function soloRoots<T extends LiveThread & { isHidden?: boolean; isPinned?: boolean }>(
  ids: string[],
  threads: readonly T[],
) {
  const byId = new Map(threads.filter(t => !t.isArchived && !t.isHidden).map(t => [t.id, t]));
  return ids.flatMap(id => {
    let root = byId.get(id);
    if (!root || root.isPinned) return [];
    const seen = new Set<string>();
    while (root.parentThreadId && !seen.has(root.id)) {
      seen.add(root.id);
      const parent = byId.get(root.parentThreadId);
      if (!parent) break;
      root = parent;
    }
    return root.isPinned ? [] : [{ id, root }];
  });
}
