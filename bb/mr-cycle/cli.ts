import type { PluginCliResult } from "@get-bb/plugin-sdk";

import {
  CHECK_NAME,
  CHECKS_MAX,
  NOTE_MAX,
  STAGES,
  TITLE_MAX,
  SUBSTEPS,
  checkStatusSchema,
  newCycle,
  progress,
  setCheck,
  setStage,
  setSubstep,
  stageStatusSchema,
  type Cycle,
} from "./model";
import type { CycleStore } from "./store";

type OptionName = "thread" | "note" | "title" | "json";

interface CommandSpec {
  name: string;
  summary: string;
  usage: string;
  description?: string;
  arity: number;
  options: readonly OptionName[];
}

const COMMAND_SPECS: readonly CommandSpec[] = [
  {
    name: "start",
    summary: "Begin an MR cycle, replacing the thread's previous one",
    usage: "bb mr-cycle start [--title <branch>]",
    description: "new MR cycle; the same title counts as the next iteration",
    arity: 0,
    options: ["title", "json", "thread"],
  },
  {
    name: "stage",
    summary: "Set a stage's status",
    usage: "bb mr-cycle stage <0-9> <running|done|skipped> [--note <text>]",
    arity: 2,
    options: ["note", "json", "thread"],
  },
  {
    name: "sub",
    summary: "Mark a stage substep",
    usage: "bb mr-cycle sub <stage> <key> <done|pending>",
    description: "stage 7 keys: bottom, top, mutation",
    arity: 3,
    options: ["json", "thread"],
  },
  {
    name: "check",
    summary: "Record a check result",
    usage: "bb mr-cycle check <name> <ok|fail>",
    description: "e.g. build, vet, lint, unit, integration",
    arity: 2,
    options: ["json", "thread"],
  },
  {
    name: "show",
    summary: "Print the thread's MR cycle",
    usage: "bb mr-cycle show [--json]",
    arity: 0,
    options: ["json", "thread"],
  },
  {
    name: "clear",
    summary: "Remove the thread's MR cycle",
    usage: "bb mr-cycle clear",
    description: "remove the cycle from the thread",
    arity: 0,
    options: ["thread"],
  },
];

const COMMAND_BY_NAME = new Map(COMMAND_SPECS.map((spec) => [spec.name, spec]));

export const USAGE = [
  "Usage (inside a bb thread, or with --thread <id>):",
  ...COMMAND_SPECS.map((spec) =>
    spec.description === undefined ? `  ${spec.usage}` : `  ${spec.usage.padEnd(57)} ${spec.description}`,
  ),
].join("\n");

export const COMMANDS = COMMAND_SPECS.map(({ name, summary: textSummary, usage }) => ({
  name,
  summary: textSummary,
  usage,
}));

interface Parsed {
  positional: string[];
  json: boolean;
  thread?: string;
  note?: string;
  title?: string;
  usedOptions: OptionName[];
}

class UsageError extends Error {}

const STATUS_MARK = { pending: " ", running: ">", done: "x", skipped: "-" } as const;
const VALUE_OPTIONS: Record<string, "thread" | "note" | "title"> = {
  "--thread": "thread",
  "--note": "note",
  "--title": "title",
};
const OPTION_FLAG: Record<OptionName, string> = {
  thread: "--thread",
  note: "--note",
  title: "--title",
  json: "--json",
};

function parseArgs(argv: readonly string[]): Parsed {
  const parsed: Parsed = { positional: [], json: false, usedOptions: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      parsed.json = true;
      parsed.usedOptions.push("json");
      continue;
    }
    if (Object.hasOwn(VALUE_OPTIONS, arg)) {
      const option = VALUE_OPTIONS[arg];
      const value = argv[++i];
      if (value === undefined || value.startsWith("-")) throw new UsageError(`${arg} needs a value`);
      parsed[option] = value;
      parsed.usedOptions.push(option);
      continue;
    }
    if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    parsed.positional.push(arg);
  }

  return parsed;
}

function stageIndex(raw: string | undefined): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new UsageError(`stage must be 0–${STAGES.length - 1}, got ${raw === "" ? "empty" : raw ?? "nothing"}`);
  }
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 0 || index >= STAGES.length) {
    throw new UsageError(`stage must be 0–${STAGES.length - 1}, got ${raw}`);
  }

  return index;
}

function text(option: string, raw: string | undefined, max: number): string | undefined {
  const trimmed = raw?.trim();
  if (trimmed !== undefined && trimmed.length > max) throw new UsageError(`${option} is longer than ${max} characters`);

  return trimmed === "" ? undefined : trimmed;
}

export function summary(cycle: Cycle): string {
  const { done, total, current, complete } = progress(cycle);
  const where = complete || current === null ? "complete" : `stage ${current} ${cycle.stages[current].status}`;

  const title = cycle.title === undefined ? "" : ` · ${cycle.title}`;

  return `MR cycle${title} · iteration ${cycle.iteration} · ${done}/${total} · ${where}`;
}

