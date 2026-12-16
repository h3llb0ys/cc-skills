import { createHash } from "node:crypto";
import { readFile, lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { segment, type Task } from "../shared-ui/tasks/task-contract";

export const closedMarker = /^Закрыта в Companion: \d{4}-\d\d-\d\d[ \t]*\r?$/m;
export const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const names = ["CURRENT_STATE.md", "TASK.md", "README.md", "NOTES.md", "REVIEW.md"];

async function regular(path: string, dir = false) {
  const stat = await lstat(path).catch(e => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!stat) return false;
  if (dir ? !stat.isDirectory() : !stat.isFile()) throw Error("Недопустимый путь в Work");
  return true;
}

export async function projects(root: string) {
  const work = join(root, "Work");
  if (!(await regular(work, true))) return [];
  return (await readdir(work, { withFileTypes: true }))
    .filter(e => e.isDirectory() && segment.test(e.name))
    .map(e => e.name).sort();
}

export async function document(root: string, id: string, preferred = "") {
  const parts = id.split("/");
  if (parts.length !== 2 || !parts.every(p => segment.test(p))) throw Error("Неверный ключ задачи");
  let dir = root;
  for (const part of ["Work", ...parts]) {
    dir = join(dir, part);
    if (!(await regular(dir, true))) throw Error("Нет каталога задачи");
  }
  const docs: string[] = [];
  for (const name of names) if (await regular(join(dir, name))) docs.push(name);
  if (preferred && !docs.includes(preferred)) throw Error("Не найден документ по ссылке");
  const candidates = docs.filter(name => name !== "REVIEW.md");
  const file = docs.includes(names[0]) ? names[0] : preferred || (candidates.length === 1 && candidates[0]);
  if (!file) throw Error(candidates.length ? "Уточни ссылку на документ" : "Нет документа задачи");
  const body = await readFile(join(dir, file), "utf8");
  return { docs, file, body };
}

type Entry = {
  project: string;
  key: string;
  href: string;
  indent: number;
  parent: string;
  raw: string;
  block: string;
  problem: string;
};
export function entries(text: string) {
  let project = "";
  const result: Entry[] = [],
    stack: Entry[] = [];
  let fence = "";
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) {
      fence = marker;
      continue;
    }
    if (fence) {
      if (marker?.startsWith(fence)) fence = "";
      continue;
    }
    if (/^#{1,2}\s/.test(line)) {
      project = /^##\s+(.+)/.exec(line)?.[1].trim() ?? "";
      stack.length = 0;
      continue;
    }
    const match = /^(\s*)[-*+]\s+(?:\[ \]\s+)?\[([^\]]+)\]\(([^)]+)\)(.*)$/.exec(line);
    if (match && project && !/^https?:\/\//i.test(match[3])) {
      const [, pad, key, href, rest] = match;
      const indent = pad.replaceAll("\t", "    ").length;
      while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
      const parent = stack.at(-1);
      const entry = {
        project,
        key,
        href,
        indent,
        parent: parent ? project + "/" + parent.key : "",
        raw: rest.trim().replace(/^[-—–]\s*/, ""),
        block: "",
        problem: indent && !parent ? "Нет родителя" : "",
      };
      result.push(entry);
      stack.push(entry);
    } else if (stack.length) {
      if (/^\s*[-*+]\s+\[[xX]\]/.test(line)) continue;
      if (/^\s*[-*+]\s+\[ \]/.test(line)) stack.at(-1)!.problem = "Уточни открытые подзадачи";
      stack.at(-1)!.raw += "\n" + line.trim();
    }
    for (const entry of stack) entry.block += line + "\n";
  }
  return result;
}

const plain = (s: string) =>
  s
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replaceAll("`", "")
    .trim();
async function describe(root: string, scope: string, entry: Entry): Promise<Task> {
  const { project, key, parent, href, block } = entry;
  const id = project + "/" + key;
  const summary = entry.raw.trim();
  const field = (name: string) => plain(new RegExp("^" + name + ": *(.*)$", "m").exec(summary)?.[1] ?? "");
  const stage = field("Этап"),
    updated = field("Обновлено");
  const next = field("Дальше") || plain(/Следующий шаг[ \t]*[-—–:][ \t]*(.+)/i.exec(summary)?.[1] ?? "");
  const first = plain(summary.split("\n")[0]).split(/\.\s/)[0];
  const row: Task = {
    id,
    project,
    key,
    parent,
    summary,
    next,
    stage,
    updated,
    title: key,
    links: [],
    suggestions: [],
    docs: [],
    file: "",
    version: "",
    documentHash: "",
    problem: entry.problem,
  };
  try {
    const path = href.replace(/^\.\//, "").replace(/\/$/, "");
    if (path !== id && !names.some(n => path === id + "/" + n)) throw Error("Путь не соответствует задаче");
    const { docs, file, body } = await document(root, id, path.slice(id.length + 1));
    const header = plain(/^#\s+(.+)$/m.exec(body)?.[1] ?? "");
    const title = header.startsWith(key) ? header.slice(key.length).replace(/^\s*[-—–.:]?\s*/, "") : header;
    row.title =
      first &&
      first.length <= 90 &&
      !/^(Этап|Дальше|Обновлено):/.test(first) &&
      (stage || updated || (!summary.includes("\n") && /^[\p{Lu}\d]/u.test(first)))
        ? first
        : title || key;
    row.docs = docs;
    row.file = file;
    row.suggestions = [
      ...new Set(
        (summary + "\n" + body)
          .split("\n")
          .filter(line => /тред|thread/i.test(line))
          .flatMap(line => line.match(/\bthr_[a-z\d_]+\b/g) ?? []),
      ),
    ];
    row.links = [
      ...new Set((summary.match(/https:\/\/[^\s<>()"`\]]+/g) ?? []).map(url => url.replace(/[.,;:!?]+$/, ""))),
    ].filter(href => {
      try {
        const u = new URL(href);
        return !u.username && !u.password;
      } catch {
        return false;
      }
    });
    row.version = digest(scope, id, parent, block, file, body);
    row.documentHash = createHash("sha256").update(body).digest("hex");
    if (closedMarker.test(body)) row.problem = "Документ уже закрыт";
  } catch (e) {
    row.problem = e instanceof Error && !("code" in e) ? e.message : "Документ недоступен";
  }
  return row;
}

export async function readTasks(root: string, scope: string) {
  await regular(join(root, "Work"), true);
  const path = join(root, "Work", "TASKS.md");
  await regular(path);
  const rows = await Promise.all(entries(await readFile(path, "utf8")).map(entry => describe(root, scope, entry)));
  const seen = new Map<string, Task>();
  for (const row of rows) {
    const prior = seen.get(row.id);
    if (prior) prior.problem = "Повтор задачи в реестре";
    else seen.set(row.id, row);
  }
  return Array.from(seen.values());
}
