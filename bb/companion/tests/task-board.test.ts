import { test } from "node:test";
import assert from "node:assert/strict";
import { unite, type Feed } from "../../shared-ui/tasks/board-feed";
import { pipelineRun } from "../../shared-ui/tasks/task-integrations";
import {
  activity,

  taskSections,
  closeTarget,
  indexThreads,
  badges,
  resolveThreads,
  resolveMrs,
  mrUrl,
  soloRoots,
  ownership,
} from "../../shared-ui/tasks/task-board-model";

const mr = { hostname: "git.example", project: "g/api", iid: 1, state: "merged", pipeline: "passed", stale: false };
const threads = [
  { id: "root", displayTitle: "Root", status: "active" },
  { id: "other", displayTitle: "Other", status: "idle" },
  { id: "child", displayTitle: "Child", parentThreadId: "root", status: "idle" },
  { id: "leaf", displayTitle: "Leaf", parentThreadId: "child", status: "active", hasPendingInteraction: true },
];
const tree = indexThreads(threads);

test("a nested interaction wins, an idle approval remains when it clears", () => {
  const all = tree(["root"]);
  assert.deepEqual(
    all.map(t => t.id),
    ["root", "child", "leaf"],
  );
  const run = { step: "approval", coordinator: "child", author: "root" };
  assert.equal(activity(all, run).primary, "leaf");
  const clear = all.map(t => ({ ...t, hasPendingInteraction: false }));
  assert.equal(activity(clear, run).primary, "child");
  assert.equal(activity(clear, run).reason, "Согласовать план");
  assert.equal(activity(clear).reason, "");
  assert.equal(activity(clear).running, true);
});

test("deduplicate exact addresses, respect group priority and reject unrelated links", () => {
  const mr = "https://git.example/group/api/-/merge_requests/1",
    jira = "https://example.org/browse/A-1";
  const links = [mr, jira, mr, "https://example.org/browse/A-2", "javascript:alert(1)"];
  assert.deepEqual(
    badges("A-1", links, [], [], false).map(b => b.url),
    [jira, mr],
  );
  assert.deepEqual(
    badges("A-1", links, [], [], true).map(b => b.url),
    [mr, jira],
  );
  assert.deepEqual(
    badges("A-1", [...links, mr + "2"], [], [], true).map(b => b.url),
    [mr, jira, mr + "2"],
  );
});

test("Jira fallback is instance-specific, a shared issue key never crosses instances", () => {
  const appearance = { instance: "https://jira.example" };
  const wrong = {
    key: "DEV-1",
    url: "https://other.example/browse/DEV-1",
    workflowStatus: { id: "done", name: "Done", category: "completed" },
  };
  const link = badges("DEV-1", [], [wrong], [], false, appearance);
  assert.deepEqual(
    link.map(b => b.url),
    ["https://jira.example/browse/DEV-1"],
  );
  assert.ok(!link[0].done);
  assert.deepEqual(badges("local", [], [], [], false, appearance), []);
  assert.equal(badges("DEV-1", [], [{ ...wrong, url: link[0].url }], [], false, appearance)[0].done, true);
});

test("focus excludes pinned subtrees and keeps the group of an unpinned parent", () => {
  const items = [
    ...threads,
    { id: "p", displayTitle: "Pinned", status: "idle", isPinned: true },
    { id: "q", displayTitle: "Q", status: "idle", parentThreadId: "p" },
  ];
  assert.deepEqual(soloRoots(["leaf", "p", "q", "missing"], items), [{ id: "leaf", root: threads[0] }]);
});
test("shared pipeline participants require explicit links, including implicit authors", () => {
  assert.equal(
    ownership([
      ["author", "author"],
      ["coordinator", "author"],
    ]).get("author"),
    2,
  );
  assert.equal(mrUrl({ ...mr, hostname: "other@git.example" }), "");
  assert.equal(mrUrl({ ...mr, project: "g/../repo" }), "");
});

test("executor transitions keep a task out of the idle group", () => {
  for (const status of ["starting", "pending", "stopping", "active"]) {
    assert.equal(activity([{ ...threads[0], status }]).running, true, status);
  }
  assert.equal(activity([{ ...threads[0], status: "idle" }]).running, false);
});

