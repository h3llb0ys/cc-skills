import { checkProduction, continueReview, repeatTests } from "./legacy-review";
import { z } from "zod";
import {
  op,
  implementation,
  isImplementation,
  isReport,
  isFinalCheck,
  peer,
  hasTask,
  taskStep,
  refreshByStep,
  refreshLabels,
  type Refresh,
  type Step,
  type Recipe,
  recipeSchema,
  templateSchema,
  expand,
  type Template,
  stageId,
  stageSchema,
  customId,
  builtIn,
  builtinTemplate,
  builtins,
  stepLabel,
  getStage,
  promptStage,
  needsApproval,
  promptLimit,
  authorStage,
  queuedStage,
  documentReview,
  tasks,
  isReviewStage,
  routeIds,
  validateRoute,
  canSkip,
} from "./routes";
export { steps, names, refreshLabels, type Refresh, type Step } from "./routes";
export const stopLabels = {
  research: "Исследование",
  spec: "Спецификация",
  plan: "Проверенный план",
  local: "Локальная готовность",
};
export const gateLabels = {
  rules: "Перечитывание правил",
  proof: "Доказательства проверок",
  rounds: "Дополнительные раунды документов",
};
const line = (max: number) => z.string().trim().min(1).max(max);
const hash = z.string().regex(/^[a-f0-9]{64}$/, "Нужен полный SHA-256");
export const thread = z.string().regex(/^thr_[a-zA-Z0-9_-]{1,120}$/);
const role = z
  .object({
    providerId: line(128).optional(),
    model: line(180).optional(),
    reasoningLevel: line(80).optional(),
  })
  .strict();
export type Role = z.infer<typeof role>;
export function withRole(base: Role, override?: Role): Role {
  if (!override) return base;
  if (override.providerId && override.providerId !== base.providerId) return override;
  if (override.model && override.model !== base.model) return { providerId: base.providerId, ...override };
  return { ...base, ...override };
}

// BB's RPC transport rejects undefined even for optional object keys.
export function jsonData<T>(data: T): T {
  return JSON.parse(JSON.stringify(data));
}
const mode = z.enum(["cycle", "task"]);
const stop = z.enum(Object.keys(stopLabels) as (keyof typeof stopLabels)[]);
const refreshOptions = Object.keys(refreshLabels) as Refresh[];
const gate = z.enum(["block", "warn", "off"]);
const companionRoot = z.string().trim().max(512);
export const profileSchema = z.object({
  mode: mode.default("cycle"),
  stop: stop.default("local"),
  companion: companionRoot.default(""),
  author: role.default({}),
  reviewer: role.default({ providerId: "acp-antigravity-cli" }),
  coordinator: role.default({}),
  rounds: z.number().int().min(1).max(3).default(2),
  refresh: z.array(z.enum(refreshOptions)).max(20).default(refreshOptions),
  gates: z
    .object({
      rules: gate.default("warn"),
      proof: gate.default("block"),
      rounds: gate.default("block"),
      review: gate.default("block"),
    })
    .prefault({}),
});
export type Profile = z.infer<typeof profileSchema>;

export const settingsSchema = profileSchema.extend({
  overrides: z
    .object({
      cycle: templateSchema.shape.stages.optional(),
      pyramid: templateSchema.shape.stages.optional(),
      task: templateSchema.shape.stages.optional(),
    })
    .strict()
    .optional(),
  presets: z.array(templateSchema).max(64).optional(),
  defaultId: z.union([customId, z.literal("pyramid")]).optional(),
  version: z.number().int().nonnegative().optional(),
});
export type SettingsData = z.infer<typeof settingsSchema>;
export function upgradeSettings(cfg: SettingsData, migrate = false) {
  for (const stages of [
    ...builtins.map((id) => cfg.overrides?.[id]),
    ...(cfg.presets ?? []).map((m) => m.stages),
  ]) {
    stages?.forEach((s, i) => {
      if ("include" in s) return;
      // Upgrade untouched v1 document prompts once, preserving user instructions.
      const step = op(s.id);
      if (migrate && isDocument(step) && s.prompt === tasks[step]?.replace(documentReview, ""))
        s.prompt = tasks[step]!;
      stages[i] = promptStage(s);
    });
  }
  return cfg;
}
export function catalog(cfg: SettingsData): Template[] {
  return [
    ...builtins.map((id) => {
      const mode = builtinTemplate(id, cfg.refresh);
      return { ...mode, stages: cfg.overrides?.[id] ?? mode.stages };
    }),
    ...(cfg.presets ?? []),
  ];
}
export function otherModes(cfg: SettingsData) {
  return catalog(cfg).filter((m) => m.id !== "task" && m.id !== "cycle");
}
export function configuredMode(cfg: SettingsData, id: string) {
  const modes = catalog(cfg);
  const saved = modes.find((m) => m.id === id || m.name === id);
  if (!saved) throw Error("Режим не найден. Проверьте список режимов.");
  return expand(saved, modes);
}
export function listModes(cfg: SettingsData) {
  const modes = catalog(cfg);
  return modes.map((m) => ({
    id: m.id,
    name: m.name,
    base: m.base,
    count: expand(m, modes).stages.length,
    isDefault: m.id === (cfg.defaultId ?? cfg.mode),
  }));
}
const breakpoints = z.array(stageId).max(60);
const notes = z.string().trim().max(4000);
export const worktreeSchema = z.object({
  path: line(800).startsWith("/"),
  branch: line(500).nullable(),
  baseBranch: line(500).nullable(),
  repository: line(800).nullable(),
  hostId: line(200),
});
export const launchSchema = z
  .object({
    mode: mode.optional(),
    requestId: line(128).optional(),
    modeId: line(80).optional(),
    replaceRoles: z.boolean().optional(),
    route: recipeSchema.optional(),
    startAt: stageId.optional(),
    endAt: stageId.optional(),
    breakpoints: breakpoints.optional(),
    notes: notes.optional(),
    key: line(100),
    goal: line(4000),
    stop: stop.optional(),
    criteria: z.array(line(600)).max(32).default([]),
    sources: z.array(line(700)).max(20).default([]),
    scope: line(2000).optional(),
    decisions: line(2000).optional(),
    baseline: line(500).optional(),
    worktree: worktreeSchema.optional(),
    authorThread: z.union([thread, z.literal("new")]).optional(),
    reviewerThread: z.union([thread, z.literal("new")]).optional(),
    author: role.optional(),
    reviewer: role.optional(),
    coordinator: role.optional(),
    approved: line(600).optional(),
    approvedRevision: hash.optional(),
    companion: companionRoot.optional(),
  })
  .strict();
