import type { PluginCliResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { COMMANDS, runCli } from "./cli";
import {
  commandSchema,
  launchSchema,
  configuredMode,
  listModes,
  stageProgress,
  runRecipe,
  reportSchema,
  isActive,
  type Run,
} from "./pipeline";
import { op, stepLabel } from "./routes";
import type { Runner } from "./runner";
import type { CycleStore } from "./store";

const extra = [
  ["run", "<JSON>", "Запустить отдельные ходы MR Cycle или Task Pipeline"],
  ["status", "[id]", "Состояние управляемого запуска"],
  ["report", "<JSON>", "Отчёт текущего исполнителя"],
  ["control", "<JSON>", "Управление запуском"],
  ["modes", "[--source] [id]", "Режимы Task Pipeline и исходные шаблоны"],
  ["mode", "<JSON>", "Изменить режимы или отменить правку"],
  ["profile", "", "Посмотреть настройки"],
].map(([name, args, summary]) => ({ name, usage: `bb mr-cycle ${name} ${args}`.trim(), summary }));
export const commands = [...COMMANDS, ...extra];

function summary(
  { request, profile, answers, plan, plans, history, pending, ...state }: Run,
  detail = false,
) {
  const registration = detail && [...history].reverse().find((h) => op(h.step) === "setup")?.report;
  return {
    ...state,
    key: request.key,
    stop: profile.stop,
    endAt: request.endAt,
    label: stepLabel(state, state.step),
    recipe: detail ? runRecipe({ recipe: state.recipe, direct: state.direct, profile }) : undefined,
    modeId: state.recipe?.id ?? profile.mode,
    position: stageProgress({ ...state, profile, request })?.position,
    startedStepAt: pending?.startedAt,
    elapsedMs:
      state.startedAt === undefined
        ? undefined
        : Math.max(0, (state.finishedAt ?? Date.now()) - state.startedAt),
    awaiting: pending?.actor,
    submitted: !!pending?.report,
    ...(registration && { workCommit: registration.workCommit, workSkip: registration.workSkip }),
    ...(detail
      ? {
          request,
          profile,
          answers,
          plan,
          last: history.slice(-3),
          timings: history
            .filter((h) => h.durationMs !== undefined)
            .map(({ step, kind, round, durationMs }) => ({ step, kind, round, durationMs })),
        }
      : {}),
  };
}
const json = (data: unknown) => ({ exitCode: 0, stdout: JSON.stringify(data) });

export async function execute(
  engine: Runner,
  store: CycleStore,
  argv: readonly string[],
  actor?: string,
  project?: string,
): Promise<PluginCliResult> {
  const [cmd, value] = argv;
  try {
    if (cmd === "modes") {
      if (value === "--source") return json(await engine.sources(argv[2]));
      const cfg = await engine.profile();
      if (value) return json(configuredMode(cfg, value));
      return json(listModes(cfg));
    }
    if (cmd === "profile") return json(await engine.profile());
    if (cmd === "status") {
      return await engine.read((rows) => {
        const runs = project ? rows.filter((r) => r.project === project) : rows;
        if (value) {
          const r = runs.find((x) => x.id === value);
          if (!r) throw Error("Нет такого запуска.");
          return json(summary(r, true));
        }
        return json(runs.slice(0, 40).map((r) => summary(r)));
      });
    }
    if (["run", "control", "report", "mode"].includes(cmd)) {
      if (!actor || argv.length !== 2) throw Error("Нужны тред BB и один аргумент JSON.");
      const input = JSON.parse(value);
      if (cmd === "mode") return json(await engine.mode(input));
      if (cmd === "report")
        return { exitCode: 0, stdout: await engine.report(actor, reportSchema.parse(input)) };
      const r =
        cmd === "run"
          ? await engine.launch(launchSchema.parse(input), actor)
          : await engine.command(commandSchema.parse(input), actor);
      return json(summary(r));
    }
    const legacy = await runCli(
      store,
      argv,
      actor,
      () => new Date().toISOString(),
      (threadId) => engine.read((rows) => rows.some((r) => r.author === threadId && isActive(r))),
    );
    if ((!cmd || cmd === "help") && legacy.stdout)
      legacy.stdout += "\n" + extra.map((c) => c.usage + " — " + c.summary).join("\n");
    return legacy;
  } catch (error) {
    return {
      exitCode: 1,
      stderr: (error instanceof z.ZodError ? z.prettifyError(error) : String(error)).slice(0, 1200),
    };
  }
}