test("an unbound row matches an exact MR URL only, even when the thread has other MRs", () => {
  const other = { ...mr, project: "g/other" };
  const snapshot = { owner: { links: [other, mr] }, unrelated: { links: [{ ...mr, hostname: "other.example" }] } };
  const result = resolveMrs([], [mrUrl(mr) + "/?x=1"], new Map(), snapshot);
  assert.deepEqual(result.mrs, [mr]);
  assert.deepEqual(result.threads, ["owner"]);
  assert.equal(result.known, true);
  assert.equal(resolveMrs([], [mrUrl(mr)], new Map(), {}).known, false);
  assert.equal(resolveMrs(["owner"], [], new Map([["owner", 2]]), snapshot).known, false);
  assert.deepEqual(resolveMrs([], [], new Map(), snapshot).mrs, []);
});

test("MR and Jira badges show live states and preserve project colors", () => {
  const issue = {
    key: "DEV-1",
    url: "https://jira.example/browse/DEV-1",
    workflowStatus: { id: "42", name: "Ready To Test", category: "indeterminate" },
  };
  const [jira, merge] = badges(issue.key, [], [issue], [mr], false, {
    instance: "https://jira.example",
    statusColors: { "42": "#B6F2CC" },
  });
  assert.equal(jira.status, "Ready To Test");
  assert.equal(jira.color, "#B6F2CC");
  assert.equal(merge.status, "Merged");
  assert.match(merge.hint, /passed/i);
  assert.equal(
    badges(
      issue.key,
      [],
      [{ ...issue, stale: true, workflowStatus: { ...issue.workflowStatus, category: "done" } }],
      [],
      false,
    )[0].done,
    false,
  );
});

test("conflicting snapshots and missing thread data cannot recommend closure", () => {
  const conflict = resolveMrs([], [mrUrl(mr)], new Map(), {
    a: { links: [mr] },
    b: { links: [{ ...mr, state: "opened" }] },
  });
  assert.equal(conflict.known, false);
  assert.equal(resolveMrs(["gone"], [], new Map(), {}).known, false);
  const resolved = resolveMrs([], [mrUrl(mr)], new Map(), {
    a: { links: [{ ...mr, stale: true, state: "opened" }] },
    b: { links: [mr] },
  });
  assert.deepEqual(resolved.mrs, [mr]);
});

test("thread matching uses the strongest source and keeps all matches at that priority", () => {
  const task = { key: "DEV-1", links: [mrUrl(mr)], suggestions: ["doc"] };
  const candidates = ["title", "mr", "jira", "jira2", "doc", "manual"].map(id => ({
    id,
    displayTitle: id === "title" ? "Аудит dev-1 · API" : id,
    status: "idle",
  }));
  const options = { manual: ["manual"], jira: ["jira", "jira2"], snapshots: { mr: { links: [mr] } } };
  assert.deepEqual(resolveThreads(task, candidates, options).roots, ["manual", "doc"]);
  const noDoc = { ...task, suggestions: [] };
  assert.deepEqual(resolveThreads(noDoc, candidates, options).roots, ["manual", "jira", "jira2"]);
  assert.deepEqual(resolveThreads(noDoc, candidates, { ...options, jira: [] }).roots, ["manual", "mr"]);
  assert.deepEqual(resolveThreads(noDoc, candidates, {}).roots, ["title"]);
  assert.deepEqual(
    resolveThreads(noDoc, candidates, { snapshots: { mr: { links: [{ ...mr, project: "other/api" }] } } }).roots,
    ["title"],
  );
});

test("hidden, archived, account and partial title matches cannot become automatic roots", () => {
  const task = { key: "DEV-1", links: [], suggestions: ["hidden", "archived", "account", "unknown"] };
  const candidates = ["hidden", "archived", "account", "other"].map(id => ({
    id,
    displayTitle: id === "other" ? "DEV-10 XDEV-1 DEV-1a" : "DEV-1",
    isArchived: id === "archived",
    isHidden: id === "hidden",
    status: "idle",
  }));
  assert.deepEqual(resolveThreads(task, candidates, { account: "account" }).roots, []);
});

