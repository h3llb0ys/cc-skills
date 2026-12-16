import type { PluginCliResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { COMMANDS, runCli } from "./cli";
import {
  commandSchema,
  launchSchema,
  catalog,
  listModes,
  stageProgress,
  reportSchema,
  isActive,
  type Run,
} from "./pipeline";
import { builtIn, stepLabel } from "./routes";
import type { Runner } from "./runner";
import type { CycleStore } from "./store";

const extra = [
  ["run", "<JSON>", "Запустить отдельные ходы MR Cycle или Task Pipeline"],
  ["status", "[id]", "Состояние управляемого запуска"],
  ["report", "<JSON>", "Отчёт текущего исполнителя"],
  ["control", "<JSON>", "Управление запуском"],
  ["modes", "[id]", "Список режимов Task Pipeline"],
  ["profile", "", "Посмотреть настройки"],
].map(([name, args, summary]) => ({ name, usage: `bb mr-cycle ${name} ${args}`.trim(), summary }));
export const commands = [...COMMANDS, ...extra];

function summary({ request, profile, answers, plan, history, pending, ...state }: Run, detail = false) {
  const registration = detail && [...history].reverse().find((h) => h.step === "setup")?.report;
  return {
    ...state,
    key: request.key,
    stop: profile.stop,
    label: stepLabel(state, state.step),
    recipe: detail ? (state.recipe ?? builtIn(profile.mode, profile.refresh)) : undefined,
    modeId: state.recipe?.id ?? profile.mode,
    position: stageProgress({ ...state, profile })?.position,
    awaiting: pending?.actor,
    submitted: !!pending?.report,
    ...(registration && { workCommit: registration.workCommit, workSkip: registration.workSkip }),
    ...(detail ? { request, profile, answers, plan, last: history.slice(-3) } : {}),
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
      const cfg = await engine.profile();
      if (value) {
        const entry = catalog(cfg).find((m) => m.id === value || m.name === value);
        if (!entry) throw Error("Режим не найден.");
        return json(entry);
      }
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
    if (["run", "control", "report"].includes(cmd)) {
      if (!actor || argv.length !== 2) throw Error("Нужны тред BB и один аргумент JSON.");
      const input = JSON.parse(value);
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