export type Launch = z.infer<typeof launchSchema>;
// Whitelist only task inputs. Receipts, authorizations and checkout identity belong to the old run.
export const rerunSchema = launchSchema
  .pick({
    key: true,
    goal: true,
    criteria: true,
    sources: true,
    decisions: true,
    notes: true,
    startAt: true,
    endAt: true,
  })
  .extend({
    modeId: line(80),
    stop,
    author: thread,
    coordinator: thread,
    previousScope: line(2000).optional(),
  })
  .strip();
export type Rerun = z.infer<typeof rerunSchema>;
export const reportSchema = z
  .object({
    token: line(64),
    outcome: z.enum(["done", "lgtm", "changes", "blocked", "failed", "stale", "skipped"]),
    summary: line(1400),
    proof: line(1800).optional(),
    rules: line(600).optional(),
    workCommit: z
      .string()
      .regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/, "Укажите полный SHA коммита Companion")
      .optional(),
    workSkip: line(500).optional(),
    before: hash.optional(),
    revision: hash.optional(),
    skillFile: line(800).optional(),
    specRevision: hash.optional(),
    planRevision: hash.optional(),
    artifact: line(800).optional(),
    productionChanged: z.boolean().optional(),
    question: line(700).optional(),
    blocked: line(600).optional(),
    evidence: z.array(line(400)).max(32).optional(),
    independent: line(600).optional(),
    workspace: line(800).optional(),
    baseline: line(500).optional(),
    links: z.array(line(500)).max(8).optional(),
    skip: line(500).optional(),
  })
  .strict();
