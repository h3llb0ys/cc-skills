import {
  experimental_useRpcQuery as useQuery,
  experimental_useRpcKeyedQuery as useKeys,
  experimental_useSidebarThreads as useThreads,
} from "@get-bb/plugin-sdk/app";
import { contract } from "./contract";
import { sources } from "./task-integrations";
import { activity, tree, ownership, badges, mrUrl, type LiveThread } from "./task-board-model";

export function useTasks() {
  return useQuery({ contract, method: "tasks_get", input: null });
}

export function useLive() {
  const query = useTasks();
  const data = query.error ? undefined : query.data;
  const sidebar = useThreads();
  const threads = sidebar.threads.filter(t => t.projectId === data?.project);
  const known = new Set(threads.map(t => t.id));
  const all: LiveThread[] = [...threads, ...(data?.threads ?? []).filter(t => !known.has(t.id))];
  const bindings = data?.bindings ?? {};
  const linked = Object.values(bindings).flat();
  const keys = [...new Set(linked)];
  const opts = { contract: sources, pluginId: "mr-cycle", keys, enabled: !!keys.length };
  const authors = useKeys({ ...opts, method: "by_author" });
  const coordinators = useKeys({ ...opts, method: "by_coordinator" });
  const cycles = useKeys({ ...opts, method: "cycle_get" });
  const owners = ownership(Object.values(bindings));
  const rows = (data?.tasks ?? []).map(task => {
    const roots = bindings[task.id] ?? [];
    const runs = roots.flatMap(id =>
      [authors.data?.[id], ...(coordinators.data?.[id] ?? [])].filter(
        r =>
          r &&
          !r.stopped &&
          r.step !== "done" &&
          r.project === data?.project &&
          (r.author === id || r.coordinator === id) &&
          (r.request.key ? r.request.key === task.key : owners.get(id) === 1),
      ),
    );
    const run = runs.length && runs.every(r => r?.id === runs[0]?.id) ? runs[0] : null;
    const ids = [...new Set([...roots, ...(run ? [run.coordinator, ...(run.author ? [run.author] : [])] : [])])];
    const related = tree(ids, all);
    const live = activity(related, run ?? undefined);
    let stage = live.stage || task.stage;
    let progress = run?.author || run?.coordinator;
    const activeCycles = roots.filter(id => {
      const cycle = cycles.data?.[id];
      return (
        owners.get(id) === 1 &&
        cycle &&
        !cycle.dismissed &&
        cycle.stages.some(s => !["done", "skipped"].includes(s.status))
      );
    });
    if (!runs.length && activeCycles.length === 1) {
      progress = activeCycles[0];
      const stages = cycles.data![progress]!.stages;
      stage = stages.filter(s => ["done", "skipped"].includes(s.status)).length + "/" + stages.length;
    }
    const blocked = task.problem || (data?.tasks.some(t => t.parent === task.id) ? "Сначала закрой подзадачи" : "");
    return { task, live, stage, progress, roots, ids, related, blocked };
  });
  return { query, data, sidebar, threads, rows };
}

export function useAttention() {
  const count = useLive().rows.filter(row => row.live.reason).length;
  return count ? { count, tone: "warning" as const, label: "Ждут тебя" } : null;
}

export function useBoard() {
  const live = useLive();
  const { data, threads } = live;
  const owners = ownership(live.rows.map(row => row.ids));
  const keys = [...owners.keys()];
  const ids = [...new Set([...keys, ...threads.filter(t => !t.isArchived && !t.isHidden).map(t => t.id)])].sort();
  const jira = useQuery({
    contract,
    method: "tasks_jira",
    input: { scope: data?.scope ?? "", ids },
    enabled: !!data && !!ids.length,
  });
  const style = useQuery({ contract, method: "tasks_appearance", input: null });
  const appearance = useQuery({
    contract: sources,
    pluginId: "jira-thread-links",
    method: "sidebarAppearance",
    input: null,
  });
  const mr = useKeys({
    contract: sources,
    pluginId: "gitlab-mr",
    method: "snapshot",
    keys,
    enabled: !!keys.length,
  });
  const ws = { contract: sources, pluginId: "workspace-labels" };
  const linked = useKeys({ ...ws, method: "linkedWorktrees", keys, enabled: !!keys.length });
  const colors = useQuery({ ...ws, method: "labelColors", input: null });
  const envs = [
    ...new Set(threads.flatMap(t => (owners.has(t.id) && t.environment?.id ? [t.environment.id] : []))),
  ];
  const git = useKeys({
    contract: sources,
    pluginId: "bb--git",
    method: "status",
    keys: envs,
    enabled: !!envs.length,
  });
  const rows = live.rows.map(row => {
    const { task, ids } = row;
    const workspaces = ids.flatMap(id => {
      const env = threads.find(t => t.id === id)?.environment;
      const link = !env?.isWorktree && linked.data?.[id];
      if (link) return [{ id, path: link.path, branch: link.branch, saved: true }];
      const workspace = env?.id ? git.data?.[env.id]?.workspace : undefined;
      const checkout = workspace?.checkout;
      return env?.path
        ? [
            {
              id,
              path: env.path,
              branch:
                workspace?.branch.currentBranch ??
                (checkout?.kind === "detached" ? "detached " + (checkout.headSha?.slice(0, 7) ?? "HEAD") : ""),
              saved: false,
            },
          ]
        : [];
    });
    const suggestions = new Set(task.suggestions);
    const instance = style.data?.instance ?? appearance.data?.instance;
    const issues = Object.entries(jira.data ?? {}).flatMap(([id, items]) =>
      items.filter(item => {
        if (item.key !== task.key || !item.url.endsWith("/browse/" + task.key)) return false;
        if (instance && item.url !== instance + "/browse/" + task.key) return false;
        if (task.links.some(url => url.endsWith("/browse/" + task.key) && url !== item.url)) return false;
        suggestions.add(id);
        return true;
      }),
    );
    const mrs = ids.flatMap(id =>
      (mr.data?.[id]?.links ?? []).filter(m => owners.get(id) === 1 || task.links.includes(mrUrl(m))),
    );
    const links = badges(task.key, task.links, issues, mrs, !!style.data?.mrFirst, {
      ...appearance.data,
      instance,
    });
    const merges = links.filter(b => b.kind === "mr");
    const knownLinks = ids.every(id => mr.data?.[id]?.links.every(m => mrUrl(m) && mrs.includes(m)));
    const jiraDone = links.some(b => b.kind === "jira" && b.done);
    const jiraOpen = issues.some(
      i => i.workflowStatus?.category && !["done", "completed"].includes(i.workflowStatus.category),
    );
    const ready =
      knownLinks &&
      !row.blocked &&
      !row.live.reason &&
      !row.live.running &&
      (!ids.length || (!mr.error && !jira.error && !!jira.data)) &&
      !mrs.some(m => m.pipeline === "failed") &&
      (merges.length ? merges.every(b => b.done) && !jiraOpen : !jira.error && jiraDone);
    const search = [
      task.id,
      task.title,
      task.stage,
      task.next,
      task.summary,
      ...links.map(b => b.text),
      ...workspaces.flatMap(w => [w.path, w.branch]),
      ...row.related.map(t => t.displayTitle),
    ]
      .join(" ")
      .toLowerCase();
    return { ...row, suggestions, links, workspaces, ready, search };
  });
  return {
    ...live,
    rows,
    canOpen: !!style.data?.canOpen,
    colors: colors.data,
    snapshots: mr.data,
    refresh: () => {
      void live.query.refetch();
      void style.refetch();
      if (ids.length) void jira.refetch();
    },
  };
}
