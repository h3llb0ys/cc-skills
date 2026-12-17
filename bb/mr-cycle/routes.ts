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
export const steps: string[] = workflow.map(([id]) => id);
export type Step = string;
export const names = Object.fromEntries(workflow.map(([id, label]) => [id, label])) as Record<Step, string>;
export const refreshByStep = Object.fromEntries(workflow.map(([id, , refresh]) => [id, refresh])) as Record<
  Step,
  Refresh
>;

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
export const documentReview =
  "\nПроведи два последовательных раунда независимого ревью документа в сабтреде Gemini. Каждый раз передай актуальную редакцию, критерии и источники без подсказки вывода. После каждого раунда проверь замечания и исправь подтверждённые. Верни итоговую редакцию и краткий результат обоих раундов.";
export const tasks: Partial<Record<Step, string>> = {
  setup:
    "Проверь привязку задачи и каноническую рабочую память. Найди рабочее дерево автора либо создай штатным helper от согласованной базы (для Companion по умолчанию свежий origin/main) при наличии разрешения. Проверь ветку, базу, статус, переключи тред. Продолжи это поручение с тем же token после переключения и только тогда верни абсолютный workspace и baseline с SHA. Не удаляй существующие правки.",
  research:
    "Проверь постановку и зависимости. Найди работающие аналоги, проследи реализацию до хранилища. Раздели остаток работы, риски, блокеры разработки и условия приёмки. Не меняй код.",
  spec:
    "Подготовь или актуализируй русскую спецификацию в docs/plans сервиса. Сверь контракты, принятые решения, критерии и открытые вопросы. Не переспрашивай согласованное. План будет отдельным поручением." +
    documentReview,
  plan:
    "По указанной спецификации и фактическому коду подготовь простой русский план в docs/plans сервиса. Дай ссылку на спецификацию и свяжи критерии с шагами и проверками. Реализацию не начинай." +
    documentReview,
  approval:
    "Представь пользователю краткое резюме плана, ссылку на документ и открытые вопросы. Запроси согласование. Заверши ход без начала реализации.",
  "0": "Реализуй согласованный объём по документам. Сверь аналоги и добавь необходимые тесты.",
  "1": "Проведи ревью всего текущего diff, воспроизведи и исправь подтверждённые ошибки, проверь границы и контракты.",
  "2": "Упрости и сократи код. Убери дублирование и лишние проверки, переиспользуй подходящие компоненты. Сохрани поведение.",
  "3": "Сопоставь типы результата, владение логикой, стиль кода и тестов с ближайшими реализациями того же слоя. Исправь расхождения.",
  "4": "Проверь интеграционные сценарии. Для нового теста укажи пропускаемую нижним уровнем регрессию. Проверь реальный запуск и выборку CI.",
  "5": "Заново проверь весь diff и исправь подтверждённые замечания.",
  "6": "Проведи до трёх раундов независимого ревью всего diff в отдельном сабтреде. Для каждого раунда передай актуальную редакцию и критерии без подсказки вывода. Проверь замечания, исправь подтверждённые и повтори затронутые проверки. Если существенных замечаний нет, закончи раньше. В отчёте укажи число проходов, исправления и что осталось непроверенным.",
  "7.1":
    "Проверь пирамиду тестирования снизу. Добавь недостающие проверки ошибок, граничных условий и веток на самом дешёвом подходящем уровне.",
  "7.2":
    "Пирамида сверху. Проверь каждый дорогой сценарий, убери дубли и сохрани отдельные риски на правильном уровне.",
  "7.3":
    "Мутации и assertions. Проверь независимость ожиданий от ответа мока, ненулевые значения и потерю полей. Подтверди падение каждой мутации, безопасно восстанови файлы и повтори проверки.",
  "8": "Сверь комментарии с кодом. Удали повторы и исправь ложные пояснения.",
  "9": "Дай краткий итог по задаче, изменениям, проверкам и оставшимся рискам. Файлы не меняй.",
  verify:
    "Проверь актуальный diff и генерацию по рискам и критериям, включая совместимость. Приведи команды, результат и границы каждой проверки. Сверь Work и REVIEW. При пропуске обязательного условия верни blocked.",
  accept:
    "Как координатор независимо сверь исходное поручение, реальный diff и доказательства по каждому критерию. Укажи пробелы через blocked. Если нет нерешённых условий, подтверди локальную готовность.",
};

// Built-in ids also identify contracts (document hashes, approvals and final evidence).
// User steps have independent ids, even when titles or instructions are identical.
export const customId = z.string().regex(/^x-[a-zA-Z0-9_-]{1,64}$/);
// Each occurrence has its own IDs, even when the same built-in is linked twice.
export const op = (id: string) => id.slice(id.indexOf(":") + 1);
export const implementation = "0";
export const isImplementation = (step: Step) => op(step) === implementation;
export const isFinalCheck = (step: Step) => op(step) === "verify" || op(step) === "accept";
export const isReport = (step: Step) => isFinalCheck(step) || op(step) === "9";
export const needsFullContext = (step: Step) =>
  isImplementation(step) || op(step) === "6" || isFinalCheck(step);