export type Report = z.infer<typeof reportSchema>;
const stepSchema = stageId;
const kindSchema = z.enum(["work", "review", "resolve"]);
const documentRef = z.object({ path: z.string(), revision: hash });
const documentAssignment = z.discriminatedUnion("skill", [
  z.object({ skill: z.literal("brainstorming") }),
  z.object({ skill: z.literal("writing-plans"), spec: documentRef }),
]);
export const boardOrigin = z.union([
  z.object({ scope: line(128), taskId: line(255) }),
  z.object({ threadId: thread }),
]);
export const runSchema = z.object({
  // Runs already in progress must keep the receipt contract they started with.
  promptOnly: z.literal(true).optional(),
  direct: z.literal(true).optional(),
  boardOrigin: boardOrigin.optional(),
  requestOwner: thread.optional(),
  recipe: recipeSchema.optional(),
  breakpoints: breakpoints.optional(),
  atBreakpoint: z.boolean().optional(),
  notes: notes.optional(),
  id: z.string(),
  project: z.string(),
  coordinator: thread,
  author: thread.optional(),
  reviewer: thread.optional(),
  request: launchSchema,
  profile: profileSchema,
  step: stepSchema,
  kind: kindSchema,
  round: z.number(),
  queuedAt: z.number().optional(),
  paused: z.boolean(),
  heldBy: z.enum(["author", "coordinator"]).optional(),
  stopped: z.boolean(),
  needsRepeat: z.boolean().optional(),
  assistance: z.enum(["uncertain", "sent"]).optional(),
  error: z.string().optional(),
  warning: z.string().optional(),
  updated: z.number(),
  startedAt: z.number().optional(),
  finishedAt: z.number().optional(),
  pending: z
    .object({
      token: line(64),
      startedAt: z.number().optional(),
      actor: thread.optional(),
      // Only enforce instructions actually sent with this token, including across plugin upgrades.
      registerWork: z.literal(true).optional(),
      document: documentAssignment.optional(),
      skillFile: line(800).optional(),
      implementationSpec: documentRef.optional(),
      report: reportSchema.optional(),
      answered: z.string().optional(),
      missingReport: z.boolean().optional(),
      sendFailed: z.literal(true).optional(),
    })
    .optional(),
  history: z.array(
    z.object({
      step: stepSchema,
      title: z.string().optional(),
      durationMs: z.number().nonnegative().optional(),
      kind: kindSchema,
      round: z.number(),
      actor: thread,
      report: reportSchema,
      warning: z.string().optional(),
    }),
  ),
  issue: z.object({ question: z.string(), blocked: z.string(), independent: z.string() }).optional(),
  answers: z.array(z.string()),
  workspace: z.string().optional(),
  baseline: z.string().optional(),
  decision: z
    .object({
      receipt: z.number().int().positive(),
      file: documentRef.optional(),
      plan: z.boolean(),
    })
    .optional(),
  presenting: z.literal(true).optional(),
  approval: z.string().optional(),
  revision: hash.optional(),
  artifact: z.string().optional(),
  plan: documentRef.optional(),
  plans: z.record(z.string(), z.object({ plan: documentRef, approval: z.string() })).optional(),
  afterAnswer: z.enum(["finish", "resume"]).optional(),
  links: z.array(z.string()),
  resumed: z.boolean(),
  waitingForThread: z.literal(true).optional(),
  wait: z.object({ since: z.number(), reason: z.string(), queued: z.boolean().optional() }).optional(),
  nextRole: role.optional(),
});
export type Run = z.infer<typeof runSchema>;
export function rerunDraft(r: Run) {
  if (r.step !== "done" || r.stopped || !r.author) throw Error("Выберите завершённый запуск.");
  return jsonData(
    rerunSchema.parse({
      ...r.request,
      notes: r.notes,
      previousScope: r.request.scope,
      modeId: r.recipe?.id ?? r.profile.mode,
      stop: r.profile.stop,
      author: r.author,
      coordinator: r.coordinator,
    }),
  );
}
// Older snapshots already at the decision must not send another turn.
export function pendingDecision(r: Pick<Run, "step" | "presenting" | "decision" | "plan">) {
  if (r.decision) return r.decision;
  if (op(r.step) === "approval" && !r.presenting) return { plan: true, file: r.plan, receipt: undefined };
}
export const isActive = (r: Pick<Run, "step" | "stopped">) => r.step !== "done" && !r.stopped;
// Only a requested intermediate result can be extended. A stopped or locally complete run stays closed.
const milestones = Object.keys(stopLabels) as Profile["stop"][];
export function nextStops(r: Pick<Card, "step" | "stopped" | "profile" | "recipe">) {
  if (r.stopped || r.step !== "done" || r.profile.mode !== "task") return [];
  return milestones
    .slice(milestones.indexOf(r.profile.stop) + 1)
    .filter((s) => s === "local" || routeIds(r).includes(s));
}
export function canAssist(
  r: Pick<Run, "step" | "stopped" | "error" | "heldBy" | "issue"> & { pending?: { missingReport?: boolean } },
) {
  return isActive(r) && !r.heldBy && !r.issue && !!(r.error || r.pending?.missingReport);
}
export function missingParticipant(
  r: Pick<Run, "kind" | "author" | "reviewer"> & { pending?: { actor?: string } },
) {
  const role = r.kind === "review" ? "reviewer" : "author";
  return r.pending && !r.pending.actor && !r[role] ? role : undefined;
}
// Only send the state needed by the card. Receipts stay in storage until the history is opened.
export const cardSchema = runSchema
  .omit({
    history: true,
    recipe: true,
    request: true,
    profile: true,
    pending: true,
    nextRole: true,
    plans: true,
  })
  .extend({
    request: launchSchema.pick({ key: true, goal: true, criteria: true, startAt: true, endAt: true }).strip(),
    profile: profileSchema.pick({ mode: true, stop: true }),
    recipe: recipeSchema
      .extend({
        stages: z.array(
          recipeSchema.shape.stages.element.pick({ id: true, title: true, trail: true }).strip(),
        ),
      })
      .optional(),
    documentThreads: z.record(z.string(), thread).optional(),
    position: z.string().optional(),
    label: z.string().optional(),
    pending: z
      .object({
        actor: thread.optional(),
        startedAt: z.number().optional(),
        submitted: z.boolean(),
        missingReport: z.boolean().optional(),
        sendFailed: z.literal(true).optional(),
      })
      .optional(),
    repeatable: z.array(stepSchema),
    lastSummary: z.string().optional(),
    specPath: z.string().optional(),
  });
export type Card = z.infer<typeof cardSchema>;

// Step IDs are protocol names. The visible ordinal follows the selected route, including repeats.
export function runEnd({ profile, request }: Pick<Card, "profile"> & { request?: Pick<Launch, "endAt"> }) {
  return request?.endAt ?? (profile.mode === "task" && profile.stop !== "local" ? profile.stop : undefined);
}

