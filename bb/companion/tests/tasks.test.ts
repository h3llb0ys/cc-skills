import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTasks } from "../tasks";

function registry(t: TestContext, text: string) {
  const root = mkdtempSync(join(tmpdir(), "companion-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path: string, value: string) => {
    const file = join(root, "Work", path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, value);
  };
  put("TASKS.md", text);
  return { root, put };
}

test("both projects, nested work and the last legacy entry survive a read", async t => {
  const { root, put } = registry(
    t,
    `## api
- [A-1](api/A-1/TASK.md) — Фильтр
  Этап: Ревью
  Дальше: Проверить [MR !5](https://git.example/group/api/-/merge_requests/5)
  Обновлено: 2026-12-15
  - [A-2](api/A-2/) — Тест
## web
- [B-2](web/B-2/) — Готов код
  с учётом [A-2](api/A-2/). Следующий шаг — собрать.`,
  );
  put("api/A-1/TASK.md", "Связанный MR https://git.example/group/api/-/merge_requests/7");
  put("api/A-2/README.md", "Тест");
  put("web/B-2/CURRENT_STATE.md", "# B-2 — Сборка\nТред: thr_abc");
  const rows = await readTasks(root, "scope");
  assert.deepEqual(
    rows.map(r => [r.id, r.parent, r.title, r.next, r.updated, r.problem]),
    [
      ["api/A-1", "", "Фильтр", "Проверить MR !5", "2026-12-15", ""],
      ["api/A-2", "api/A-1", "Тест", "", "", ""],
      ["web/B-2", "", "Сборка", "собрать.", "", ""],
    ],
  );
  assert.deepEqual(rows[0].links, ["https://git.example/group/api/-/merge_requests/5"]);
  assert.deepEqual(rows[2].suggestions, ["thr_abc"]);
  put("api/A-1/TASK.md", "Другой текст");
  const fresh = await readTasks(root, "scope");
  assert.notEqual(fresh[0].version, rows[0].version);
  assert.equal(fresh[1].version, rows[1].version);
});

test("duplicate keys, path mismatch and symlinks are isolated", async t => {
  const { root, put } = registry(
    t,
    `## api
- [A](api/A/)
- [A](api/A/)
- [B](api/../B/)
- [C](api/C/)
- [D](api/D/)
- [E](api/E/)`,
  );
  put("api/A/TASK.md", "A");
  put("api/D/TASK.md", "D");
  symlinkSync(tmpdir(), join(root, "Work/api/C"));
  const rows = await readTasks(root, "s");
  assert.deepEqual(
    rows.map(r => [r.id, !!r.problem]),
    [
      ["api/A", true],
      ["api/B", true],
      ["api/C", true],
      ["api/D", false],
      ["api/E", true],
    ],
  );
});

test("a nested dependency and completed checklist do not create children, unclear active children block closure", async t => {
  const { root, put } = registry(
    t,
    `## api
- [A](api/A/)
  - [x] [B](api/B/)
  - [Связанный MR](https://git.example/group/api/-/merge_requests/6)
- [C](api/C/)
  - [ ] Открытая подзадача D`,
  );
  put("api/A/TASK.md", "# A");
  put("api/C/TASK.md", "# C");
  const rows = await readTasks(root, "s");
  assert.deepEqual(
    rows.map(t => t.key),
    ["A", "C"],
  );
  assert.equal(rows[0].problem, "");
  assert.ok(rows[1].problem);
});

test("reject a symlinked Work registry before reading its target", async t => {
  const { root } = registry(t, "## api");
  rmSync(join(root, "Work/TASKS.md"));
  symlinkSync(join(root, "outside.md"), join(root, "Work/TASKS.md"));
  writeFileSync(join(root, "outside.md"), "## outside");
  await assert.rejects(readTasks(root, "s"), /Недопустимый путь/);
});

test("links are part of the task version, legacy next step ends at the next line", async t => {
  const entry = (mr: number) => `## api
- [A](api/A/) — Заголовок
  Следующий шаг — подготовить тесты.
  - [MR](https://git.example/group/api/-/merge_requests/${mr})
  Ссылка https://jira.example/browse/A-1.`;
  const { root, put } = registry(t, entry(1));
  put("api/A/TASK.md", "Закрыта в Companion: 2026-12-15 — пример");
  const [before] = await readTasks(root, "s");
  put("TASKS.md", entry(2));
  const [after] = await readTasks(root, "s");
  assert.notEqual(before.version, after.version);
  assert.deepEqual(after.links, [
    "https://git.example/group/api/-/merge_requests/2",
    "https://jira.example/browse/A-1",
  ]);
  assert.equal(after.next, "подготовить тесты.");
  assert.equal(after.problem, "");
});

test("thread references from the registry and task document are deduplicated", async t => {
  const { root, put } = registry(t, "## api\n- [A-1](api/A-1/) — @thread:thr_first");
  put("api/A-1/TASK.md", "Тред: thr_first\nThread: thr_second\nExample: thr_unrelated");
  const [task] = await readTasks(root, "scope");
  assert.deepEqual(task.suggestions, ["thr_first", "thr_second"]);
});
