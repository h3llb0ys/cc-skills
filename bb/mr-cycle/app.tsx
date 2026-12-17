import { op } from "./routes";
import { boardPanel } from "../shared-ui/tasks/board-tools";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as groups,
  experimental_CollapsibleStackCard as CollapsibleStackCard,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  useComposer,
  useRpc,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
} from "@get-bb/plugin-sdk/app";

import { useLive } from "../shared-ui/tasks/task-hooks";
import { useTaskSolo } from "../shared-ui/tasks/use-solo";
import { TaskContext } from "../shared-ui/tasks/task-board";
import { Board, useBoardBadge, useFeed } from "./components/board";
import { Settings } from "./components/settings";
import { TaskGroup } from "./components/task-group";
import { planOpener, PlanPreview } from "./components/documents";
import { TaskCard } from "./components/task-card";
import "./app.css";
import { rpcContract, type RowStatus } from "./contract";
import { caption, CycleView, heading, ProgressRing } from "./components/cycle-view";
import { names, type Run } from "./pipeline";
import { ChecklistIcon, CYCLE_ICON, PIPELINE_ICON } from "./components/icons";
import { progress, type Cycle } from "./model";

type Cycles = Record<string, Cycle | null>;

function useCycles(keys: readonly string[]): Cycles {
  return useRpcKeyedQuery({ contract: rpcContract, method: "cycle_get", keys }).data ?? {};
}

function currentRun<T extends Pick<Run, "step" | "updated">>(run: T | null | undefined, cycle: Cycle | null) {
  return run?.step === "done" && cycle && Date.parse(cycle.updatedAt) > run.updated ? null : run;
}

function useProgress(threadId: string) {
  const keys = [threadId];
  const cycle = useCycles(keys)[threadId] ?? null;
  const run = useRpcKeyedQuery({ contract: rpcContract, method: "by_author", keys }).data?.[threadId];
  return { cycle, run: currentRun(run, cycle) };
}

function CardSection({ threadId }: ExperimentalThreadContextCardProps) {
  const { cycle, run } = useProgress(threadId);
  return cycle === null || run ? null : <CycleView cycle={cycle} />;
}