export function stageProgress(
  r: Pick<Card, "profile" | "step" | "recipe"> & { request?: Pick<Launch, "endAt"> },
) {
  const { step } = r;
  const all = routeIds(r);
  const end = runEnd(r);
  const route = end ? all.slice(0, all.indexOf(end) + 1) : all;
  const index = step === "done" ? route.length : route.indexOf(step);
  if (index < 0) return null;
  const current = Math.min(index + 1, route.length);
  return { route, index, current, position: `${current}/${route.length}` };
}

export function documentThreads(r: Run): Record<string, string> {
  const owners: Record<string, string> = {};
  for (const { step, kind, report, actor } of r.history) {
    const path = report.artifact;
    if (!path || kind !== "work" || report.outcome !== "done" || op(step) === "approval") continue;
    if (path !== r.plan?.path || op(step) === "plan") owners[path] = actor;
  }
  return owners;
}

export function card(r: Run): Card {
  return jsonData(
    cardSchema.parse({
      ...r,
      position: stageProgress(r)?.position,
      links: [
        ...new Set([
          ...r.links,
          ...r.request.sources.filter((p) => p.startsWith("/") && p.endsWith("/TASK.md")),
        ]),
      ],
      documentThreads: documentThreads(r),
      specPath: r.history
        .filter((h) => op(h.step) === "spec" && h.kind === "work" && h.report.outcome === "done")
        .at(-1)?.report.artifact,
      label: stepLabel(r, r.step),
      pending: r.pending && {
        actor: r.pending.actor,
        startedAt: r.pending.startedAt,
        submitted: !!r.pending.report,
        missingReport: r.pending.missingReport,
        sendFailed: r.pending.sendFailed,
      },
      repeatable: repeatable(r),
      lastSummary: pendingDecision(r) || nextStops(r).length ? r.history.at(-1)?.report.summary : undefined,
    }),
  );
}
export const commandSchema = z.object({
  id: z.string(),
  action: z.enum([
    "pause",
    "resume",
    "continue",
    "assist",
    "retry",
    "recheck",
    "approve",
    "answer",
    "transfer",
    "repeat",
    "finish",
    "reviewer",
    "author",
    "override",
    "edit",
  ]),
  route: recipeSchema.optional(),
  expected: z.number().optional(),
  receipt: z.number().int().positive().optional(),
  breakpoints: breakpoints.optional(),
  notes: notes.optional(),
  value: line(1200).optional(),
  step: stepSchema.optional(),
  stop: stop.optional(),
  revision: hash.optional(),
  role: role.optional(),
  forRole: z.enum(["author", "coordinator", "reviewer"]).optional(),
});
export type Command = z.infer<typeof commandSchema>;

export function repeatable(r: Run) {
  const visited = new Set(r.history.map((h) => h.step));
  const progress = stageProgress(r);
  return (
    progress?.route
      .slice(0, progress.index + 1)
      .filter((id) => visited.has(id) && (op(id) !== "approval" || id === r.step)) ?? []
  );
}

// Keep document dependencies and the requested stopping point in the executable suffix.
export function startChoices(recipe: Recipe, stop: Profile["stop"]) {
  const end = recipe.stages.findIndex(
    (s) => op(s.id) === "spec" || (recipe.base === "task" && s.id === stop),
  );
  return end < 0 ? recipe.stages : recipe.stages.slice(0, end + 1);
}

