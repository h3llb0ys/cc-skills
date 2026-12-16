import { z } from "zod";
import { STAGES } from "./model";

// Keep order explicit: numeric object keys would sort ahead of setup.
const workflow = [
  ["setup", "Окружение", "setup"],
  ["research", "Исследование", "research"],
  ["spec", "Спецификация", "spec"],
  ["plan", "План", "plan"],
  ["approval", "Согласование плана", "plan"],
  ["0", STAGES[0], "code"],
  ["1", STAGES[1], "review"],
  ["2", STAGES[2], "code"],
  ["3", STAGES[3], "code"],
  ["4", STAGES[4], "tests"],
  ["5", STAGES[5], "review"],
  ["6", STAGES[6], "review"],
  ["7.1", "Пирамида · снизу", "tests"],
  ["7.2", "Пирамида · сверху", "tests"],
  ["7.3", "Пирамида · мутации", "tests"],
  ["8", STAGES[8], "code"],
  ["9", STAGES[9], "verify"],
  ["verify", "Верификация", "verify"],
  ["accept", "Приёмка координатором", "verify"],
  ["done", "Готово", "verify"],
] as const satisfies readonly (readonly [string, string, Refresh])[];
export const steps = workflow.map(([id]) => id);
export type Step = (typeof steps)[number];
export const names = Object.fromEntries(workflow.map(([id, label]) => [id, label])) as Record<Step, string>;
const refreshByStep = Object.fromEntries(workflow.map(([id, , refresh]) => [id, refresh])) as Record<
  Step,
  Refresh
>;

export const stopLabels = {
  research: "Исследование",
  spec: "Спецификация",
  plan: "Проверенный план",
  local: "Локальная готовность",
};
export const refreshLabels = {
  setup: "При запуске",
  research: "Перед исследованием",
  spec: "Перед спецификацией",
  plan: "Перед планом",
  review: "Перед каждым ревью",
  code: "Перед кодом",
  tests: "Перед тестами",
  fix: "При разборе замечаний",
  verify: "Перед проверками",
  resume: "При возобновлении",
};
export type Refresh = keyof typeof refreshLabels;
export const gateLabels = {
  rules: "Перечитывание правил",
  proof: "Доказательства проверок",
  rounds: "Дополнительные раунды документов",
  review: "Повторное ревью кода",
};
const line = (max: number) => z.string().trim().min(1).max(max);
const hash = z.string().regex(/^[a-f0-9]{64}$/, "Нужен полный SHA-256");
export const thread = z.string().regex(/^thr_[a-zA-Z0-9_-]{1,120}$/);
const role = z
  .object({ providerId: line(128).optional(), model: line(180).optional(), reasoningLevel: line(80).optional() })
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