export const peer = (id: string, step: string) => id.slice(0, id.indexOf(":") + 1) + step;
export const taskStep = (id: string, mode: string) =>
  id.includes(":") ? id.startsWith("t") : mode === "task";
export const hasTask = (recipe: Recipe) =>
  recipe.base === "task" || recipe.stages.some((s) => op(s.id) === "plan");
const nested = z
  .string()
  .regex(/^[tc]\d{1,4}:[a-z0-9.]+$/)
  .refine((id) => steps.includes(op(id)));
export const stageId = z.union([z.enum(steps), customId, nested]);
export const performers = { author: "Автор", reviewer: "Ревьюер", coordinator: "Координатор" };
// Leave room for the review instruction added to existing 8,000-character prompts.
export const promptLimit = 8400;
export const stageSchema = z
  .object({
    id: stageId,
    title: z.string().trim().min(1).max(100),
    role: z.enum(["author", "reviewer", "coordinator"]),
    prompt: z.string().trim().min(1).max(promptLimit),
    refresh: z.boolean(),
    requireApproval: z.boolean().optional(),
    trail: z.string().max(7000).optional(),
    // Only persisted pre-1.14 routes carry a counter.
    rounds: z.number().int().min(1).max(3).optional(),
  })
  .strict();
export type Stage = z.infer<typeof stageSchema>;
export const builtins = ["cycle", "task", "pyramid"] as const;
type Builtin = (typeof builtins)[number];
export const isBuiltin = (id: string): id is Builtin => builtins.some((key) => key === id);
export const cycleSlot = "x-main-cycle";
const pyramidSlot = "x-main-pyramid";
export const recipeSchema = z
  .object({
    id: z.union([customId, z.enum(builtins)]),
    name: z.string().trim().min(1).max(80),
    base: z.enum(["task", "cycle", "custom"]),
    stages: z.array(stageSchema).min(1).max(60),
  })
  .strict();
export type Recipe = z.infer<typeof recipeSchema>;
// Links live only in settings. Every running recipe contains executable stages.
const link = z
  .object({ id: customId, include: recipeSchema.shape.id, extra: z.string().trim().max(4000).optional() })
  .strict();
export const templateSchema = recipeSchema.extend({
  stages: z
    .array(z.union([link, stageSchema]))
    .min(1)
    .max(60),
});
export type Template = z.infer<typeof templateSchema>;
export type Item = Template["stages"][number];

// A mode cannot include itself or any mode that already uses it.
export function dependents(modes: Template[], id: string) {
  const blocked = new Set([id]);
  let size;
  do {
    size = blocked.size;
    for (const m of modes)
      if (m.stages.some((s) => "include" in s && blocked.has(s.include))) blocked.add(m.id);
  } while (size !== blocked.size);
  return blocked;
}

export function expand(mode: Template, modes: Template[]): Recipe {
  const stages: Stage[] = [];
  const used = new Set(mode.stages.map((s) => s.id));
  const reserved = new Set(mode.stages.map((s) => peer(s.id, "")));
  if (used.size !== mode.stages.length) throw Error("Повторяется идентификатор этапа.");
  const path = new Set([mode.id]);
  let serial = 0;
  function visit(target: Template, extra: string[], trail: string[], scope?: string) {
    const scopes = new Map<string, string>();
    if (scope !== undefined) scopes.set("", scope);
    for (const [index, s] of target.stages.entries()) {
      const crumb = target.name + " " + (index + 1) + "/" + target.stages.length;
      if ("include" in s) {
        const child = modes.find((m) => m.id === s.include);
        if (!child) throw Error(`В «${mode.name}» есть ссылка на удалённый режим.`);
        if (path.has(child.id)) throw Error(`Циклическая ссылка на «${child.name}» в «${mode.name}».`);
        path.add(child.id);
        // The primary cycle owns this task's approved implementation step. Extra
        // occurrences have their own IDs and never replace that approval boundary.
        const primary =
          (s.id === cycleSlot && target.base === "task" && child.base === "cycle") ||
          (s.id === pyramidSlot && target.base === "cycle" && child.id === "pyramid");
        visit(
          child,
          s.extra?.trim() ? [...extra, s.extra.trim()] : extra,
          [...trail, crumb],
          primary ? scopes.get("") : undefined,
        );
        path.delete(child.id);
        continue;
      }
      if (stages.length >= 60) throw Error(`В «${mode.name}» больше 60 этапов с учётом сценариев.`);
      if (target === mode) {
        stages.push(s);
        continue;
      }
      let id: string;
      if (isCustom(s.id) || (target.base === "custom" && s.id.startsWith("7.") && scope === undefined)) {
        do id = "x-included-" + ++serial;
        while (used.has(id));
      } else {
        const key = peer(s.id, "");
        if (!scopes.has(key)) {
          const prefix = taskStep(s.id, target.base) ? "t" : "c";
          let scope: string;
          do scope = prefix + ++serial + ":";
          while (reserved.has(scope));
          scopes.set(key, scope);
        }
        id = scopes.get(key)! + op(s.id);
      }
      const prompt = extra.length
        ? s.prompt + "\n\nДополнительные инструкции\n" + extra.join("\n")
        : s.prompt;
      if (prompt.length > promptLimit)
        throw Error(`Сократите инструкции для «${s.title}» до ${promptLimit} символов вместе с промптом.`);
      stages.push({ ...s, id, prompt, trail: [...trail, crumb].join(" › ") });
    }
  }
  visit(mode, [], [], "");
  return { ...mode, stages };
}