export function begin(
  id: string,
  project: string,
  coordinator: string,
  input: Launch,
  defaults: SettingsData,
): Run {
  const { route, breakpoints, notes, ...request } = input;
  const chosen = request.modeId ?? request.mode ?? defaults.defaultId ?? defaults.mode;
  const saved = configuredMode(defaults, chosen);
  const source = route ?? saved;
  // An explicit reviewer keeps the queued API contract. Old snapshots have no direct flag.
  const direct = !request.reviewerThread && !request.reviewer;
  const recipe = {
    ...source,
    stages: source.stages.map(promptStage).map(direct ? authorStage : queuedStage),
  };
  if (recipe.stages.some((s) => s.prompt.length > promptLimit)) throw Error("Сократите промпт ревью.");
  if (recipe.id !== saved.id || recipe.base !== saved.base) throw Error("Выбран другой режим.");
  validateRoute(recipe);
  if (request.endAt && request.stop && request.stop !== "local")
    throw Error("Укажите только одну точку остановки.");
  const selectedStop = request.endAt ? "local" : (request.stop ?? defaults.stop);
  if (request.startAt) {
    const index = startChoices(recipe, selectedStop).findIndex((s) => s.id === request.startAt);
    if (index < 0) throw Error("Недоступный стартовый шаг. Проверьте точку остановки и согласование плана.");
    recipe.stages = recipe.stages.slice(index);
    validateRoute(recipe);
  }
  validateStops(recipe, breakpoints, request.endAt);
  const profile = profileSchema.parse({
    ...defaults,
    ...(direct && { gates: {}, refresh: ["resume"] }),
    mode: recipe.base === "task" ? "task" : "cycle",
    stop: selectedStop,
  });
  if (
    profile.mode === "task" &&
    profile.stop !== "local" &&
    !recipe.stages.some((s) => s.id === profile.stop)
  )
    throw Error("В сценарии нет выбранной точки остановки.");
  if (request.mode && request.mode !== profile.mode) throw Error("Несовместимый режим запуска.");

  for (const key of ["coordinator", "author", "reviewer"] as const) {
    const override = request[key];
    profile[key] = direct
      ? (override ?? {})
      : request.replaceRoles && override
        ? override
        : withRole(defaults[key], override);
  }
  if (request.companion !== undefined) profile.companion = request.companion;
  const needsTask = hasTask(recipe);
  if (needsTask && profile.mode === "cycle" && request.approvedRevision)
    throw Error("Согласуйте план внутри вложенного Task Pipeline.");
  if (needsTask && profile.companion && !profile.companion.startsWith("/"))
    throw Error("Укажите абсолютный путь к каноническому Companion на машине автора.");
  if (needsTask && (!request.criteria.length || !request.authorThread))
    throw Error("Для задачи укажите критерии и authorThread (существующий ID или new по явному поручению).");
  const { approved, approvedRevision, sources } = request;
  if (!!approved !== !!approvedRevision)
    throw Error("Укажите основание согласования и SHA-256 плана вместе.");
  const pinned = profile.mode === "cycle" && approvedRevision;
  if (pinned && !sources[0]?.startsWith("/"))
    throw Error("Укажите абсолютный путь к согласованному плану первым в sources.");
  const author = request.authorThread === "new" ? undefined : (request.authorThread ?? coordinator);
  if (request.worktree && !author) throw Error("Для выбранного ворктри нужен существующий автор.");
  const reviewer = request.reviewerThread === "new" ? undefined : request.reviewerThread;
  if (reviewer && (reviewer === author || reviewer === coordinator))
    throw Error("Нужен независимый тред ревьюера.");
  if (needsTask && coordinator === author) throw Error("Для Task Pipeline нужен отдельный автор.");
  const run: Run = {
    promptOnly: true,
    direct: direct || undefined,
    id,
    recipe,
    notes,
    breakpoints,
    project,
    requestOwner: request.requestId ? coordinator : undefined,
    coordinator,
    author,
    reviewer,
    request,
    profile,
    baseline: request.baseline,
    plan: pinned ? { path: sources[0], revision: pinned } : undefined,
    approval: pinned ? approved : undefined,
    step: recipe.stages[0].id,
    kind: "work",
    round: 0,
    startedAt: Date.now(),
    updated: Date.now(),
    paused: false,
    stopped: false,
    resumed: false,
    history: [],
    links: [],
    answers: [],
  };
  pauseBefore(run);
  return run;
}

function validateStops(recipe: Recipe, points?: string[], endAt?: string, current?: string) {
  const ids = recipe.stages.map((s) => s.id);
  const end = endAt ? ids.indexOf(endAt) : ids.length - 1;
  if (end < 0) throw Error("Выберите последний шаг после старта или сам стартовый шаг.");
  const first = current ? ids.indexOf(current) + 1 : 0;
  const available = new Set(ids.slice(first, end + 1));
  if (points?.some((id) => !available.has(id)))
    throw Error("Выберите для паузы предстоящий этап в пределах запуска.");
}

function pauseBefore(r: Run) {
  r.atBreakpoint = undefined;
  if (!r.breakpoints?.includes(r.step)) return;
  r.atBreakpoint = true;
  r.paused = true;
  r.heldBy = "coordinator";
  r.breakpoints = r.breakpoints.filter((id) => id !== r.step);
}

export function runRecipe(r: Pick<Run, "recipe" | "profile" | "direct">) {
  if (r.recipe) return r.recipe;
  const recipe = builtIn(r.profile.mode, r.profile.refresh);
  if (!r.direct) recipe.stages = recipe.stages.map(queuedStage);
  return recipe;
}

const stageFields = stageSchema.keyof().options;
export function editRun(r: Run, input: Command) {
  if (input.expected !== r.updated) throw Error("Запуск изменился. Откройте маршрут заново.");
  const old = runRecipe(r);
  const next =
    input.route && r.direct
      ? { ...input.route, stages: input.route.stages.map(authorStage) }
      : (input.route ?? old);
  if (
    next.stages.some(
      (s) => s.rounds && !old.stages.some((prev) => prev.id === s.id && prev.rounds === s.rounds),
    )
  )
    throw Error("Укажите число итераций в промпте автора.");
  if (next.base !== old.base || next.id !== old.id || next.name !== old.name)
    throw Error("Нельзя подменить режим запуска.");
  validateRoute(next);
  if (
    r.profile.mode === "task" &&
    r.profile.stop !== "local" &&
    !next.stages.some((s) => s.id === r.profile.stop)
  )
    throw Error("Нельзя удалить точку остановки.");
  if (hasTask(next) && !hasTask(old)) throw Error("Для Task Pipeline нужен новый запуск с координатором.");
  const frozen = lockedCount(r, old);
  if (
    old.stages
      .slice(0, frozen)
      .some((s, i) => !next.stages[i] || stageFields.some((key) => s[key] !== next.stages[i][key])) ||
    (old.stages[frozen]?.id === r.step && next.stages[frozen]?.id !== r.step)
  )
    throw Error("Выданные поручения изменять нельзя.");
  const points = input.breakpoints ?? r.breakpoints?.filter((id) => next.stages.some((s) => s.id === id));
  validateStops(next, points, r.request.endAt, r.step);
  if (input.route) r.recipe = next;
  r.breakpoints = points;
  r.notes = input.notes ?? r.notes;
}