test("detached roots are not recovered by weaker signals or as children", () => {
  const task = { key: "DEV-1", links: [], suggestions: ["child"] };
  const match = resolveThreads(task, threads, { jira: ["root"], detached: ["child"] });
  assert.deepEqual(match.roots, []);
  assert.deepEqual(
    tree(["root"], ["child"]).map(t => t.id),
    ["root"],
  );
  assert.deepEqual(
    tree(["root"]).map(t => t.id),
    ["root", "child", "leaf"],
  );
});

test("a repeated task key needs more than a Jira badge or title", () => {
  const task = { key: "DEV-1", links: [], suggestions: [] };
  const items = [{ id: "t", displayTitle: task.key, status: "idle" }];
  const options = { jira: ["t"], uniqueKey: false };
  assert.deepEqual(resolveThreads(task, items, options).roots, []);
  assert.deepEqual(resolveThreads({ ...task, suggestions: ["t"] }, items, options).roots, ["t"]);
});

test("matching by URL does not assign other merge requests in the same thread", () => {
  const task = { key: "DEV-1", links: [mrUrl(mr)], suggestions: [] };
  const snapshots = { root: { links: [mr, { ...mr, iid: 2 }] } };
  const { roots, source } = resolveThreads(task, threads, { snapshots });
  assert.equal(source.get("root"), "MR");
  const result = resolveMrs(roots, task.links, ownership([roots]), snapshots, source);
  assert.deepEqual(result.mrs, [mr]);
  assert.equal(result.known, false);
});

test("disabled GitLab only permits Jira-only rows, missing snapshots still block recommendations", () => {
  const owners = new Map([["t", 1]]);
  assert.equal(resolveMrs(["t"], [], owners, null).known, true);
  assert.equal(resolveMrs(["t"], [mrUrl(mr)], owners, null).known, false);
  assert.equal(resolveMrs(["t"], [], owners, {}).known, false);
});

test("closing uses the nearest common Companion parent or the task thread", () => {
  const local = { path: "/companion" };
  const work = { path: "/service" };
  const threads = [
    { id: "top", status: "idle", environment: local },
    { id: "parent", status: "idle", environment: local, parentThreadId: "top" },
    { id: "a", status: "idle", environment: work, parentThreadId: "parent" },
    { id: "b", status: "idle", environment: local, parentThreadId: "parent" },
    { id: "other", status: "idle", environment: work },
  ];
  threads.push(
    { id: "author", parentThreadId: "other", status: "idle", environment: work },
    { id: "review", parentThreadId: "other", status: "idle", environment: work },
  );
  const target = (...groups: string[][]) => closeTarget(groups, threads, local.path)?.id;
  assert.equal(target(["b"]), "b");
  assert.equal(target(["a"]), "parent");
  assert.equal(target(["a"], ["b"]), "parent");
  assert.equal(target(["a", "b"]), "parent");
  assert.equal(target(["other"]), "other");
  assert.equal(target(["other", "author"]), "other");
  assert.equal(target(["author"], ["review"]), "other");
  assert.equal(target(["author"]), "author");
  assert.equal(target(["b"], ["other"]), undefined);
  assert.equal(target(["a", "other"]), undefined);
  assert.equal(target(["b"], []), undefined);
  threads[1].status = "active";
  assert.equal(target(["a"]), "top");
});

test("never dispatch to hidden, archived, queued or waiting threads", () => {
  const idle = { id: "a", status: "idle", environment: { path: "/root" } };
  for (const flags of [
    { isArchived: true },
    { isHidden: true },
    { queuedWork: "waiting" },
    { hasPendingInteraction: true },
    { status: "starting" },
    { environment: null },
  ]) {
    assert.equal(closeTarget([["a"]], [{ ...idle, ...flags }], "/root"), undefined);
  }
});

test("attention rows appear once before projects and keep project order when filtered", () => {
  const a = { task: { project: "api" }, live: { reason: "" } };
  const b = { task: { project: "web" }, live: { reason: "Вопрос" } };
  const c = { task: { project: "api" }, live: { reason: "Ошибка" } };
  assert.deepEqual(
    [...taskSections([a, b, c], true)],
    [
      ["", [b, c]],
      ["api", [a]],
    ],
  );
  assert.deepEqual(
    [...taskSections([a, b, c], false)],
    [
      ["api", [a, c]],
      ["web", [b]],
    ],
  );
  assert.deepEqual([...taskSections([a, b, c], true, row => row === c)], [
    ["/favorites", [c]],
    ["", [b]],
    ["api", [a]],
  ]);
  assert.deepEqual([...taskSections([a], true)], [["api", [a]]]);
  assert.deepEqual([...taskSections([c], true)], [["", [c]]]);
});