function StackCard({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const { cycle, run } = useProgress(threadId);
  if (run) return <TaskCard key={run.id} run={run} />;
  if (cycle === null || cycle.dismissed) return null;
  const { complete } = progress(cycle);

  return (
    <CollapsibleStackCard
      label="MR cycle"
      title={`${heading(cycle)} · ${caption(cycle)}`}
      icon={CYCLE_ICON}
      isActive={!complete}
      dismiss={{
        label: "Скрыть MR cycle",
        failureMessage: "Не удалось скрыть MR cycle.",
        onDismiss: async () => {
          await rpc.call("cycle_dismiss", { threadId });
        },
      }}
    >
      <div className="px-1 pb-1">
        <CycleView cycle={cycle} />
      </div>
    </CollapsibleStackCard>
  );
}

function ThreadBanner({ threadId }: { threadId: string }) {
  const { data } = useRpcKeyedQuery({ contract: rpcContract, method: "by_coordinator", keys: [threadId] });
  return (
    <>
      <TaskGroup runs={data?.[threadId] ?? []} />
      <StackCard threadId={threadId} />
    </>
  );
}

function ComposerBanner() {
  const { scope } = useComposer();

  return scope.kind === "thread" ? <ThreadBanner key={scope.threadId} threadId={scope.threadId} /> : null;
}

type RowData = ReturnType<typeof useRowCycles>;
function useRowCycles({ threads }: ExperimentalThreadRowMetadataDataInput) {
  const keys = threads.map((thread) => thread.id);
  return {
    cycles: useCycles(keys),
    managed: useRpcKeyedQuery({ contract: rpcContract, method: "row_status", keys }).data,
  };
}

function badge({ paused, step, kind, position }: RowStatus) {
  if (step === "done") return "✓";
  step = op(step);
  if (paused) return "Пауза";
  if (kind === "review") return "Ревью";
  return /^(?:\d|x-)/.test(step) && position ? position : names[step];
}

function RowBadge({ thread, data }: ExperimentalThreadRowMetadataProps<RowData>) {
  const cycle = data.cycles[thread.id];
  const run = currentRun(data.managed?.[thread.id], cycle);
  if (run) return <span className="text-[11px] text-muted-foreground">{badge(run)}</span>;
  if (cycle == null || cycle.dismissed) return null;
  const { done, total, complete } = progress(cycle);

  return (
    <span
      className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground"
      title={`${heading(cycle)} · ${caption(cycle)}`}
    >
      <ProgressRing cycle={cycle} />
      {complete ? "✓" : `${done}/${total}`}
    </span>
  );
}

export default definePluginApp((app) => {
  app.slots.fileOpener({ id: planOpener, title: "План задачи", extensions: [], component: PlanPreview });
  app.slots.navPanel({
    ...boardPanel,
    path: boardPanel.id,
    icon: PIPELINE_ICON,
    component: Board,
    experimental_useBadge: useBoardBadge,
  });
  app.slots.experimental_threadAction({
    id: "board-pin",
    title: boardPanel.title,
    group: groups.open,
    icon: PIPELINE_ICON,
    useData: () => {
      const rpc = useRpc<typeof rpcContract>();
      const live = useLive(false, useFeed());
      const solo = useTaskSolo(live);
      return { rpc, rows: live.rows, project: live.data?.project, solo };
    },
    item: ({ thread, data, navigate }) => {
      if (thread.archivedAt || thread.isHidden) return null;
      const matches = data.rows.filter((row) => row.ids.includes(thread.id));
      const row = matches.length === 1 ? matches[0] : undefined;
      const runs = matches.flatMap((row) => (row.run ? [row.run] : []));
      const items = [{ id: "board", label: matches.length ? "Открыть на доске" : "Добавить на доску" }];
      if (thread.projectId === data.project && matches.every((r) => r.temporary))
        items.push({ id: "add", label: "Вести в Companion…" });
      if (runs.length)
        for (const run of runs)
          items.push({
            id: "run/" + run.id,
            label: runs.length === 1 ? "К запуску" : "К запуску · " + run.request.key,
          });
      else items.push({ id: "task", label: "Task Pipeline…" }, { id: "cycle", label: "MR Cycle…" });
      if (row && data.solo.canFocus(row))
        items.push({ id: "solo", label: data.solo.focused === row ? "Выйти из Solo" : "Solo с сабтредами" });
      return {
        label: boardPanel.title,
        icon: PIPELINE_ICON,
        choices: { items },
        run: async ({ value }) => {
          if (!value) return;
          if (value === "solo" && row) {
            await data.solo.toggle(row);
            return;
          }
          if (value === "board" && !matches.length)
            await data.rpc.call("pin", { action: "pin", threadId: thread.id });
          const subPath = value.startsWith("run/")
            ? value
            : (value === "board" ? "thread" : value) + "/" + thread.id;
          navigate.toPluginPanel(boardPanel.id, { subPath });
        },
      };
    },
  });
  const tasks = {
    id: "work",
    title: "Companion",
    group: "1_companion",
    component: ({ threadId }: ExperimentalThreadContextCardProps) => (
      <TaskContext threadId={threadId} panel="pipeline" />
    ),
  };
  app.slots.experimental_threadContextCardSection(tasks);
  app.slots.settingsSection({ id: "profile", title: "Параметры новых запусков", component: Settings });
  app.experimental_icons.register({ name: CYCLE_ICON, component: ChecklistIcon });
  // SDK 0.6.132 requires a title. Newer hosts retain it as legacyTitle.
  const section = {
    id: "mr-cycle",
    title: "MR cycle",
    group: "0_mr-cycle",
    component: CardSection,
  };
  app.slots.experimental_threadContextCardSection(section);
  app.composer.customize({
    id: "mr-cycle",
    scopes: ["thread"],
    banners: [{ id: "mr-cycle", chrome: "bare", component: ComposerBanner }],
  });
  app.slots.experimental_threadRowMetadata<RowData>({
    id: "mr-cycle",
    useData: useRowCycles,
    component: RowBadge,
  });
});