export function lockedCount(r: Pick<Run, "step" | "atBreakpoint">, recipe: Recipe) {
  if (r.step === "done") return recipe.stages.length;
  return recipe.stages.findIndex((s) => s.id === r.step) + (r.atBreakpoint ? 0 : 1);
}

export const isDocument = (step: Step) => op(step) === "spec" || op(step) === "plan";
export { isFinalCheck, isReport } from "./routes";
export function simpleStep(r: Run) {
  return (
    r.promptOnly &&
    !!r.recipe &&
    r.kind === "work" &&
    op(r.step) !== "setup" &&
    !isDocument(r.step) &&
    !isReviewStage(r)
  );
}

// Editing the first step after approval must not bypass document verification.
export function precedingApproval(r: Run) {
  if (!r.direct || op(r.step) === "approval") return;
  const ids = routeIds(r);
  const previous = ids[ids.indexOf(r.step) - 1];
  if (previous && (op(previous) === "approval" || (op(previous) === "plan" && r.approval))) return previous;
}
export function sourceDocument(r: Run, step: string, kind: "spec" | "plan") {
  // Only the work report must include the path. The final resolution may have changed the hash.
  const id = peer(step, kind);
  const reports = r.history.filter((h) => h.step === id && h.report.outcome === "done");
  const path = reports.filter((h) => h.kind === "work").at(-1)?.report.artifact;
  const revision = reports.at(-1)?.report.revision;
  if (!path || !revision) throw Error("Нет документа. Повторите этап " + stepLabel(r, id));
  return { path, revision };
}

function checkDocumentInputs(pending: NonNullable<Run["pending"]>, result: Report, artifact?: string) {
  const { document, skillFile } = pending;
  const spec = document?.skill === "writing-plans" ? document.spec : pending.implementationSpec;
  if (spec && result.specRevision !== spec.revision)
    throw Error("Сверьте specRevision с SHA-256 исходной спецификации. При расхождении верните stale.");
  if (!document) return;
  // 1.4.0 asked for a skill by name without specifying its installation path.
  const suffix = "/" + document.skill + "/SKILL.md";
  const matches = skillFile
    ? result.skillFile === skillFile
    : result.skillFile?.startsWith("/") && result.skillFile.endsWith(suffix);
  if (!matches)
    throw Error("Укажите в skillFile путь к прочитанному " + (skillFile ?? suffix) + " или верните blocked.");
  if (spec && (result.artifact ?? artifact) === spec.path)
    throw Error("План и спецификация должны быть в разных файлах.");
}

function stopsStep({ outcome }: Report) {
  return outcome === "blocked" || outcome === "failed" || outcome === "stale";
}

export function requiresPlan(r: Run) {
  return (
    !!r.pending?.implementationSpec ||
    (r.profile.mode === "cycle" && !!r.request.approvedRevision && r.step === r.recipe?.stages[0].id) ||
    (isImplementation(r.step) && (!!r.plan || taskStep(r.step, r.profile.mode)))
  );
}

function tracksCheckout(r: Run) {
  return (
    op(r.step) === "setup" ||
    isImplementation(r.step) ||
    (r.kind === "work" && op(r.step) === "6" && isReviewStage(r))
  );
}

