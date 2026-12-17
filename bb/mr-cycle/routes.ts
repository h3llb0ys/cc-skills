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
export const tasks: Partial<Record<Step, string>> = {
  setup:
    "Проверь привязку задачи и каноническую рабочую память. Найди рабочее дерево автора либо создай штатным helper от согласованной базы (для Companion по умолчанию свежий origin/main) при наличии разрешения. Проверь ветку, базу, статус, переключи тред. Продолжи это поручение с тем же token после переключения и только тогда верни абсолютный workspace и baseline с SHA. Не удаляй существующие правки.",
  research:
    "Проверь постановку и зависимости. Найди работающие аналоги, проследи реализацию до хранилища. Раздели остаток работы, риски, блокеры разработки и условия приёмки. Не меняй код.",
  spec: "Подготовь или актуализируй русскую спецификацию в docs/plans сервиса. Сверь контракты, принятые решения, критерии и открытые вопросы. Не переспрашивай согласованное. План будет отдельным поручением.",
  plan: "По указанной спецификации и фактическому коду подготовь простой русский план в docs/plans сервиса. Дай ссылку на спецификацию и свяжи критерии с шагами и проверками. Реализацию не начинай.",
  "0": "Реализуй согласованный объём по документам. Сверь аналоги и добавь необходимые тесты.",
  "1": "Проведи ревью всего текущего diff, воспроизведи и исправь подтверждённые ошибки, проверь границы и контракты.",
  "2": "Упрости и сократи код. Убери дублирование и лишние проверки, переиспользуй подходящие компоненты. Сохрани поведение.",
  "3": "Сопоставь типы результата, владение логикой, стиль кода и тестов с ближайшими реализациями того же слоя. Исправь расхождения.",
  "4": "Проверь интеграционные сценарии. Для нового теста укажи пропускаемую нижним уровнем регрессию. Проверь реальный запуск и выборку CI.",
  "5": "Заново проверь весь diff и исправь подтверждённые замечания.",
  "6": "Проведи до трёх раундов независимого ревью всего diff в отдельном сабтреде. Для каждого раунда передай актуальную редакцию и критерии без подсказки вывода. Проверь замечания, исправь подтверждённые и повтори затронутые проверки. Если существенных замечаний нет, закончи раньше. В отчёте укажи число проходов, исправления и что осталось непроверенным.",
  "7.1": "Проверь пирамиду тестирования снизу. Добавь недостающие проверки ошибок, граничных условий и веток на самом дешёвом подходящем уровне.",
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
export const stageId = z.union([z.enum(steps), customId]);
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
    // Only persisted pre-1.14 routes carry a counter.
    rounds: z.number().int().min(1).max(3).optional(),
  })
  .strict();
export type Stage = z.infer<typeof stageSchema>;
export const recipeSchema = z
  .object({
    id: z.union([customId, z.enum(["task", "cycle"])]),
    name: z.string().trim().min(1).max(80),
    base: z.enum(["task", "cycle", "custom"]),
    stages: z.array(stageSchema).min(1).max(60),
  })
  .strict();
export type Recipe = z.infer<typeof recipeSchema>;
type Routed = {
  recipe?: { base: Recipe["base"]; stages: Pick<Stage, "id" | "title">[] };
  profile: { mode: "task" | "cycle" };
};
const builtinRole = (id: string) => (id === "accept" || id === "approval" ? "coordinator" : "author");
export const isCustom = (id: string) => id.startsWith("x-");
export const isFixed = (id: string) => !isCustom(id) && !/^([1-6]|7\.[123]|8)$/.test(id);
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
    !isFixed(stage.id) &&
    (isCustom(stage.id) || stage.prompt !== (stage.role === "reviewer" ? oldReviewTask : tasks[stage.id]))
  );
}
const oldReviewTask =
  "Независимо проверь актуальные изменения по критериям задачи. Обоснуй каждое замечание конкретным сценарием.";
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
export function builtIn(mode: "task" | "cycle", refresh: Refresh[]): Recipe {
  return {
    id: mode,
    base: mode,
    name: mode === "task" ? "Task Pipeline" : "MR Cycle",
    stages: routeIds({ profile: { mode } }).map((id) => ({
      id,
      title: names[id],
      role: builtinRole(id),
      prompt: id === "approval" ? "Дождаться согласования проверенной редакции плана." : tasks[id]!,
      refresh: refresh.includes(refreshByStep[id]),
    })),
  };
}

export function validateRoute(recipe: Recipe) {
  const { stages, base } = recipe;
  const ids = stages.map((s) => s.id);
  if (new Set(ids).size !== ids.length) throw Error("Повторяется идентификатор этапа.");
  for (const s of stages) {
    const legacy = s.id === "6" && s.role === "reviewer";
    if (
      !isCustom(s.id) &&
      (base === "custom" || s.id === "done" || (!legacy && s.role !== builtinRole(s.id)))
    )
      throw Error("Для встроенного этапа сохраните исходную роль.");
    if (s.role !== "reviewer" && s.rounds) throw Error("Раунды задаются только для ревьюера.");
  }
  if (base === "custom") return;
  const original = routeIds({ profile: { mode: base } });
  const prefix = original.slice(0, original.indexOf("0") + 1);
  const suffix = original.slice(original.indexOf("9"));
  if (
    !prefix.every((id, i) => ids[i] === id) ||
    !suffix.every((id, i) => ids[ids.length - suffix.length + i] === id) ||
    ids.some((id) => !isCustom(id) && !original.includes(id))
  )
    throw Error(
      "Сохраните начало и завершение встроенного режима. Добавляйте этапы между реализацией и отчётом.",
    );
}