const pipeline = {
  id: "run", project: "bb", coordinator: "root", author: "child", profile: { mode: "task" },
  request: { key: "dev-8", goal: "Проверка\nПодробности" }, step: "setup", stopped: false, paused: false,
};

function fallback(tasks: Parameters<typeof unite>[0], runs: Feed["runs"] = [pipeline]) {
  return unite(tasks, {scope:"root",project:"bb"}, {pins:[],runs,workOnly:true});
}

test("an active pipeline appears before Work exists, then merges without changing the registered task", () => {
  const [pending] = fallback([]);
  assert.equal(pending.temporary, true);
  assert.equal(activity([], pending.run).primary, "child");
  assert.equal(pending.task.key, "DEV-8");
  assert.equal(pending.task.title, "Проверка");
  assert.deepEqual(pending.roots, ["child", "root"]);
  assert.equal(activity(tree(pending.roots), pipeline).primary, "leaf");
  const task = { ...pending.task, project:"api", id:"api/DEV-8", title:"Work", version:"v1" };
  const saved = {task, ...resolveThreads(task,threads,{manual:["child"]}), detached:[]};
  const rows = fallback([saved]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].temporary, false);
  assert.equal(rows[0].task, task);
  assert.equal(rows[0].run, pipeline);
  assert.deepEqual(rows[0].roots, ["child", "root"]);
  assert.equal(rows[0].source.get("root"), "Координатор");
  assert.equal(fallback([saved], [])[0].task, task);
  assert.equal(fallback([saved],[{...pipeline,boardOrigin:{scope:"other",taskId:task.id}}])[0].run,undefined);
});

test("only live task runs in this BB project create temporary rows", () => {
  const cycle = { ...pipeline, profile: { mode: "cycle" } };
  const inactive = [{ ...pipeline, stopped: true }, { ...pipeline, step: "done" }, { ...pipeline, project: "other" }];
  assert.deepEqual(fallback([], [...inactive,cycle]), []);
  const paused = { ...pipeline, paused: true, author: undefined };
  const rows = fallback([], [...inactive,paused,paused]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].roots, ["root"]);
  assert.equal(activity([], rows[0].run).stage, "Пауза");
  const binding = {task:rows[0].task,roots:["root"],detached:[],source:new Map<string,string>()};
  assert.equal(fallback([binding],[cycle])[0].run,cycle);
  assert.equal(fallback([{...binding,roots:[]}],[cycle])[0].run, undefined);
});

test("a reused key needs a matching thread and an explicit detach is respected", () => {
  const [pending]=fallback([]);
  const work=["api","web"].map(project=>({
    task:{...pending.task, project,id:project+"/DEV-8"}, detached:[],source:new Map<string,string>(),
    roots:project==="api"?["child"]:[],
  }));
  const rows = fallback(work);
  assert.equal(rows.length,2);
  assert.equal(rows[0].run,pipeline);
  assert.equal(rows[1].run,undefined);
  const [detached]=fallback([{...work[0],detached:["root"]},work[1]]);
  assert.equal(detached.run, undefined);
  assert.deepEqual(detached.roots, ["child"]);
});

test("show the position reported by the selected route, including independent test steps", () => {
  for (const [step, position] of [["2", "8/19"], ["7.1", "13/19"], ["7.2", "14/19"], ["7.3", "15/19"],
    ["7.2", "9/12"], ["plan", "4/4"], ["approval", "5/19"], ["accept", "19/19"]]) {
    const run = pipelineRun.parse({ ...pipeline, step, position, label: "Название этапа" });
    assert.equal(activity([], run).stage, position);
    assert.equal(run.label, "Название этапа");
    assert.equal(activity([], { ...run, paused: true }).stage, "Пауза");
  }
});

test("older pipeline responses retain phase names without inventing a total", () => {
  assert.equal(activity([], pipelineRun.parse(pipeline)).stage, "Окружение");
  assert.equal(activity([], { ...pipeline, step: "7.2" }).stage, "Шаг 7.2");
});
