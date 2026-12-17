import { requiresPlan, type Run } from "./pipeline";
import { getStage, op, isCustom } from "./routes";
export const registerWork = [
  "До переключения рабочего дерева зарегистрируй начало задачи в каноническом Companion по rules/permissions.md, rules/memory.md, rules/git.md и Work/AGENTS.md. Явный запрет пользователя на запись или commit имеет приоритет. При запрете записи не меняй Work.",
  "Сначала проверь корень репозитория, main, HEAD, индекс, изменения Work/TASKS.md и все файлы каталога задачи, включая новые. Сверь проект и ключ. Обнови или создай одну запись и нужные документы Work/{project}/{key}/ с AGENTS.md, текущим этапом и следующим шагом. Не меняй файлы только ради коммита.",
  "Только для этой регистрации разрешён локальный commit в main Companion. Реестр и относящиеся к задаче документы сохраняй вместе. Не включай чужие правки, планы и спеки. Не переключай ветку. При занятом индексе, конфликте или другой ветке пропусти commit и укажи причину.",
  "Через scripts/companion_git.py сделай snapshot с явными --path в новый файл вне репозитория, затем bash scripts/verify-companion.sh --work и только при успехе commit проверенного снимка с заголовком «{key}: описание». Не обходи helper. При изменении снимка перепроверь diff. Сверь состав, полное сообщение и статус.",
  "При повторе сначала сверь историю main и файлы. Если регистрация уже сохранена, используй её SHA без нового коммита. Верни полный SHA в workCommit и проверки с путями в proof. Если commit запрещён или небезопасен, вместо workCommit передай причину в workSkip. Продолжай независимую работу.",
].join("\n");

export function documentInstructions(r: Run): string {
  const doc = r.pending?.document;
  if (!doc) return "";
  const plan = doc.skill === "writing-plans";
  return [
    `Для /${doc.skill} прочти именно ${r.pending!.skillFile} и примени его для текущей роли. В skillFile укажи этот полный путь. Если файл недоступен, верни blocked.`,
    r.direct
      ? ""
      : "Применяй требования скила к этому документу в рамках поручения. Не переходи к другим этапам, не запускай агентов, не делай коммиты.",
    plan
      ? `Исходная спецификация ${doc.spec.path} = ${doc.spec.revision}. До и после работы сверь SHA-256 файла, при расхождении верни stale. В specRevision передай фактический хэш. Спецификацию не меняй.`
      : "",
    r.kind === "review"
      ? "Независимо проверь соответствие документа скилу. При пропусках верни changes с конкретными замечаниями."
      : "Следуй структуре и процессу скила. После правок повторно сверь документ с ним.",
    plan
      ? "В proof покажи связь требований спеки с задачами плана, точными путями файлов, командами проверок и ожидаемыми результатами."
      : "В proof укажи, где разобраны выбор решения, потоки данных, ошибки и проверки. Для открытых решений сравни альтернативы.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function delegation(r: Run) {
  if (r.direct)
    return "Делегируй только порученное ревью. Ревьюеру только чтение, без token. Недоступно — blocked.";
  if (r.kind !== "work" || (op(r.step) !== "6" && !isCustom(r.step)) || getStage(r)?.role !== "author")
    return "Не делегируй самостоятельно.";
  return `Ревью в сабтреде только по явному поручению и в рамках разрешений. Модель и раунды по промпту, по умолчанию ${JSON.stringify(r.profile.reviewer)}. Ревьюеру только чтение, без token. Если ревью недоступно, верни blocked.`;
}

export function implementationInputs(r: Run) {
  const spec = r.pending?.implementationSpec;
  if (!requiresPlan(r)) return "";
  return [
    r.plan && `План ${r.plan.path} = ${r.plan.revision}, верни planRevision.`,
    spec && `Спецификация ${spec.path} = ${spec.revision}, верни specRevision.`,
    (r.plan || spec) && "До любых правок сверь SHA-256. При несовпадении верни stale.",
  ]
    .filter(Boolean)
    .join("\n");
}