export const launchSchema = z
  .object({
    mode: mode.optional(),
    key: line(100),
    goal: line(4000),
    stop: stop.optional(),
    criteria: z.array(line(600)).max(32).default([]),
    sources: z.array(line(700)).max(20).default([]),
    scope: line(2000).optional(),
    decisions: line(2000).optional(),
    baseline: line(500).optional(),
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
export const reportSchema = z
  .object({
    token: line(64),
    outcome: z.enum(["done", "lgtm", "changes", "blocked", "stale"]),
    summary: line(1400),
    proof: line(1800).optional(),
    rules: line(600).optional(),
    workCommit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/, "Укажите полный SHA коммита Companion").optional(),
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
const stepSchema = z.enum(steps);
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
  boardOrigin: boardOrigin.optional(),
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
  pending: z
    .object({
      token: line(64),
      actor: thread.optional(),
      // Only enforce instructions actually sent with this token, including across plugin upgrades.
      registerWork: z.literal(true).optional(),
      document: documentAssignment.optional(),
      skillFile: line(800).optional(),
      implementationSpec: documentRef.optional(),
      report: reportSchema.optional(),
      answered: z.string().optional(),
      missingReport: z.boolean().optional(),
    })
    .optional(),
  history: z.array(
    z.object({
      step: stepSchema,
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
  approval: z.string().optional(),
  revision: hash.optional(),
  artifact: z.string().optional(),
  plan: documentRef.optional(),
  afterAnswer: z.enum(["finish", "resume"]).optional(),
  links: z.array(z.string()),
  resumed: z.boolean(),
  nextRole: role.optional(),
});
export type Run = z.infer<typeof runSchema>;
export const isActive = (r: Pick<Run, "step" | "stopped">) => r.step !== "done" && !r.stopped;
// Only a requested intermediate result can be extended. A stopped or locally complete run stays closed.
const milestones = Object.keys(stopLabels) as Profile["stop"][];
export function nextStops(r: Pick<Run, "step" | "stopped"> & { profile: Pick<Profile, "mode" | "stop"> }) {
  if (r.stopped || r.step !== "done" || r.profile.mode !== "task") return [];
  return milestones.slice(milestones.indexOf(r.profile.stop) + 1);
}
export function canAssist(
  r: Pick<Run, "step" | "stopped" | "error" | "heldBy" | "issue"> & { pending?: { missingReport?: boolean } },
) {
  return isActive(r) && !r.heldBy && !r.issue && !!(r.error || r.pending?.missingReport);
}
export function missingParticipant(r: Pick<Run, "kind" | "author" | "reviewer"> & { pending?: unknown }) {
  const role = r.kind === "review" ? "reviewer" : "author";
  return r.pending && !r[role] ? role : undefined;
}
type QueueEntry = { pending?: unknown; paused: boolean; queuedAt?: number };
export function reviewOrder(a: QueueEntry, b: QueueEntry) {
  return (
    Number(!!b.pending) - Number(!!a.pending) ||
    Number(a.paused) - Number(b.paused) ||
    (a.queuedAt ?? 0) - (b.queuedAt ?? 0)
  );
}
// Only send the state needed by the card. Receipts stay in storage until the history is opened.
export const cardSchema = runSchema
  .omit({
    history: true,
    request: true,
    profile: true,
    pending: true,
    nextRole: true,
    plan: true,
  })
  .extend({
    request: launchSchema.pick({ key: true, goal: true, criteria: true }).strip(),
    profile: profileSchema.pick({ mode: true, stop: true }),
    position: z.string().optional(),
    label: z.string().optional(),
    pending: z.object({ submitted: z.boolean(), missingReport: z.boolean().optional() }).optional(),
    repeatable: z.array(stepSchema),
    lastSummary: z.string().optional(),
  });
export type Card = z.infer<typeof cardSchema>;

// Step IDs are protocol names. The visible ordinal follows the selected route, including repeats.
export function stageProgress({ profile, step }: Pick<Card, "profile" | "step">) {
  const cycle = profile.mode === "cycle";
  const first = cycle ? "0" : "setup";
  const last = cycle ? "9" : profile.stop === "local" ? "accept" : profile.stop;
  const route = steps.slice(steps.indexOf(first), steps.indexOf(last) + 1);
  const index = step === "done" ? route.length : route.indexOf(step);
  if (index < 0) return null;
  const current = Math.min(index + 1, route.length);
  return { route, index, current, position: `${current}/${route.length}` };
}

export function card(r: Run): Card {
  return jsonData(
    cardSchema.parse({
      ...r,
      position: stageProgress(r)?.position,
      label: names[r.step],
      pending: r.pending && { submitted: !!r.pending.report, missingReport: r.pending.missingReport },
      repeatable: repeatable(r),
      lastSummary: r.step === "approval" || nextStops(r).length ? r.history.at(-1)?.report.summary : undefined,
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
    "approve",
    "answer",
    "transfer",
    "repeat",
    "finish",
    "reviewer",
    "author",
    "override",
  ]),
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
  return steps.slice(0, steps.indexOf(r.step) + 1).filter((step) => visited.has(step));
}

export function begin(id: string, project: string, coordinator: string, request: Launch, defaults: Profile): Run {
  const profile = { ...defaults, mode: request.mode ?? defaults.mode, stop: request.stop ?? defaults.stop };
  for (const key of ["coordinator", "author", "reviewer"] as const) {
    profile[key] = withRole(defaults[key], request[key]);
  }
  if (request.companion !== undefined) profile.companion = request.companion;
  if (profile.mode === "task" && profile.companion && !profile.companion.startsWith("/"))
    throw Error("Укажите абсолютный путь к каноническому Companion на машине автора.");
  if (profile.mode === "task" && (!request.criteria.length || !request.authorThread))
    throw Error("Для задачи укажите критерии и authorThread (существующий ID или new по явному поручению).");
  const { approved, approvedRevision, sources } = request;
  if (!!approved !== !!approvedRevision) throw Error("Укажите основание согласования и SHA-256 плана вместе.");
  const pinned = profile.mode === "cycle" && approvedRevision;
  if (pinned && !sources[0]?.startsWith("/"))
    throw Error("Укажите абсолютный путь к согласованному плану первым в sources.");
  const author = request.authorThread === "new" ? undefined : (request.authorThread ?? coordinator);
  const reviewer = request.reviewerThread === "new" ? undefined : request.reviewerThread;
  if (reviewer && (reviewer === author || reviewer === coordinator))
    throw Error("Нужен независимый тред ревьюера.");
  if (profile.mode === "task" && coordinator === author) throw Error("Для Task Pipeline нужен отдельный автор.");
  return {
    id,
    project,
    coordinator,
    author,
    reviewer,
    request,
    profile,
    baseline: request.baseline,
    plan: pinned ? { path: sources[0], revision: pinned } : undefined,
    approval: pinned ? approved : undefined,
    step: profile.mode === "cycle" ? "0" : "setup",
    kind: "work",
    round: 0,
    updated: Date.now(),
    paused: false,
    stopped: false,
    resumed: false,
    history: [],
    links: [],
    answers: [],
  };
}

export const isDocument = (step: Step) => step === "spec" || step === "plan";
export const isFinalCheck = (step: Step) => step === "verify" || step === "accept";
export const isReport = (step: Step) => isFinalCheck(step) || step === "9";
export const checkProduction = (step: Step) => step.startsWith("7.") || step === "8";

export function sourceSpec(r: Run) {
  // Only the work report must include the path. The final resolution may have changed the hash.
  const spec = r.history.filter((h) => h.step === "spec" && h.report.outcome === "done");
  const path = spec.filter((h) => h.kind === "work").at(-1)?.report.artifact;
  const revision = spec.at(-1)?.report.revision;
  if (!path || !revision) throw Error("Нет исходной спецификации. Повторите этап spec.");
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
  if (result.outcome === "blocked" || result.outcome === "stale") {
    return;
  }
  if (r.pending.registerWork && !result.workCommit && !result.workSkip)
    throw Error("Укажите полный SHA в workCommit или причину пропуска коммита Companion в workSkip.");
  if (reviewing !== (result.outcome === "changes" || result.outcome === "lgtm"))
    throw Error("Неверный тип ответа для этой роли.");
  if ((r.step === "setup" || r.step === "0") && !(result.workspace?.startsWith("/") && result.baseline))
    throw Error("Укажите абсолютный workspace и baseline.");
  if (r.step === "0" && r.plan && (!r.approval || result.planRevision !== r.plan.revision))
    throw Error("Сверьте согласованную редакцию плана. При расхождении верните stale.");
  if (r.step !== "setup" && r.workspace && result.workspace && r.workspace !== result.workspace)
    throw Error("Рабочее дерево изменилось. Верните stale.");
  if (r.step !== "setup" && r.workspace && result.baseline && r.baseline !== result.baseline)
    throw Error("База изменилась. Верните stale.");
  checkDocumentInputs(r.pending, result, r.artifact);
  const document = isDocument(r.step);
  if (document && r.kind === "work") {
    const path = result.artifact;
    if (!path?.startsWith("/") || path.split("/").slice(1).some((part) => !part || part === "." || part === ".."))
      throw Error("Укажите нормализованный абсолютный путь к документу.");
  }
  if (r.kind !== "work" && result.artifact && result.artifact !== r.artifact)
    throw Error("Артефакт изменился. Верните stale.");
  if (!["setup", "research"].includes(r.step) && !result.revision) throw Error("Укажите revision.");
  if (reviewing && result.revision !== r.revision) throw Error("Редакция ревью изменилась. Верните stale.");
  if (r.revision && result.before !== r.revision)
    throw Error("Проверьте исходную редакцию. При расхождении верните stale.");
  if (r.revision && ((r.step === "6" && r.kind === "work") || isReport(r.step)) && result.revision !== r.revision)
    throw Error("Менялся проверяемый diff. Верните stale и повторите затронутые этапы.");
  if (checkProduction(r.step) && result.productionChanged === undefined)
    throw Error("Укажите productionChanged для решения о повторе пирамиды.");
  if (result.skip && r.kind !== "resolve") throw Error("Пропуск раунда возможен только при разборе вердикта.");
  const warnings: string[] = [];
  if (result.workSkip) warnings.push("Work без коммита · " + result.workSkip);
  function missing(name: keyof Profile["gates"], message: string) {
    if (r.profile.gates[name] === "block") throw Error(message);
    if (r.profile.gates[name] === "warn") warnings.push(message);
  }
  if (!result.proof) missing("proof", "Нет доказательств проверки.");
  if (isFinalCheck(r.step) && result.evidence?.length !== r.request.criteria.length)
    missing("proof", "В evidence укажите результат для каждого критерия по порядку.");
  if (!result.rules && needsRules(r)) missing("rules", "Нет отчёта о перечитанных правилах.");
  if (result.skip) missing(document ? "rounds" : "review", "Запрошен пропуск повторного раунда.");
  return warnings.join(" ") || undefined;
}

export function needsRules(r: Run) {
  const refresh = r.kind === "work" ? refreshByStep[r.step] : r.kind === "review" ? "review" : "fix";
  return r.profile.refresh.includes(refresh) || (r.resumed && r.profile.refresh.includes("resume"));
}

export function move(r: Run, next: Step) {
  r.step = next;
  r.round = 0;
  r.kind = "work";
  r.queuedAt = undefined;
  if (next !== "approval") r.artifact = undefined;
  if (isDocument(next) || next === "0") r.revision = undefined;
}
function queueReview(r: Run) {
  r.kind = "review";
  r.round++;
  r.queuedAt = Date.now();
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
    kind: r.kind,
    round: r.round,
    actor: r.pending.actor,
    report: result,
    warning: r.warning,
  });
  if (result.question && result.question !== r.pending.answered)
    r.issue = { question: result.question, blocked: result.blocked!, independent: result.independent! };
  r.pending = undefined;
  if (result.outcome === "blocked" || result.outcome === "stale") {
    r.needsRepeat = result.outcome === "stale";
    r.paused = true;
    r.error = result.summary;
    return;
  }
  if (r.step === "setup" || r.step === "0") {
    r.workspace = result.workspace;
    r.baseline = result.baseline;
  }
  const doc = isDocument(r.step);
  if (r.kind === "work" && (doc || r.step === "6")) r.artifact = result.artifact;
  if (r.step !== "research" && r.step !== "setup") r.revision = result.revision;
  r.links = [
    ...new Set([...r.links, ...(result.links ?? []), ...(doc && result.artifact ? [result.artifact] : [])]),
  ];
  if (r.kind === "review") {
    r.kind = "resolve";
    r.queuedAt = undefined;
    return;
  }
  if (doc || r.step === "6") {
    if (r.kind === "work") return queueReview(r);
    const changed = previous !== result.revision;
    const repeat = doc ? r.round < r.profile.rounds : r.round < 2 || (r.round === 2 && changed);
    if (repeat && !result.skip) return queueReview(r);
    if (changed) {
      r.warning = "Последние правки после вердикта ревьюер не проверял.";
      r.history.at(-1)!.warning = r.warning;
    }
    if (r.step === "plan") {
      r.plan = { path: r.artifact!, revision: r.revision! };
      if (r.request.approvedRevision === r.revision) r.approval = r.request.approved;
    }
  }
  // Research may end with a decision for the coordinator. A final code report must account for that decision.
  if (r.issue && (r.step === r.profile.stop || isReport(r.step))) {
    r.paused = true;
    r.afterAnswer = r.step === r.profile.stop ? "finish" : "resume";
    return;
  }
  if (r.step === r.profile.stop || r.step === "accept" || (r.step === "9" && r.profile.mode === "cycle"))
    return move(r, "done");
  if (r.step === "plan" && r.approval && !r.issue) return move(r, "0");
  if (result.productionChanged && checkProduction(r.step)) return move(r, "7.1");
  move(r, steps[steps.indexOf(r.step) + 1]);
  if (r.issue && isReport(r.step)) {
    r.paused = true;
    r.afterAnswer = "resume";
  }
}
