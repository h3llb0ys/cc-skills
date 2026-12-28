import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { createFields, patch, question, record, type Link, type Question, type SavedLink } from "./model";

type Row = { id: string; project_id: string; revision: number; data: string; related: string };
type Data = z.infer<typeof record>;

function conflict(): never {
  throw new Error("Конфликт версий. Перечитайте вопрос перед изменением.");
}

function sameLink(a: SavedLink, b: Link) {
  if (b.kind === "question" || a.threadId !== b.threadId) return false;
  return a.kind === "thread" ? b.kind === "thread" && a.role === b.role
    : b.kind === "report" && a.path === b.path;
}

export function createStore(bb: BbPluginApi, now = Date.now) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE questions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
      revision INTEGER NOT NULL, data TEXT NOT NULL)`,
    "CREATE INDEX by_project ON questions(project_id)",
    `CREATE TABLE edges (a TEXT NOT NULL REFERENCES questions(id), b TEXT NOT NULL REFERENCES questions(id),
      PRIMARY KEY(a,b), CHECK (a < b))`,
    "CREATE INDEX reverse_edges ON edges(b)",
  ]);

  // Read each record and both directions of its edges in one SQLite snapshot.
  const select = `SELECT q.*, (SELECT json_group_array(neighbor) FROM (
    SELECT b AS neighbor FROM edges WHERE a=q.id UNION ALL SELECT a FROM edges WHERE b=q.id
  )) AS related FROM questions q`;
  const byId = db.prepare<[string, string], Row>(select + " WHERE project_id=? AND id=?");
  const byProject = db.prepare<[string], Row>(select + " WHERE project_id=?");
  const allQuestions = db.prepare<[], Row>(select);
  function decode({ data, id, project_id, revision, related }: Row) {
    return question.parse({ ...JSON.parse(data), id, projectId: project_id, revision, relatedIds: JSON.parse(related) });
  }
  function get(projectId: string, id: string, expected?: number) {
    const row = byId.get(projectId, id);
    if (!row) throw new Error("Вопрос не найден в этом проекте.");
    if (expected !== undefined && row.revision !== expected) conflict();
    return decode(row);
  }
  function save(q: Question, changes: Partial<Data>) {
    const { id, projectId, revision, relatedIds, ...data } = q;
    const updated = record.parse({ ...data, ...changes, updatedAt: now() });
    const result = db.prepare(`UPDATE questions SET data=?, revision=revision+1
      WHERE id=? AND project_id=? AND revision=?`).run(JSON.stringify(updated), id, projectId, revision);
    if (result.changes !== 1) conflict();
    return get(projectId, id);
  }

  return {
    get,
    list(projectId?: string) {
      const rows = projectId === undefined ? allQuestions.all() : byProject.all(projectId);
      return rows.map(decode).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    create(projectId: string, source: { threadId: string; title: string },
           input: z.infer<typeof createFields>, messageSeq?: number) {
      const id = randomUUID();
      const time = now();
      const data = record.parse({
        summary: "", next: "", task: null, status: "idea", ...createFields.parse(input),
        updatedAt: time, statusChangedAt: time, decision: { threadId: source.threadId, messageSeq },
        links: [{ kind: "thread", role: "source", ...source }],
      });
      db.prepare("INSERT INTO questions VALUES (?, ?, 1, ?)").run(id, projectId, JSON.stringify(data));
      return get(projectId, id);
    },
    update(projectId: string, id: string, expected: number, input: z.infer<typeof patch>, decision: Data["decision"]) {
      const q = get(projectId, id, expected);
      const changes = patch.parse(input);
      if (Object.entries(changes).every(([k, v]) => q[k as keyof typeof changes] === v)) return q;
      return changes.status && changes.status !== q.status
        ? save(q, { ...changes, decision, statusChangedAt: now() })
        : save(q, changes);
    },
    link: db.transaction((projectId: string, id: string, expected: number, target: Link | SavedLink, remove = false) => {
      const q = get(projectId, id, expected);
      if (target.kind === "question") {
        if (target.questionId === id) throw new Error("Нельзя связать вопрос с самим собой.");
        const other = get(projectId, target.questionId);
        const sql = remove ? "DELETE FROM edges WHERE a=? AND b=?" : "INSERT INTO edges VALUES (?, ?) ON CONFLICT(a,b) DO NOTHING";
        if (!db.prepare(sql).run(...[id, other.id].sort()).changes) return q;
        save(other, {});
        return save(q, {});
      }
      const links = q.links.filter(l => !sameLink(l, target));
      if (remove) return links.length === q.links.length ? q : save(q, { links });
      if (links.length < q.links.length) return q;
      if (!("title" in target || "environmentId" in target)) throw new Error("Нужны данные треда.");
      return save(q, { links: [...links, target] });
    }).immediate,
  };
}