type Routed = {
  recipe?: { base: Recipe["base"]; stages: Pick<Stage, "id" | "title">[] };
  profile: { mode: "task" | "cycle" };
};
const builtinRole = (id: string) => (id === "accept" || id === "approval" ? "coordinator" : "author");
export const isCustom = (id: string) => id.startsWith("x-");
export function routeIds(r: Routed) {
  if (r.recipe && (r.recipe.base === "custom" || r.recipe.base === r.profile.mode))
    return r.recipe.stages.map((s) => s.id);
  return steps.slice(
    r.profile.mode === "task" ? 0 : steps.indexOf("0"),
    r.profile.mode === "task" ? -1 : steps.indexOf("9") + 1,
  );
}
export function stepLabel(r: Pick<Routed, "recipe">, id: string) {
  return r.recipe?.stages.find((s) => s.id === id)?.title ?? names[id] ?? id;
}
export function getStage(r: { step: string; recipe?: Recipe }) {
  return r.recipe?.stages.find((s) => s.id === r.step);
}
export function isReviewStage(r: { step: string; recipe?: Recipe }) {
  return r.recipe ? getStage(r)?.role === "reviewer" : r.step === "6";
}
export function canSkip(r: { step: string; kind: string; recipe?: Recipe }) {
  const stage = getStage(r);
  return (
    r.kind === "work" &&
    !!stage &&
    !stepContract(stage.id) &&
    (isCustom(stage.id) || stage.prompt !== (stage.role === "reviewer" ? oldReviewTask : tasks[op(stage.id)]))
  );
}
const oldReviewTask =
  "Независимо проверь актуальные изменения по критериям задачи. Обоснуй каждое замечание конкретным сценарием.";
// Only replace factory instructions. Keep custom prompts and inherited context.
export function queuedStage(stage: Stage): Stage {
  const id = op(stage.id);
  if (id === "plan" || id === "spec") return { ...stage, prompt: stage.prompt.replace(documentReview, "") };
  if (
    id === "6" &&
    stage.role === "author" &&
    (stage.prompt === tasks["6"] || stage.prompt.startsWith(tasks["6"] + "\n\nДополнительные инструкции\n"))
  )
    return { ...stage, role: "reviewer", prompt: stage.prompt.replace(tasks["6"]!, oldReviewTask) };
  return stage;
}

// Upgrade saved templates only. Never rewrite a running task's snapshot.
export function promptStage(stage: Stage): Stage {
  if (stage.role !== "reviewer" || (stage.id !== "6" && !stage.rounds)) return stage;
  const { rounds, ...rest } = stage;
  if (rounds === 1 && isCustom(stage.id)) return rest;
  const prompt =
    stage.id === "6" && stage.prompt === oldReviewTask && !rounds
      ? tasks["6"]!
      : `Поручи независимому ревьюеру в сабтреде проверку. Количество раундов — ${rounds ?? "2, после правок во втором ещё 1"}. После каждого раунда разбери замечания, исправь подтверждённые и перепроверь изменения. Задание ревьюеру:\n${stage.prompt}`;
  return { ...rest, role: "author", prompt };
}
export function authorStage(s: Stage): Stage {
  if (s.role !== "reviewer") return s;
  const { rounds, ...stage } = s;
  return {
    ...stage,
    role: "author",
    prompt:
      "Поручи независимое ревью в сабтреде. Разбери замечания и исправь подтверждённые. Задание ревьюеру:\n" +
      s.prompt,
  };
}
function builtinStage(id: string, refresh: Refresh[]): Stage {
  return {
    id,
    title: names[id],
    role: builtinRole(id),
    prompt: tasks[id]!,
    refresh: refresh.includes(refreshByStep[id]),
  };
}

