import { boardPanel } from "../shared-ui/tasks/board-tools";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as groups,
  experimental_CollapsibleStackCard as CollapsibleStackCard,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  useComposer,
  useRpc,
  experimental_useRpcQuery,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadRowMetadataDataInput,
  type ExperimentalThreadRowMetadataProps,
} from "@get-bb/plugin-sdk/app";

import { work } from "../shared-ui/tasks/contract";
import { TaskContext } from "../shared-ui/tasks/task-board";
import { Board, useBoardBadge } from "./components/board";
import { Settings } from "./components/settings";
import { TaskGroup } from "./components/task-group";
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
  if (paused) return "Пауза";
  if (kind === "review") return "Ревью";
  return /^\d/.test(step) && position ? position : names[step];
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
  app.slots.navPanel({
    ...boardPanel,
    path: boardPanel.id,
    icon: PIPELINE_ICON,
    component: Board,
    experimental_useBadge: useBoardBadge,
  });
  app.slots.experimental_threadAction({
    id: "board-pin",
    title: "На доску",
    group: groups.open,
    icon: PIPELINE_ICON,
    useData: () => {
      const rpc = useRpc<typeof rpcContract>();
      const pins = experimental_useRpcQuery({ contract: rpcContract, method: "pins", input: null });
      const tasks = experimental_useRpcQuery({ ...work, method: "tasks_get", input: null });
      const ids = new Set(pins.data?.map((pin) => pin.threadId));
      if (!tasks.error && tasks.data) {
        for (const task of tasks.data.tasks) for (const id of tasks.data.bindings[task.id] ?? []) ids.add(id);
      }
      return { rpc, ids };
    },
    item: ({ thread, data, navigate }) =>
      thread.archivedAt || thread.isHidden
        ? null
        : {
            label: data.ids.has(thread.id) ? "На доске · открыть" : "На доску",
            icon: PIPELINE_ICON,
            run: async () => {
              if (!data.ids.has(thread.id))
                await data.rpc.call("pin", { action: "pin", threadId: thread.id });
              navigate.toPluginPanel("pipeline", { subPath: "thread/" + thread.id });
            },
          },
  });
  app.slots.experimental_threadAction({
    id: "add-work",
    title: "Добавить в Companion",
    icon: PIPELINE_ICON,
    group: groups.open,
    useData: () => {
      const query = experimental_useRpcQuery({ ...work, method: "tasks_get", input: null });
      return query.error ? undefined : query.data?.project;
    },
    item: ({ data, thread, navigate }) =>
      thread.archivedAt || thread.isHidden || thread.projectId !== data
        ? null
        : {
            label: "Добавить в Companion",
            icon: PIPELINE_ICON,
            run: () => navigate.toPluginPanel("pipeline", { subPath: "add/" + thread.id }),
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
  app.slots.settingsSection({ id: "profile", title: "Профиль Companion", component: Settings });
  app.slots.experimental_threadAction({
    id: "launch",
    icon: PIPELINE_ICON,
    group: groups.open,
    title: "Запустить MR Cycle / Task Pipeline",
    item: ({ thread, navigate }) =>
      thread.archivedAt
        ? null
        : {
            label: "Запустить MR Cycle / Task Pipeline",
            icon: PIPELINE_ICON,
            run: () => navigate.toPluginPanel("pipeline", { subPath: "new/" + thread.id }),
          },
  });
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