export function checkReport(r: Run, result: Report) {
  const reviewing = r.kind === "review";
  if (!r.pending || r.pending.token !== result.token) throw Error("Устаревший запрос.");
  if ((result.workCommit || result.workSkip) && !r.pending.registerWork)
    throw Error("Отчёт о регистрации Work относится только к setup с Companion.");
  if (result.workCommit && result.workSkip) throw Error("Передайте только одно из workCommit и workSkip.");
  if (result.question && (!result.blocked || !result.independent))
    throw Error("Разделите зависимую и независимую работу.");
  if (result.question && r.issue && result.question !== r.issue.question)
    throw Error("Сначала разрешите открытый вопрос.");
  if (stopsStep(result)) return;
  if (requiresPlan(r) && (!r.plan || !r.approval || result.planRevision !== r.plan.revision))
    throw Error("Сверьте согласованную редакцию плана. При расхождении верните stale.");
  checkDocumentInputs(r.pending, result, r.artifact);
  const simple = simpleStep(r);
  if (result.skip && r.kind !== "resolve")
    throw Error("Пропуск раунда возможен только при разборе вердикта.");
  const warnings: string[] = [];
  if (result.workSkip) warnings.push("Work без коммита · " + result.workSkip);
  function missing(name: keyof Profile["gates"], message: string) {
    if (r.profile.gates[name] === "block") throw Error(message);
    if (r.profile.gates[name] === "warn") warnings.push(message);
  }
  if (result.outcome === "skipped") {
    if (
      !canSkip(r) ||
      result.productionChanged ||
      result.question ||
      (!simple && (result.revision !== r.revision || (r.revision && result.before !== r.revision)))
    )
      throw Error(
        "Пропустить можно только неприменимое поручение без изменений. При блокере верните blocked.",
      );
    if (!r.direct && !simple && !result.rules && needsRules(r))
      missing("rules", "Нет отчёта о перечитанных правилах.");
    return warnings.join(" ") || undefined;
  }
  if (r.pending.registerWork && !result.workCommit && !result.workSkip)
    throw Error("Укажите полный SHA в workCommit или причину пропуска коммита Companion в workSkip.");
  if (
    r.recipe?.base === "custom" &&
    isReviewStage(r) &&
    r.kind === "work" &&
    op(r.step) !== "6" &&
    !result.artifact
  )
    throw Error("Укажите источник для ревью в artifact.");
  if (reviewing !== (result.outcome === "changes" || result.outcome === "lgtm"))
    throw Error("Неверный тип ответа для этой роли.");
  if (tracksCheckout(r)) {
    const knownCheckout = op(r.step) === "6" && r.workspace && r.baseline;
    if (
      (result.workspace && !result.workspace.startsWith("/")) ||
      (!simple && !knownCheckout && (!result.workspace || !result.baseline))
    )
      throw Error("Укажите абсолютный workspace и baseline.");
    if (r.request.worktree && result.workspace && result.workspace !== r.request.worktree.path)
      throw Error("Автор вернул другой ворктри. Сверьте окружение и выбранный путь.");
  }
  if (op(r.step) !== "setup" && r.workspace && result.workspace && r.workspace !== result.workspace)
    throw Error("Рабочее дерево изменилось. Верните stale.");
  if (op(r.step) !== "setup" && r.baseline && result.baseline && r.baseline !== result.baseline)
    throw Error("База изменилась. Верните stale.");
  const document = isDocument(r.step);
  const stage = getStage(r);
  const file = !r.presenting && stage && needsApproval(stage) && result.artifact;
  if (file && !result.revision) throw Error("Для согласования файла нужен SHA-256 в revision.");
  if (file || (document && r.kind === "work")) {
    const path = result.artifact;
    if (
      !path?.startsWith("/") ||
      path
        .split("/")
        .slice(1)
        .some((part) => !part || part === "." || part === "..")
    )
      throw Error("Укажите нормализованный абсолютный путь к документу.");
  }
  if (simple) return;
  if (r.kind !== "work" && result.artifact && result.artifact !== r.artifact)
    throw Error("Артефакт изменился. Верните stale.");
  if (
    !["setup", "research"].includes(op(r.step)) &&
    (document || r.recipe?.base !== "custom" || isReviewStage(r) || r.revision) &&
    !result.revision
  )
    throw Error("Укажите revision.");
  if (reviewing && result.revision !== r.revision) throw Error("Редакция ревью изменилась. Верните stale.");
  if (r.revision && result.before !== r.revision)
    throw Error("Проверьте исходную редакцию. При расхождении верните stale.");
  if (
    r.revision &&
    ((isReviewStage(r) && r.kind === "work") || isReport(r.step)) &&
    result.revision !== r.revision
  )
    throw Error("Менялся проверяемый diff. Верните stale и повторите затронутые этапы.");
  if (checkProduction(r.step) && result.productionChanged === undefined)
    throw Error("Укажите productionChanged для решения о повторе пирамиды.");
  if (r.direct) return warnings.join(" ") || undefined;
  if (!result.proof) missing("proof", "Нет доказательств проверки.");
  if (isFinalCheck(r.step) && result.evidence?.length !== r.request.criteria.length)
    missing("proof", "В evidence укажите результат для каждого критерия по порядку.");
  if (!result.rules && needsRules(r)) missing("rules", "Нет отчёта о перечитанных правилах.");
  if (result.skip) missing(document ? "rounds" : "review", "Запрошен пропуск повторного раунда.");
  return warnings.join(" ") || undefined;
}

export function needsRules(r: Run) {
  const stage = getStage(r);
  if (stage && (r.kind === "work" || stage.id.startsWith("x-")))
    return stage.refresh || (r.resumed && r.profile.refresh.includes("resume"));
  const refresh = r.kind === "work" ? refreshByStep[op(r.step)] : r.kind === "review" ? "review" : "fix";
  return r.profile.refresh.includes(refresh) || (r.resumed && r.profile.refresh.includes("resume"));
}

