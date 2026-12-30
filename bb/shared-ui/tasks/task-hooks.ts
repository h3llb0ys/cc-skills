import { unite, type Feed } from "./board-feed";
import { useEffect, useRef, useState } from "react";
import {
  experimental_useRpcQuery as useQuery,
  experimental_useRpcMutation as useMutation,
  experimental_useRpcKeyedQuery as useKeys,
  experimental_useSidebarThreads as useThreads,
} from "@get-bb/plugin-sdk/app";
import { work } from "../../companion/board/contract";
import { sources } from "./task-integrations";
import { matchesJira, jiraKey } from "../../companion/board/jira";
import {
  activity,
  indexThreads,
  taskKey,
  ownership,
  badges,
  explicitMrs,
  resolveThreads,
  resolveMrs,
} from "./task-board-model";

function jiraMatch(task: { key: string; links: string[] }, instance?: string) {
  return (item: { key: string; url: string }) =>
    item.key === task.key &&
    matchesJira(task.links, task.key, item.url) &&
    (!instance || item.url === instance + "/browse/" + task.key);
}

const gitlab = { contract: sources, pluginId: "gitlab-mr" };

export function useLive(includeUnbound = false, feed?: Feed) {
  const query = useQuery({ ...work, method: "tasks_get", input: null });
  const data = query.error ? undefined : query.data;
  const sidebar = useThreads();
  const workThreads = sidebar.threads.filter(t => t.projectId === data?.project);
  const threads = feed ? sidebar.threads : workThreads;
  const known = new Set(threads.map(t => t.id));
  const relatedThreads = indexThreads([...threads, ...(data?.threads ?? []).filter(t => !known.has(t.id))]);
  const bindings = data?.bindings ?? {};
  const pipeline = useQuery({
    contract: sources,
    pluginId: "mr-cycle",
    method: "runs",
    input: null,
    enabled: !!data && !feed,
  });
  const tasks = data?.tasks ?? [];
  const counts = ownership(tasks.map(task => [taskKey(task.key)]));
  const visibleIds = workThreads.filter(t => !t.isArchived && !t.isHidden).map(t => t.id);
  const ids =
    tasks.length || includeUnbound
      ? [...new Set([...Object.values(bindings).flat(), ...visibleIds])].sort()
      : [];
  const jira = useQuery({
    ...work,
    method: "tasks_jira",
    input: { scope: data?.scope ?? "", ids },
    enabled: !!data && !!ids.length,
  });
  const style = useQuery({ ...work, method: "tasks_appearance", input: null });
  const appearance = useQuery({
    contract: sources,
    pluginId: "jira-thread-links",
    method: "sidebarAppearance",
    input: null,
  });
  // The sidebar and thread context use cached links only. Only the board watches live MR status.
  const mrEnabled = style.data?.mrEnabled !== false;
  const scan = mrEnabled && tasks.some(task => explicitMrs(task.links).size);
  const matches = useKeys({
    ...gitlab,
    method: "snapshot",
    keys: scan ? ids : [],
    enabled: scan && !!ids.length,
  });
  const instance = style.data?.instance ?? appearance.data?.instance;
  const workRows = tasks.map(task => {
    const detached = data?.detached?.[task.id] ?? [];
    const accepts = jiraMatch(task, instance);
    const links = resolveThreads(task, workThreads, {
      manual: bindings[task.id],
      detached,
      account: data?.account,
      jira: Object.entries(jira.data ?? {}).flatMap(([id, items]) => (items.some(accepts) ? [id] : [])),
      snapshots: scan ? matches.data : undefined,
      uniqueKey: counts.get(taskKey(task.key)) === 1,
    });
    return { task, ...links, detached };
  });
  const runs = feed?.runs ?? pipeline.data ?? [];
  const candidateKeys = [...new Set(runs.filter(r => r.project === data?.project).map(r => r.request.key).filter(key => key.length <= 100))].sort().slice(0, 500);
  const closed = useQuery({
    ...work,
    method: "tasks_closed",
    input: { scope: data?.scope ?? "", keys: candidateKeys },
    enabled: !!data && !!candidateKeys.length,
  });
  const closedKeys = new Set((closed.data ?? []).map(key => key.toLowerCase()));
  const inferred = unite(
    workRows,
    data,
    {
      ...(feed ?? { workOnly: true, pins: [] }),
      runs: (feed ? feed.runs : pipeline.error ? [] : (pipeline.data ?? [])).filter(
        r => r.project !== data?.project || !closedKeys.has(r.request.key.toLowerCase()),
      ),
    },
    threads,
    sidebar.projects,
  );
  const owners = ownership(inferred.map(r => r.roots));
  const keys = [...owners.keys()];
  const cycles = useKeys({
    contract: sources,
    pluginId: "mr-cycle",
    method: "cycle_get",
    keys,
    enabled: !!keys.length,
  });
  const rows = inferred.map(row => {
    const { task, roots, detached, run, temporary } = row;
    const related = relatedThreads(roots, detached);
    const live = activity(related, run);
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
    if (!run && activeCycles.length === 1) {
      progress = activeCycles[0];
      const stages = cycles.data![progress]!.stages;
      stage = stages.filter(s => ["done", "skipped"].includes(s.status)).length + "/" + stages.length;
    }
    if (row.conflict && !live.reason) {
      live.reason = row.conflict;
      live.label = "Проверить связь";
      live.signals.push(task.id);
    }
    const blocked = temporary
      ? "Закрытие доступно после регистрации в Work"
      : task.problem ||
        (data?.tasks.some(t => t.parent === task.id) ? "Сначала закрой подзадачи" : "");
    // Attention follows descendants. A launch must start from a bound, available thread.
    const launchThread =
      live.primary && roots.includes(live.primary)
        ? live.primary
        : related.find(t => roots.includes(t.id) && !t.isArchived && !t.isHidden)?.id;
    return { ...row, live, launchThread, stage, progress, ids: roots, related, blocked };
  });
  return {
    query,
    data,
    sidebar,
    threads,
    workThreads,
    rows,
    owners,
    keys,
    jira,
    pipeline,
    style,
    appearance,
    ids,
    scan,
    mrEnabled,
    instance,
  };
}