function describe(cycle: Cycle): string {
  const lines = cycle.stages.map((stage, i) => {
    const substeps = stage.status === "pending" ? [] : (SUBSTEPS[i] ?? []);
    const subs = substeps.map(({ key }) => `${key}=${stage.substeps.includes(key) ? "done" : "pending"}`);
    const extra = [stage.note, stage.runs > 1 ? `reruns ${stage.runs - 1}` : "", subs.join(" ")].filter(Boolean).join(" · ");

    return `[${STATUS_MARK[stage.status]}] ${i} ${STAGES[i]}${extra === "" ? "" : ` — ${extra}`}`;
  });
  const checks = Object.entries(cycle.checks).map(([name, status]) => `${name} ${status}`);

  return [summary(cycle), ...lines, `checks: ${checks.length === 0 ? "none" : checks.join(", ")}`].join("\n");
}

function apply(
  cycle: Cycle | null,
  command: string,
  args: readonly string[],
  parsed: Parsed,
  now: string,
): Cycle {
  const base = cycle ?? newCycle(null, now);
  switch (command) {
    case "start":
      return newCycle(cycle, now, text("--title", parsed.title, TITLE_MAX));
    case "stage": {
      const status = stageStatusSchema.exclude(["pending"]).safeParse(args[1]);
      if (!status.success) throw new UsageError("stage status must be running, done or skipped");

      return setStage(base, stageIndex(args[0]), status.data, text("--note", parsed.note, NOTE_MAX), now);
    }
    case "sub": {
      const index = stageIndex(args[0]);
      const keys = (SUBSTEPS[index] ?? []).map(({ key }) => key);
      if (!keys.includes(args[1] ?? "")) throw new UsageError(`stage ${index} substeps: ${keys.join(", ") || "none"}`);
      if (args[2] !== "done" && args[2] !== "pending") throw new UsageError("substep status must be done or pending");

      return setSubstep(base, index, args[1], args[2] === "done", now);
    }
    case "check": {
      const [name, raw] = args;
      if (name === undefined || !CHECK_NAME.test(name)) throw new UsageError("check name: lowercase letters, digits and dashes");
      const status = checkStatusSchema.safeParse(raw);
      if (!status.success) throw new UsageError("check status must be ok or fail");
      if (!Object.hasOwn(base.checks, name) && Object.keys(base.checks).length >= CHECKS_MAX) {
        throw new UsageError(`at most ${CHECKS_MAX} checks`);
      }

      return setCheck(base, name, status.data, now);
    }
  }
  throw new UsageError(`unknown command ${command}`);
}

export async function runCli(
  store: CycleStore,
  argv: readonly string[],
  contextThreadId: string | undefined,
  now: () => string,
  managed?: (threadId: string) => Promise<boolean>,
): Promise<PluginCliResult> {
  try {
    const parsed = parseArgs(argv);
    const [command, ...args] = parsed.positional;
    if (command === undefined || command === "help") {
      if (args.length > 0 || parsed.usedOptions.length > 0) {
        throw new UsageError("help takes no arguments");
      }

      return { exitCode: 0, stdout: USAGE };
    }
    const spec = COMMAND_BY_NAME.get(command);
    if (spec === undefined) throw new UsageError(`unknown command ${command}`);
    for (const option of parsed.usedOptions) {
      if (!spec.options.includes(option)) {
        throw new UsageError(`${OPTION_FLAG[option]} is not valid for ${command}`);
      }
    }
    if (args.length > spec.arity) {
      throw new UsageError(`expected ${spec.arity} argument(s) for ${command}, got ${args.length}`);
    }
    const threadId = parsed.thread ?? contextThreadId;
    if (threadId === undefined) throw new UsageError("no thread: run inside a bb thread or pass --thread <id>");

    if (command === "show") {
      const cycle = await store.read(threadId);
      if (parsed.json) return { exitCode: 0, stdout: JSON.stringify(cycle) };

      return { exitCode: 0, stdout: cycle === null ? "No MR cycle in this thread." : describe(cycle) };
    }
    if (await managed?.(threadId))
      return {
        exitCode: 1,
        stderr: "Идёт управляемый цикл. Используйте status и report. Ручная отметка этапов недоступна.",
      };
    if (command === "clear") {
      await store.update(threadId, () => ({ next: null, write: true, result: undefined }));

      return { exitCode: 0, stdout: "MR cycle cleared." };
    }
    const next = await store.update(threadId, (cycle) => {
      const updated = apply(cycle, command, args, parsed, now());

      return { next: updated, write: true, result: updated };
    });

    return { exitCode: 0, stdout: parsed.json ? JSON.stringify(next) : summary(next) };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;

    return { exitCode: 1, stderr: `${error.message}\n\n${USAGE}` };
  }
}