export function move(r: Run, next: Step): void {
  if (["setup", "research", "spec", "plan"].includes(op(next))) {
    r.plan = undefined;
    r.approval = undefined;
    delete r.plans?.[peer(next, implementation)];
  }
  if (op(next) === "approval") {
    if (r.approval && !r.issue) return afterStage(r, next);
    r.revision = r.plan?.revision;
  }
  r.decision = undefined;
  r.step = next;
  r.presenting = op(next) === "approval" && !r.approval ? r.promptOnly : undefined;
  pauseBefore(r);
  r.round = 0;
  r.kind = "work";
  r.queuedAt = undefined;
  if (op(next) !== "approval") r.artifact = undefined;
  // Different free-form stages may work on unrelated documents. Pin one revision throughout each review.
  if (
    isDocument(next) ||
    op(next) === "setup" ||
    isImplementation(next) ||
    (next.startsWith("x-") && r.recipe?.base === "custom")
  )
    r.revision = undefined;
}
// Requires an assigned receipt and an idle turn, or explicit reconciliation after failure.
export function settle(r: Run) {
  const result = r.pending?.report;
  if (!result || !r.pending?.actor) throw Error("Нет отчёта.");
  const previous = r.revision;
  r.resumed = false;
  r.assistance = undefined;
  r.history.push({
    step: r.step,
    title: stepLabel(r, r.step),
    durationMs: r.pending.startedAt === undefined ? undefined : Math.max(0, Date.now() - r.pending.startedAt),
    kind: r.kind,
    round: r.round,
    actor: r.pending.actor,
    report: result,
    warning: r.warning,
  });
  if (result.question && result.question !== r.pending.answered)
    r.issue = { question: result.question, blocked: result.blocked!, independent: result.independent! };
  r.pending = undefined;
  if (stopsStep(result)) {
    r.needsRepeat = result.outcome === "stale";
    r.paused = true;
    r.error = result.summary;
    return;
  }
  if (result.outcome === "skipped") return advance(r, false);
  if (tracksCheckout(r)) {
    r.workspace = result.workspace ?? r.workspace ?? r.request.worktree?.path;
    r.baseline = result.baseline ?? r.baseline;
  }
  const doc = isDocument(r.step);
  if (r.kind === "work" && (doc || isReviewStage(r))) r.artifact = result.artifact;
  const stage = getStage(r);
  const gated = stage && needsApproval(stage);
  const artifact = (doc || (gated && !r.presenting)) && result.artifact;
  r.links = [...new Set([...r.links, ...(result.links ?? []), ...(artifact ? [artifact] : [])])];
  const step = op(r.step);
  const plan = step === "plan" || step === "approval";
  if (!r.presenting) {
    if (simpleStep(r)) r.revision = undefined;
    else if (step !== "research" && step !== "setup") r.revision = result.revision;
    if (!r.direct && continueReview(r, doc, previous, result.skip)) return;
    if (step === "plan") {
      r.plan = { path: r.artifact!, revision: r.revision! };
      if (r.step === "plan" && r.request.approvedRevision === r.revision) r.approval = r.request.approved;
    }
  }
  r.presenting = undefined;
  if (gated && !(plan && r.approval)) {
    const { artifact: path, revision } = doc ? r : result;
    const file = plan ? r.plan : path && revision ? { path, revision } : undefined;
    r.decision = { receipt: r.history.length, file, plan };
    return;
  }
  advance(r, !!result.productionChanged);
}
export function afterStage(r: Run, id: string) {
  const route = routeIds(r);
  const index = route.indexOf(id);
  if (index < 0) throw Error("Этап отсутствует в маршруте.");
  // The first step after approval may be replaced or omitted in a custom cycle.
  if (
    ["plan", "approval"].includes(op(id)) &&
    r.plan &&
    r.approval &&
    route.some((step) => step.includes(":"))
  ) {
    (r.plans ??= {})[peer(id, implementation)] = { plan: r.plan, approval: r.approval };
  }
  move(r, id === r.request.endAt ? "done" : (route[index + 1] ?? "done"));
}
export function acceptResult(r: Run, value: string) {
  const decision = r.decision;
  r.decision = undefined;
  if (!decision || decision.plan) r.approval = value;
  else r.answers.push(`Согласован результат №${decision.receipt} · ${stepLabel(r, r.step)} — ${value}`);
  if (op(r.step) === "approval") return afterStage(r, r.step);
  advance(r, !!r.history.at(-1)?.report.productionChanged);
}

function advance(r: Run, productionChanged: boolean) {
  const route = routeIds(r);
  const milestone = r.profile.mode === "task" && r.step === r.profile.stop;
  const last = r.step === (r.request.endAt ?? route.at(-1));
  if (r.issue && (milestone || isReport(r.step) || last)) {
    r.paused = true;
    r.afterAnswer = milestone || (last && !isReport(r.step)) ? "finish" : "resume";
    return;
  }
  if (milestone || last) return move(r, "done");
  if (op(r.step) === "plan" && r.approval && !r.issue) return afterStage(r, r.step);
  const index = route.indexOf(r.step);
  const repeat = !r.promptOnly && productionChanged && repeatTests(route, index);
  move(r, repeat || route[index + 1] || "done");
  if (r.issue && isReport(r.step)) {
    r.paused = true;
    r.afterAnswer = "resume";
  }
}