export function useAttention(feed: Feed) {
  const count = useLive(false, feed).rows.filter(row => row.live.reason).length;
  return count ? { count, tone: "warning" as const, label: "Ждут тебя" } : null;
}

export function useBoard(feed?: Feed) {
  const live = useLive(true, feed);
  const { data, threads, jira, style, appearance, ids, mrEnabled, instance, owners, keys } = live;
  const others = feed ? [...new Set(live.rows.filter(r => r.temporary).flatMap(r => r.ids))].sort() : [];
  const extra = useQuery({
    contract: sources,
    pluginId: "mr-cycle",
    method: "board_jira",
    input: { ids: others },
    enabled: !!others.length,
  });
  const issueKeys = [...new Set(data?.tasks.map(t => t.key).filter(key => jiraKey.test(key)))].sort();
  const status = useQuery({
    ...work,
    method: "tasks_status",
    input: { scope: data?.scope ?? "", keys: issueKeys },
    enabled: !!issueKeys.length,
  });
  // The SDK shares keyed snapshot reads with useLive. Include pipeline participants outside the sidebar.
  const snapshotKeys = live.scan ? [...new Set([...ids, ...keys])] : keys;
  const mr = useKeys({
    ...gitlab,
    method: "snapshot",
    keys: snapshotKeys,
    enabled: mrEnabled && !!snapshotKeys.length,
  });
  const snapshots = mrEnabled
    ? Object.fromEntries(snapshotKeys.flatMap(id => (mr.data?.[id] ? [[id, mr.data[id]] as const] : [])))
    : null;
  const resolved = live.rows.map(row => resolveMrs(row.ids, row.task.links, owners, snapshots, row.source));
  const watched = [...new Set(resolved.flatMap(r => r.threads))].sort();
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  const watch = useKeys({
    ...gitlab,
    method: "watchLinks",
    keys: visible ? watched : [],
    enabled: visible && !!watched.length,
  });
  const mrError = mrEnabled && mr.error;
  const refreshLinks = useMutation({ ...gitlab, method: "refreshLinks" });
  const ws = { contract: sources, pluginId: "workspace-labels" };
  const linked = useKeys({ ...ws, method: "linkedWorktrees", keys, enabled: !!keys.length });
  const colors = useQuery({ ...ws, method: "labelColors", input: null });
  const environments = new Map(threads.filter(t => owners.has(t.id)).map(t => [t.id, t.environment]));
  const envs = [...new Set([...environments.values()].flatMap(env => (env?.id ? [env.id] : [])))];
  const git = useKeys({
    contract: sources,
    pluginId: "bb--git",
    method: "status",
    keys: envs,
    enabled: !!envs.length,
  });
  const rows = live.rows.map((row, index) => {
    const { task, ids } = row;
    const accepts = jiraMatch(task, instance);
    const cached = row.temporary
      ? ids
          .flatMap(id => extra.data?.[id] ?? jira.data?.[id] ?? [])
          .filter(item => !task.key || !jiraKey.test(task.key) || accepts(item))
      : Object.values(jira.data ?? {})
          .flat()
          .filter(accepts);
    const workspaces = ids.flatMap(id => {
      const env = environments.get(id);
      const link = !env?.isWorktree && linked.data?.[id];
      if (link) return [{ id, path: link.path, branch: link.branch, saved: true }];
      if (!env?.path) return [];
      const workspace = env.id ? git.data?.[env.id]?.workspace : undefined;
      const checkout = workspace?.checkout;
      const branch =
        workspace?.branch.currentBranch ??
        (checkout?.kind === "detached" ? "detached " + (checkout.headSha?.slice(0, 7) ?? "HEAD") : "");
      return [{ id, path: env.path, branch, saved: false }];
    });
    const issue = !row.temporary && status.data?.[task.key];
    const current = issue && accepts(issue) ? issue : undefined;
    const issues = current
      ? [{ ...current, stale: !!status.error }]
      : cached.map(item => ({ ...item, stale: !row.temporary || !extra.data || !!extra.error }));
    const { mrs, known } = resolved[index];
    const links = badges(
      task.key || issues[0]?.key || "",
      task.links,
      issues,
      mrError || watch.error ? mrs.map(m => ({ ...m, stale: true })) : mrs,
      !!style.data?.mrFirst,
      {
        ...appearance.data,
        instance,
        statusColors: appearance.data?.instance === instance ? appearance.data?.statusColors : undefined,
      },
    );
    const merges = links.filter(b => b.kind === "mr");
    const ticket = links.find(b => b.kind === "jira");
    const ready =
      known &&
      !row.blocked &&
      !row.run &&
      !row.last?.continuable &&
      !row.live.reason &&
      !row.live.running &&
      (!ids.length || !mrError) &&
      !mrs.some(m => m.pipeline === "failed") &&
      (!jiraKey.test(task.key) || !!ticket?.done) &&
      (merges.length ? merges.every(b => b.done) : !!ticket?.done);
    const search = [
      task.id,
      task.key,
      task.title,
      task.stage,
      row.stage,
      row.run?.label,
      task.project,
      task.next,
      task.summary,
      ...links.flatMap(b => [b.text, b.status]),
      ...workspaces.flatMap(w => [w.path, w.branch]),
      ...row.related.map(t => t.displayTitle),
    ]
      .join(" ")
      .toLowerCase();
    return { ...row, links, workspaces, ready, search, ticket };
  });
  const reread = () =>
    Promise.allSettled([
      live.query.refetch(),
      feed ? feed.refresh() : live.pipeline.refetch(),
      style.refetch(),
      appearance.refetch(),
      others.length && extra.refetch(),
      ids.length && jira.refetch(),
      issueKeys.length && !status.isFetching && status.refetch(),
      mrEnabled && snapshotKeys.length && mr.refetch(),
    ]);
  const latest = useRef({ reread, status });
  latest.current = { reread, status };
  useEffect(() => {
    // Returning to BB can fire both events. Refresh the shared cache once.
    let pending: number;
    const refresh = () => {
      const shown = document.visibilityState !== "hidden";
      setVisible(shown);
      window.clearTimeout(pending);
      if (shown) pending = window.setTimeout(() => void latest.current.reread(), 50);
    };
    if (data) refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(pending);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  const minutes = style.data?.jiraMinutes ?? 60;
  useEffect(() => {
    if (!visible || !issueKeys.length) return;
    const timer = window.setInterval(() => {
      const { status } = latest.current;
      if (!status.isFetching) void status.refetch();
    }, minutes * 60000);
    return () => window.clearInterval(timer);
  }, [visible, minutes, issueKeys.length]);
  return {
    ...live,
    rows,
    canOpen: !!style.data?.canOpen,
    colors: colors.data,
    snapshots,
    refreshing: live.pipeline.isFetching || refreshLinks.isPending || status.isFetching || mr.isFetching,
    refresh: async () => {
      const read = reread();
      try {
        for (let i = 0; i < watched.length; i += 50) {
          await refreshLinks.mutate({ threadIds: watched.slice(i, i + 50) });
        }
      } catch {
        throw Error("Не удалось обновить MR. Для ручной проверки нужен GitLab MR 1.2 или новее.");
      } finally {
        await read;
        if (watched.length) await mr.refetchKeys(watched);
      }
    },
  };
}

export type BoardModel = ReturnType<typeof useBoard>;
export type Row = BoardModel["rows"][number];
export type Thread = BoardModel["threads"][number];
