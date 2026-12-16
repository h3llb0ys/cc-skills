import {
  experimental_useRpcQuery as useQuery,
  experimental_useRpcMutation as useMutation,
} from "@get-bb/plugin-sdk/app";
import { soloRoots } from "./task-board-model";
import { rowAt } from "./board-feed";
import { sources } from "./task-integrations";
import type { useLive } from "./task-hooks";

type Live = ReturnType<typeof useLive>;
type Target = Live["rows"][number];

const options = { pluginId: "sidebar-solo", contract: sources };
export function useTaskSolo({ rows, data, sidebar, threads, keys }: Live) {
  const scope = data?.scope ?? "pipeline";
  const { data: solo } = useQuery({ ...options, method: "getState", input: null });
  const focus = useMutation({ ...options, method: "setSolo" });
  const exit = useMutation({ ...options, method: "stopSolo" });
  const owner = solo?.treeOwner;
  const taskOwner = owner?.startsWith(scope + "/") ? owner : undefined;
  const focused = rowAt(rows, taskOwner?.slice(scope.length + 1));
  const available = owner !== undefined && (!solo?.active || !!taskOwner);
  const roots = new Map(available ? soloRoots(keys, threads).map(t => [t.id, t]) : []);
  const canFocus = (row: Target) => row === focused || row.ids.some(id => roots.has(id));
  const stop = () => exit.mutate({ treeOwner: taskOwner! });
  async function toggle(row: Target) {
    if (focused === row && taskOwner) return stop();
    const eligible = row.ids.flatMap(id => roots.get(id) ?? []);
    if (!eligible.length) throw Error("Нет доступных тредов для Solo. Закреплённые треды всегда видны.");
    const groups = eligible.map(({ root: thread }) => {
      if (solo?.organizationMode === "project")
        return sidebar.projects.find(p => p.id === thread.projectId)?.isPersonal
          ? "threads"
          : "project:" + thread.projectId;
      if (solo?.organizationMode === "machine") return "machine:" + (thread.host?.id || "no-machine");
      return thread.sectionId ? "section:" + thread.sectionId : "threads";
    });
    return focus.mutate({
      treeOwner: scope + "/" + row.task.id,
      ...(taskOwner ? { previousTreeOwner: taskOwner } : {}),
      threadIds: eligible.map(t => t.id),
      keepGroups: [...new Set(groups)],
    });
  }
  return { available, canFocus, taskOwner, focused, stop, toggle };
}