// Flat fallback for tasks persisted before the plugin stored a recipe per run.
export function builtIn(mode: "task" | "cycle", refresh: Refresh[]): Recipe {
  return {
    id: mode,
    base: mode,
    name: mode === "task" ? "Task Pipeline" : "MR Cycle",
    stages: routeIds({ profile: { mode } }).map((id) => builtinStage(id, refresh)),
  };
}

export function builtinTemplate(id: Builtin, refresh: Refresh[]): Template {
  const section = (from: string, to: string) =>
    steps.slice(steps.indexOf(from), steps.indexOf(to) + 1).map((step) => builtinStage(step, refresh));
  switch (id) {
    case "task":
      return {
        id,
        base: id,
        name: "Task Pipeline",
        stages: [
          ...section("setup", "approval"),
          { id: cycleSlot, include: "cycle" },
          ...section("verify", "accept"),
        ],
      };
    case "cycle":
      return {
        id,
        base: id,
        name: "MR Cycle",
        stages: [...section("0", "6"), { id: pyramidSlot, include: "pyramid" }, ...section("8", "9")],
      };
    case "pyramid":
      return {
        id,
        base: "custom",
        name: "Пирамида тестирования",
        stages: section("7.1", "7.3"),
      };
  }
}

export const usesCheckout = (id: string) => ["setup", "research", "spec", "plan", "0"].includes(op(id));
export const needsApproval = (stage: Stage) => stage.requireApproval ?? op(stage.id) === "approval";
const contracts: Record<string, string> = {
  setup: "Окружение · Исполнитель возвращает путь рабочего дерева и базовую редакцию.",
  spec: "Спецификация · /brainstorming, путь к файлу и SHA-256.",
  plan: "План · /writing-plans по текущей спецификации, путь к файлу и SHA-256.",
  approval: "Решение относится к проверенной редакции плана.",
  "0": "При наличии согласованного плана исполнитель сверяет его редакцию перед работой.",
};
export const stepContract = (id: string) => contracts[op(id)];
export function copyAssignment(stage: Stage, id: string): Stage {
  const { title, role, refresh, prompt } = stage;
  return { id, title, role, refresh, prompt, requireApproval: needsApproval(stage) };
}
export const isTaskBoundary = (id: string) => usesCheckout(id) || op(id) === "approval";
export function validateRoute({ stages, base }: Recipe): void {
  const ids = stages.map((s) => s.id);
  if (new Set(ids).size !== ids.length) throw Error("Повторяется идентификатор этапа.");
  const scopes = new Set([""]);
  for (const s of stages) {
    if (s.role !== "reviewer" && s.rounds) throw Error("Раунды задаются только для ревьюера.");
    if (isCustom(s.id)) continue;
    const scope = peer(s.id, "");
    scopes.add(scope);
    const kind = scope ? (scope.startsWith("t") ? "task" : "cycle") : base;
    const step = op(s.id);
    if (kind === "custom" ? !step.startsWith("7.") : !routeIds({ profile: { mode: kind } }).includes(step))
      throw Error("Проверьте границы вложенного сценария.");
    if (isTaskBoundary(step) && s.role === "reviewer") throw Error("Выберите автора или координатора.");
  }
  for (const scope of scopes) {
    if (!(scope ? scope.startsWith("t") : base === "task")) continue;
    const [setup, research, spec, plan, approval] = ["setup", "research", "spec", "plan", "approval"].map(
      (k) => ids.indexOf(scope + k),
    );
    const inline = plan >= 0 && needsApproval(stages[plan]);
    const boundary = approval < 0 ? plan : approval;
    if (
      spec < 0 ||
      plan <= spec ||
      setup > spec ||
      research > spec ||
      (approval >= 0 && approval <= plan) ||
      (!inline && (approval < 0 || !needsApproval(stages[approval])))
    )
      throw Error(
        "Для встроенного Task Pipeline после спецификации нужен план. Включите согласование на плане или отдельным шагом после него.",
      );
    if (["setup", "research", "spec", "plan"].includes(op(ids[boundary + 1] ?? "")))
      throw Error("Начните следующую задачу после завершения согласованного сценария.");
    const implementation = ids.indexOf(scope + "0");
    if (implementation > boundary && ids.slice(boundary + 1, implementation).some((id) => op(id) === "plan"))
      throw Error("Другой план подменит согласованную редакцию. Перенесите вложенный сценарий.");
    // A task may contain other tasks only outside its document/approval boundary.
    const start = Math.min(...[setup, research, spec].filter((i) => i >= 0));
    if (
      ids.some((id, i) => {
        if (i >= boundary || isCustom(id)) return false;
        if (peer(id, "") !== scope) return i >= start;
        return !["setup", "research", "spec", "plan"].includes(op(id));
      })
    )
      throw Error("Проверьте границы вложенного сценария. Реализация возможна после согласования плана.");
  }
}
