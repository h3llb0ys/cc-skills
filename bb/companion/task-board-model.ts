import { hasWork } from "./task-contract";

export type LiveThread = {
  id: string;
  displayTitle: string;
  parentThreadId?: string | null;
  status: string;
  hasPendingInteraction?: boolean;
  queuedWork?: string;
  isArchived?: boolean;
};
type Progress = {
  author?: string;
  coordinator: string;
  step: string;
  issue?: { question: string };
  error?: string;
  paused?: boolean;
};

export function tree<T extends LiveThread>(roots: string[], threads: readonly T[]) {
  const ids = new Set(roots);
  const children = new Map<string, string[]>();
  const byId = new Map(threads.map(t => [t.id, t]));
  for (const t of threads) {
    if (!t.parentThreadId || t.isArchived) continue;
    const siblings = children.get(t.parentThreadId) ?? [];
    siblings.push(t.id);
    children.set(t.parentThreadId, siblings);
  }
  for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child);
  return [...ids].flatMap(id => byId.get(id) ?? []);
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
  const primary = pending[0]?.id || (decision && run?.coordinator) || failure?.id || work?.id || live[0]?.id;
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
          : primary
            ? "Тред ↗"
            : "+ Тред";
  const stage =
    run &&
    (run.paused ? "Пауза" : phases[run.step] || (Number.isFinite(+run.step) ? Math.floor(+run.step) + "/9" : ""));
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

type Issue = { url: string; key: string; workflowStatus?: { id: string; name: string; category?: string } };
type MR = { hostname: string; project: string; iid: number; state: string; pipeline: string; stale: boolean };
export type Badge = {
  kind: "jira" | "mr";
  url: string;
  text: string;
  hint: string;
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
  for (const raw of links) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    const path = url.pathname.replace(/\/$/, "");
    const link = url.origin + path;
    const match = /^\/(?:[\w.-]+\/){2,}-\/merge_requests\/(\d+)$/.exec(path);
    if (match) mr.set(link, { url: link, text: "!" + match[1], kind: "mr", hint: link });
    if (path.endsWith("/browse/" + key)) jira.set(link, { url: link, text: key, kind: "jira", hint: link });
  }
  const suffix = "/browse/" + key;
  if (
    !jira.size &&
    /^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key) &&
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
      hint: "Jira · " + (status?.name ?? key) + " (кеш)",
      done: ["done", "completed"].includes(status?.category ?? ""),
      color:
        (status && appearance?.statusColors?.[status.id]) ||
        (["done", "completed"].includes(status?.category ?? "")
          ? "var(--cb-green)"
          : appearance?.color || undefined),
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
      done: !m.stale && m.state === "merged",
      hint: [m.project, m.state, m.pipeline, m.stale ? "устарело" : ""].filter(Boolean).join(" · "),
      color:
        m.pipeline === "failed" ? "var(--cb-red)" : m.state === "merged" ? "var(--cb-purple)" : "var(--cb-green)",
    });
  }
  const groups = [[...jira.values()], [...mr.values()]];
  return (mrFirst ? groups.reverse() : groups).flat();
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
