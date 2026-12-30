import type { BoardData, Task } from "../../companion/board/task-contract";
import type { PipelineRun } from "./task-integrations";
import { taskKey, pipelineId, type LiveThread } from "./task-board-model";

export type Pin = { project: string; threadId: string; title: string };
export type Feed = { runs: PipelineRun[]; pins: Pin[]; refresh(): Promise<unknown> };
type Binding = { task: Task; roots: string[]; source: Map<string, string>; detached: string[] };
export type Entry = Binding & {
  projectId: string;
  temporary: boolean;
  pin?: Pin;
  run?: PipelineRun;
  last?: PipelineRun;
  conflict?: string;
};

// A pin or a run can become part of a registered task while the board is open.
export function rowKeys(row: Entry) {
  return [
    row.task.id,
    row.run && pipelineId(row.run),
    row.last && pipelineId(row.last),
    row.pin && "thread:" + row.pin.threadId,
  ];
}

export function rowAt<T extends Entry>(rows: T[], id?: string) {
  if (id) return rows.find(row => rowKeys(row).includes(id));
}

// Only links recorded before this pass count as evidence. A coordinator can run unrelated tasks.
function match(rows: Entry[], scope: string | undefined, run: PipelineRun, participants: string[]) {
  const origin = run.boardOrigin;
  const eligible = rows.filter(r => !participants.some(id => r.detached.includes(id)));
  if (origin && "scope" in origin)
    return origin.scope === scope ? eligible.find(r => r.task.id === origin.taskId) : undefined;
  const bound = eligible.filter(r => participants.some(id => r.roots.includes(id)));
  if (origin && run.author === origin.threadId && !bound.some(r => r.roots.includes(origin.threadId))) return;
  if (bound.length === 1) return bound[0];
  if (!origin && rows.length === 1 && run.profile.mode === "task" && run.step !== "done" && !run.stopped)
    return eligible[0];
}

export function unite(
  work: Binding[],
  data: Pick<BoardData, "scope" | "project"> | undefined,
  feed: Pick<Feed, "pins" | "runs"> & { workOnly?: boolean },
  threads: readonly (LiveThread & { projectId: string })[] = [],
  projects: readonly { id: string; name: string }[] = [],
): Entry[] {
  const registered: Entry[] = data
    ? work.map(row => ({ ...row, projectId: data.project, temporary: false }))
    : [];
  const result = registered.slice();
  const names = new Map(projects.map(p => [p.id, p.name]));
  const byId = new Map(threads.map(t => [t.id, t]));
  function temporary(id: string, projectId: string, key: string, summary: string, roots: string[]): Entry {
    const task = {
      id,
      project: feed.workOnly ? "Task Pipeline" : names.get(projectId) || projectId,
      key,
      summary,
      title: summary.trim().split("\n", 1)[0] || key,
      next: "",
      parent: "",
      updated: "",
      stage: "",
      problem: "",
      file: "",
      version: "",
      documentHash: "",
      docs: [],
      links: [],
      suggestions: [],
    };
    const row = { task, projectId, temporary: true, roots, source: new Map<string, string>(), detached: [] };
    result.push(row);
    return row;
  }

  const pins = new Map<string, Entry>();
  for (const pin of feed.pins) {
    const { threadId, project } = pin;
    const t = byId.get(threadId);
    if (t && (t.projectId !== project || t.isHidden)) continue;
    const matches = registered.filter(r => r.projectId === project && r.roots.includes(threadId));
    const row =
      matches.length === 1
        ? matches[0]
        : temporary("thread:" + threadId, project, "", pin.title || t?.displayTitle || threadId, [threadId]);
    row.pin = pin;
    if (row.temporary)
      row.task.next = !t ? "Тред недоступен" : t.isArchived ? "Тред в архиве" : "Просто тред";
    if (matches.length > 1) row.conflict = "Тред связан с несколькими задачами. Уточни привязку.";
    pins.set(threadId, row);
  }

  // Runs are newest first. An old milestone must not reopen an already completed task.
  const seen = new Set<string>();
  for (const run of feed.runs) {
    const { project, boardOrigin: origin } = run;
    const active = run.step !== "done" && !run.stopped;
    if (feed.workOnly && (project !== data?.project || !active)) continue;
    const key = taskKey(run.request.key);
    const identity = JSON.stringify([project, key]);
    if (seen.has(identity) && (!active || feed.workOnly)) continue;
    seen.add(identity);
    const participants = [...new Set(run.author ? [run.author, run.coordinator] : [run.coordinator])];
    const sameKey = project === data?.project ? registered.filter(r => taskKey(r.task.key) === key) : [];
    const pinId = origin && "scope" in origin ? "" : (origin?.threadId ?? run.author ?? "");
    const pinned = pins.get(pinId);
    const pin = pinned?.temporary && pinned.projectId === project ? pinned : undefined;
    let row = match(sameKey, data?.scope, run, participants);
    if (pin && (origin || !sameKey.length)) {
      if (row && !pin.run && !pin.last && !pin.conflict) {
        row.pin = pin.pin;
        result.splice(result.indexOf(pin), 1);
        pins.set(pinId, row);
      } else if (!row) row = pin;
    }
    if (!active) {
      if (row) row.last ??= run;
      else if (run.continuable && !origin)
        temporary(pipelineId(run), project, key, run.request.goal, participants).last = run;
      continue;
    }
    if (!row || row.run) {
      if (feed.workOnly && (sameKey.length || run.profile.mode !== "task")) continue;
      row = temporary(pipelineId(run), project, key, run.request.goal, participants);
      if (sameKey.length) row.conflict = "Запуск не привязан однозначно. Проверь тред и задачу в Work.";
    }
    row.run = run;
    if (row.temporary) {
      row.task.key = key;
      row.task.next = row.pin ? run.request.goal : run.label || "В работе";
    }
  }
  for (const row of result) {
    const run = row.run ?? (row.last?.continuable ? row.last : undefined);
    if (!run) continue;
    row.source = new Map(row.source);
    row.roots = [...row.roots];
    for (const id of [run.author, run.coordinator])
      if (id && !row.roots.includes(id)) {
        row.roots.push(id);
        row.source.set(id, id === run.author ? "Автор" : "Координатор");
      }
  }
  return result;
}
