import { useState } from "react";
import { experimental_useRpcKeyedQuery, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import type { EditorProps } from "../../shared-ui/tasks/board-tools";
import { rpcContract, workspaceRpc } from "../contract";

type Inputs = Partial<
  Record<
    | "key"
    | "scope"
    | "decisions"
    | "goal"
    | "criteria"
    | "sources"
    | "baseline"
    | "coordinator"
    | "companion",
    string
  >
>;

export function useLaunchContext(
  { row, work, threadId }: Pick<EditorProps, "row" | "work" | "threadId">,
  project: string | undefined,
  target: string,
  title: string,
  resetOverrides: () => void,
  initial?: Inputs,
) {
  const [draft, setDraft] = useState<Inputs>(initial ?? {});
  const [reuse, setReuse] = useState<string | false>();
  const id = threadId ?? "";
  const authorId = target === "new" ? "" : target;
  const ids = [...new Set([id, authorId].filter(Boolean))];
  const jira = experimental_useRpcQuery({
    contract: rpcContract,
    method: "board_jira",
    input: { ids, cached: true },
    enabled: !!ids.length,
  });
  const trees = experimental_useRpcKeyedQuery({
    pluginId: "workspace-labels",
    contract: workspaceRpc,
    method: "worktreeContexts",
    keys: authorId ? [authorId] : [],
    enabled: !!authorId,
  });
  const tree = authorId && !trees.error ? trees.data?.[authorId] : undefined;
  const issues = (authorId && jira.data?.[authorId]?.length ? jira.data[authorId] : jira.data?.[id]) ?? [];
  const boardTask = row && !row.temporary && row.ids.includes(id) ? row.task : undefined;
  const tasks = work && work.project === project ? work.tasks : [];
  const bound = tasks.filter((t) => ids.some((x) => work?.bindings[t.id]?.includes(x)));
  const keys = [
    ...new Set(
      [...issues.map((i) => i.key), ...bound.map((t) => t.key), boardTask?.key].filter(
        (k): k is string => !!k,
      ),
    ),
  ];
  const autoKey =
    keys.length === 1 ? keys[0] : keys.length ? "" : row?.task.key || row?.ticket?.text || tree?.branch || "";
  const key = draft.key ?? autoKey;
  const issue = issues.find((i) => i.key === key);
  const matches = tasks.filter((t) => t.key === key && !work?.detached?.[t.id]?.includes(id));
  const task = boardTask?.key === key ? boardTask : matches.length === 1 ? matches[0] : undefined;
  const input = {
    scope: work?.scope ?? "",
    id: task?.id ?? "",
    file: task?.file ?? "",
    hash: task?.documentHash ?? "",
  };
  const criteria = experimental_useRpcQuery({
    contract: rpcContract,
    method: "work_criteria",
    input,
    enabled: !!(input.scope && input.id && input.file && input.hash),
  });
  const items = criteria.data;
  const branchKey = tree?.branch?.match(/\b[A-Z][A-Z0-9_]*-\d+\b/i)?.[0];
  const mismatch =
    !!branchKey && branchKey.toUpperCase() !== key.trim().toUpperCase() && key !== tree?.branch;
  const selection = JSON.stringify([authorId, key, tree?.hostId, tree?.path, tree?.branch]);
  const checked = !!tree?.branch && (reuse === undefined ? !mismatch : reuse === selection);
  const sources = task && work ? task.docs.map((doc) => work.root + "/Work/" + task.id + "/" + doc) : [];
  if (issue?.url) sources.push(issue.url);
  function field(name: Exclude<keyof Inputs, "key">, fallback = "") {
    return {
      name,
      value: draft[name] ?? fallback,
      onChange: (e: { target: { value: string } }) =>
        setDraft({ ...draft, key: key || draft.key, [name]: e.target.value }),
    };
  }
  return {
    field,
    keys,
    key,
    task,
    tree,
    checked,
    mismatch,
    selectKey(value: string) {
      if (reuse) setReuse(undefined);
      if (!key || key === value) return setDraft({ ...draft, key: value });
      resetOverrides();
      // Keep the thread configuration, including an explicit opt-out of Companion.
      setDraft({ key: value, coordinator: draft.coordinator, companion: draft.companion });
    },
    setReuse: (on: boolean) => setReuse(on ? selection : false),
    reset() {
      resetOverrides();
      setDraft({});
      setReuse(undefined);
    },
    changeAuthor() {
      setDraft({ ...draft, baseline: undefined });
      setReuse(undefined);
    },
    goal: task?.title || issue?.summary || (row?.temporary ? row.task.title : "") || title,
    criteria: items && items.hash === input.hash && items.id === input.id ? items.criteria : "",
    sources: sources.join("\n"),
    baseline: checked ? (tree?.baseBranch ?? "") : "",
    unavailable: !!authorId && !!trees.error,
    loading: !!authorId && !trees.error && !Object.hasOwn(trees.data ?? {}, authorId) && trees.isLoading,
  };
}
