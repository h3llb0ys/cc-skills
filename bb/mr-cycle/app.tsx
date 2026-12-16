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

import { Board } from "./components/board";
import { Settings } from "./components/settings";
import { TaskGroup } from "./components/task-group";
import { TaskCard } from "./components/task-card";
import "./app.css";
import { rpcContract } from "./contract";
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

type RowData = {
  cycles: Cycles;
  managed: Record<string, Pick<Run, "step" | "updated" | "paused" | "kind"> | null>;
};
function useRowCycles({ threads }: ExperimentalThreadRowMetadataDataInput): RowData {
  const keys = threads.map((thread) => thread.id);
  return {
    cycles: useCycles(keys),
    managed: useRpcKeyedQuery({ contract: rpcContract, method: "row_status", keys }).data ?? {},
  };
}

function badge({ paused, step, kind }: NonNullable<RowData["managed"][string]>) {
  if (paused) return "Пауза";
  if (step === "done") return "✓";
  if (kind === "review") return "Ревью";
  return /^\d/.test(step) ? Math.floor(Number(step)) + "/9" : names[step];
}

function RowBadge({ thread, data }: ExperimentalThreadRowMetadataProps<RowData>) {
  const cycle = data.cycles[thread.id];
  const run = currentRun(data.managed[thread.id], cycle);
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
    id: "pipeline",
    path: "pipeline",
    title: "Task Pipeline",
    icon: PIPELINE_ICON,
    component: Board,
  });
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
