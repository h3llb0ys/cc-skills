import { readJiraLinks } from "../shared-ui/tasks/jira";
import { jiraDetail, jiraKey, matchesJira, type JiraIssue } from "../shared-ui/tasks/task-integrations";
import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { assignment, available, verifyClose, type Job } from "./task-close";
import { mainHead } from "./task-history";
import { firstMessage } from "../shared-ui/tasks/task-draft";
import { registrationPrompt, validateAdd, type Registration } from "./task-add";
import { isAbsolute, join } from "node:path";
import { cliCommand, defineCli, type BbPluginApi, type PluginCliContext } from "@get-bb/plugin-sdk";
import {
  hasWork,
  taskInput,
  taskTag,
  type AddRequest,
  type BoardAction,
  type BoardData,
  type CloseRequest,
  type TaskInput,
} from "../shared-ui/tasks/task-contract";
import { closedMarker, digest, document, projects, readTasks } from "./tasks";

type Settings = { project?: string; companionRoot: string };
type Serialize = <T>(key: string, work: () => Promise<T>) => Promise<T>;
type State = Pick<BoardData, "bindings" | "detached" | "account" | "results" | "resultThread" | "retry"> & {
  job?: Job;
  adding?: Registration;
  lastAdd?: { requestId: string; threadId: string };
};
type Context = { scope: string; project: string; root: string };

function stillRunning(thread: { status: string; queuedWork?: string | null; hasPendingInteraction?: boolean }) {
  return hasWork(thread) || !!thread.hasPendingInteraction;
}

export function taskService(
  bb: BbPluginApi,
  settings: () => Promise<Settings>,
  serialize: Serialize,
  busy: (id: string) => Promise<boolean>,
) {
  const { threads } = bb.sdk;
  const kv = bb.storage.kv;
  const locked = <T>(fn: () => Promise<T>) => serialize("tasks:registry", fn);
  async function context(expected?: string): Promise<Context> {
    const { project, companionRoot: root } = await settings();
    if (!project || !isAbsolute(root)) throw Error("Настрой проект и корень Companion");
    const scope = digest(project, root);
    if (expected !== undefined && scope !== expected) throw Error("Область Companion изменилась");
    return { project, root, scope };
  }
  async function load(c: Context): Promise<State> {
    return (
      (await kv.get<State>("tasks:" + c.scope)) ?? { bindings: {}, account: "", results: [], resultThread: "" }
    );
  }
  async function save(c: Context, state: State) {
    await context(c.scope);
    await kv.set("tasks:" + c.scope, state);
    bb.rpc.experimental_invalidate([taskTag]);
  }
  async function lookup(c: Context, ids: string[], includeHidden = true) {
    const result = [];
    for (let offset = 0; offset < ids.length; offset += 200) {
      const threadIds = ids.slice(offset, offset + 200);
      const opts = { projectId: c.project, includeHidden, threadIds, limit: threadIds.length };
      const visible = await threads.list(opts);
      result.push(...visible);
      const missing = threadIds.filter(id => !visible.some(t => t.id === id));
      if (missing.length) result.push(...(await threads.list({ ...opts, archived: true, threadIds: missing })));
    }
    const requested = new Set(ids);
    return result.filter(t => t.projectId === c.project && requested.has(t.id));
  }
  async function get(): Promise<BoardData> {
    const c = await context();
    const state = await load(c);
    const [tasks, names] = await Promise.all([readTasks(c.root, c.scope), projects(c.root)]);
    const active = (map: State["bindings"] = {}) =>
      Object.fromEntries(tasks.filter(t => map[t.id]?.length).map(t => [t.id, map[t.id]]));
    const bindings = active(state.bindings);
    const pending = state.job ?? state.adding;
    const ids = new Set([...Object.values(bindings).flat(), state.account, pending?.threadId ?? ""]);
    const found = await lookup(c, [...ids].filter(Boolean)).catch(() => null);
    if (pending && found && Date.now() - pending.created > 60_000) {
      const thread = found.find(t => t.id === pending.threadId);
      if (!thread || thread.archivedAt || !stillRunning(thread)) await interrupted(c, state, tasks);
    }
    await context(c.scope);
    return {
      ...c,
      tasks,
      projects: names,
      bindings,
      detached: active(state.detached),
      account: state.account,
      closing: state.job?.items.map(i => i.id) ?? [],
      ...(state.adding ? { adding: {
        id: state.adding.project + "/" + state.adding.key, threadId: state.adding.threadId,
      } } : {}),
      results: state.results,
      resultThread: state.resultThread,
      ...(state.retry && available(tasks, state.retry).length === state.retry.length ? { retry: state.retry } : {}),
      threads: (found ?? []).map(t => ({
        id: t.id,
        displayTitle: t.title || t.titleFallback || t.id,
        status: t.status,
        queuedWork: t.queuedWork,
        hasPendingInteraction: t.hasPendingInteraction,
        isArchived: !!t.archivedAt,
      })),
    };
  }
  function setLink(map: State["bindings"], id: string, thread: string, enabled: boolean) {
    const ids = new Set(map[id]);
    if (enabled) ids.add(thread);
    else ids.delete(thread);
    if (ids.size) map[id] = [...ids];
    else delete map[id];
  }
  function bind(state: State, id: string, thread: string, enabled = true) {
    setLink(state.bindings, id, thread, enabled);
    setLink((state.detached ??= {}), id, thread, !enabled);
  }
  function forget(state: State, id: string) {
    delete state.bindings[id];
    if (state.detached) delete state.detached[id];
  }
  async function edit(input: BoardAction) {
    const c = await context(input.scope);
    const state = await load(c);
    const { threadId, id, action } = input;
    if (state.job && action === "account") throw Error("Дождись завершения закрытия");
    if (action !== "detach") {
      const [thread] = await lookup(c, [threadId]);
      if (!thread || thread.archivedAt || (action === "account" && thread.environmentPath !== c.root))
        throw Error("Недоступный тред или другой корень");
    }
    if (action === "account") state.account = threadId;
    else {
      if (!id || !(await readTasks(c.root, c.scope)).some(t => t.id === id)) throw Error("Задача отсутствует");
      bind(state, id, threadId, action === "bind");
    }
    await save(c, state);
    return null;
  }

  async function finish(
    c: Context,
    state: State,
    job: Job,
    rows: BoardData["tasks"],
    results: TaskInput["results"],
  ) {
    const checked = await verifyClose(c.root, rows, job, results);
    for (const result of checked) if (result.closed) forget(state, result.id);
    state.results = checked.map(result => result.message);
    state.resultThread = job.threadId;
    if (!job.issued) state.retry = job.items;
    delete state.job;
    await save(c, state);
    return checked;
  }
  async function registryHost(root: string) {
    const hosts = (await bb.sdk.hosts.list()).filter(
      h => h.status === "connected" && h.machineProviderId === null,
    );
    // A manually connected machine can also have no provider. Never guess between two registries.
    const path = join(root, "Work/TASKS.md");
    const matches = await Promise.all(hosts.map(async ({ id }) => {
      const { existence } = await bb.sdk.hosts.pathsExist({ hostId: id, paths: [path] });
      return existence[path] ? id : null;
    }));
    const found = matches.filter(Boolean);
    return found.length === 1 ? found[0] : undefined;
  }
  async function worktrees(c: Context, threads: Awaited<ReturnType<typeof lookup>>) {
    const hostId = await registryHost(c.root);
    if (!hostId) return {};
    const entries = threads.flatMap(t =>
      !t.archivedAt && !t.deletedAt && t.environmentHostId === hostId && t.environmentPath && isAbsolute(t.environmentPath)
        ? [[t.id, t.environmentPath] as const]
        : [],
    );
    if (!entries.length) return {};
    const paths = [...new Set(entries.map(([, path]) => path))];
    const { existence } = await bb.sdk.hosts.pathsExist({ hostId, paths });
    return Object.fromEntries(entries.filter(([, path]) => existence[path]));
  }
  async function idleThread(thread: Awaited<ReturnType<typeof lookup>>[number]) {
    return thread.status === "idle" && thread.queuedWork === "none" && !thread.hasPendingInteraction && !(await busy(thread.id));
  }
  async function destination(c: Context, { threadId, worktree }: CloseRequest, idle: boolean) {
    const [thread] = await lookup(c, [threadId], !idle);
    if (
      !thread ||
      (await worktrees(c, [thread]))[threadId] !== (worktree ?? c.root) ||
      (idle && !(await idleThread(thread)))
    )
      throw Error("Тред для закрытия задач занят или недоступен");
    await context(c.scope);
  }
  async function interrupted(c: Context, state: State, rows?: BoardData["tasks"]) {
    if (state.job) {
      const tasks = rows ?? await readTasks(c.root, c.scope).catch(() => []);
      await finish(c, state, state.job, tasks, undefined);
      return;
    }
    if (!state.adding) return;
    const { key, threadId } = state.adding;
    state.results = [key + " · регистрация не подтверждена. Проверь тред и реестр."];
    state.resultThread = threadId;
    delete state.adding;
    await save(c, state);
  }
  async function add(input: AddRequest) {
    const c = await context(input.scope);
    const state = await load(c);
    const { requestId, project, key, mode, threadId } = input;
    if (state.lastAdd?.requestId === requestId) {
      if (!state.lastAdd.threadId) throw Error("Отправка не подтверждена. Проверь треды перед новой попыткой.");
      return { threadId: state.lastAdd.threadId };
    }
    if (state.adding || state.job) throw Error("Дождись завершения предыдущего поручения");
    if (!(await projects(c.root)).includes(project)) throw Error("Нет такого проекта в Work");
    const task = validateAdd(await readTasks(c.root, c.scope), input);
    const [target] = mode !== "new" && threadId ? await lookup(c, [threadId], false) : [];
    if (mode !== "new" && (!target || target.archivedAt || target.deletedAt))
      throw Error("Выбери доступный тред проекта Companion");
    if (mode === "existing" && task) {
      bind(state, task.id, target.id);
      await save(c, state);
      return { threadId: target.id };
    }
    const jobId = randomUUID();
    const first = input.message || firstMessage(project, key, !!task);
    const instructions = task
      ? `Узнай root через companion_task action=context или bb companion task --input '{"action":"context"}'. Прочитай Work/${task.id} в root. Без изменений, регистрации и реализации.`
      : registrationPrompt(jobId);
    const parts = [
      { type: "text" as const, text: first, mentions: [] },
      { type: "text" as const, visibility: "agent-only" as const, text: instructions, mentions: [] },
    ];
    // A transport error may arrive after BB has already created a thread.
    async function reserve() {
      state.lastAdd = { requestId, threadId: "" };
      await save(c, state);
    }
    let actor: string;
    if (mode === "existing") {
      if (!(await worktrees(c, [target]))[target.id] || !(await idleThread(target)))
        throw Error("Тред занят или недоступен. Выбери другой тред или создай сабтред.");
      await reserve();
      await threads.send({ threadId: target.id, mode: "start", originPluginId: bb.pluginId, input: parts });
      actor = target.id;
    } else {
      const hostId = await registryHost(c.root);
      if (!hostId) throw Error("Не удалось определить хост Companion");
      if (mode === "child" && (!target.environmentId || target.environmentHostId !== hostId))
        throw Error("Окружение родителя недоступно на хосте Companion");
      await reserve();
      const spawned = await threads.spawn({
        projectId: c.project, originPluginId: bb.pluginId, input: parts,
        title: [...new Set([key, task?.title || input.title])].join(" · ").slice(0, 100),
        ...(mode === "child" ? {
          parentThreadId: target.id, providerId: target.providerId,
          environment: { type: "reuse" as const, environmentId: target.environmentId! },
        } : {
          environment: { type: "host" as const, hostId, workspace: { type: "unmanaged" as const, path: c.root } },
        }),
      });
      actor = spawned.id;
    }
    state.lastAdd = { requestId, threadId: actor };
    delete state.retry;
    if (task) {
      bind(state, task.id, actor);
      state.results = [key + " · тред привязан"];
      state.resultThread = actor;
    } else {
      state.adding = { project, key, title: input.title, ...(input.parent && { parent: input.parent }),
        jobId, threadId: actor, created: Date.now() };
      state.results = [];
    }
    await save(c, state);
    return { threadId: actor };
  }
  async function close(input: CloseRequest) {
    const c = await context(input.scope);
    const state = await load(c);
    const { items, threadId } = input;
    if (state.job || state.adding || !items.length || new Set(items.map(i => i.id)).size !== items.length)
      throw Error("Проверь адресата и выбор задач");
    const rows = available(await readTasks(c.root, c.scope), items);
    if (rows.length !== items.length) throw Error("Список изменился или есть активные подзадачи. Обнови выбор");
    await destination(c, input, true);
    const job: Job = {
      ...input,
      jobId: randomUUID(),
      created: Date.now(),
      files: Object.fromEntries(rows.map(r => [r.id, r.file])),
    };
    state.job = job;
    state.results = [];
    delete state.retry;
    await save(c, state);
    try {
      await destination(c, input, true);
      await threads.send({
        threadId,
        mode: "start",
        originPluginId: bb.pluginId,
        input: [{ type: "text", visibility: "agent-only", mentions: [], text: assignment(job.jobId) }],
      });
    } catch (error) {
      delete state.job;
      state.resultThread = threadId;
      state.results = items.map(i => i.id + " · отправка не подтверждена");
      await kv.set("tasks:" + c.scope, state);
      bb.rpc.experimental_invalidate([taskTag]);
      throw error;
    }
    return null;
  }
  async function handle(input: TaskInput, threadId: string, projectId: string) {
    const c = await context(input.scope);
    if (projectId !== c.project) throw Error("Другой проект");
    if (input.action === "context") return c;
    const state = await load(c);
    if (input.action === "begin_add") {
      const job = state.adding;
      if (!job || job.threadId !== threadId || job.jobId !== input.jobId || job.issued || Date.now() - job.created > 600_000)
        throw Error("Поручение недоступно или уже получено");
      const { project, key, title, parent } = job;
      validateAdd(await readTasks(c.root, c.scope), job);
      const instance = jiraKey.test(key) && await jiraInstance();
      job.issued = true;
      await save(c, state);
      return { root: c.root, scope: c.scope, project, key, title, parent: parent?.id ?? "",
        ...(instance && { jiraUrl: instance + "/browse/" + key }) };
    }
    if (input.action === "begin_close" || input.action === "finish_close") {
      const job = state.job;
      if (!job || job.threadId !== threadId || job.jobId !== input.jobId) throw Error("Нет такого поручения");
      await destination(c, job, false);
      const rows = await readTasks(c.root, c.scope);
      if (input.action === "begin_close") {
        if (job.issued || Date.now() - job.created > 600000) throw Error("Поручение уже получено или устарело");
        const selected = available(rows, job.items);
        job.base = await mainHead(c.root).catch(() => "");
        job.issued = selected.map(t => t.id);
        await save(c, state);
        return {
          root: c.root,
          items: selected.map(({ id, file, summary, documentHash }) => ({ id, file, summary, documentHash })),
        };
      }
      const issued = job.issued;
      if (
        !issued ||
        !input.results ||
        input.results.length !== issued.length ||
        !issued.every(id => input.results!.some(r => r.id === id))
      )
        throw Error("Сверь список выданных задач");
      return finish(c, state, job, rows, input.results);
    }
    if (input.action !== "sync" || !input.scope || !input.project || !input.key) throw Error("Нужны данные задачи");
    const id = input.project + "/" + input.key;
    const task = (await readTasks(c.root, c.scope)).find(t => t.id === id);
    let status = "unconfirmed";
    if (state.job?.threadId === threadId) throw Error("Для поручения используй finish_close");
    const adding = state.adding;
    if (adding?.threadId === threadId) {
      if (!adding.issued || adding.project !== input.project || adding.key !== input.key ||
          !task || task.problem || task.parent !== (adding.parent?.id ?? ""))
        throw Error("Проверь выданную задачу, документ и родителя в Work/TASKS.md");
      delete state.adding;
      state.resultThread = threadId;
      state.results = [input.key + " · добавлена в Companion"];
    }
    if (task && !task.problem) {
      if (adding?.threadId !== threadId && state.detached?.[id]?.includes(threadId)) return { status: "detached" };
      bind(state, id, threadId);
      status = "active";
    } else if (!task) {
      const doc = await document(c.root, id).catch(() => null);
      if (doc && closedMarker.test(doc.body)) {
        forget(state, id);
        status = "closed";
      }
    }
    await save(c, state);
    return { status };
  }

  function execute(input: TaskInput, { threadId, projectId, signal }: PluginCliContext) {
    return locked(async () => {
      if (!threadId || !projectId) throw Error("Запусти команду из треда BB в проекте Companion");
      if (signal?.aborted) throw Error("Отменено");
      return JSON.stringify(await handle(input, threadId, projectId));
    });
  }
  bb.agents.registerTool({
    name: "companion_task",
    parameters: taskInput,
    description:
      "For explicitly undertaken Companion tasks only. Before editing call context, use its root and scope. After saving Work files call sync with scope, project (Work heading) and key. Never sync for a mention or read-only request. begin_add, begin_close and finish_close only for a matching Companion job.",
    execute,
  });
  bb.cli.register(defineCli({
    name: "companion",
    summary: "Работа с задачами Companion из текущего треда BB",
    commands: {
      task: cliCommand({
        summary: "Вызвать companion_task, если инструмент отсутствует в сессии",
        options: {
          input: { type: "string", required: true, stdin: true, description: "JSON с action и параметрами companion_task" },
        },
        async run({ options }, ctx) {
          const input = taskInput.strict().parse(JSON.parse(options.input));
          if (!ctx.threadId) throw Error("Команда доступна только из треда BB");
          const thread = await threads.get({ threadId: ctx.threadId, signal: ctx.signal });
          if (thread.archivedAt || thread.deletedAt || (ctx.projectId && ctx.projectId !== thread.projectId))
            throw Error("Тред недоступен или принадлежит другому проекту");
          return { exitCode: 0, stdout: await execute(input, { ...ctx, projectId: thread.projectId }) };
        },
      }),
    },
  }));
  const pluginSettings = (pluginId: string) => bb.sdk.plugins.getSettings({ pluginId }).catch(() => null);
  async function jiraInstance() {
    const base = (await pluginSettings("jira-boards"))?.values.baseUrl;
    if (typeof base !== "string" || !URL.canParse(base)) return;
    const url = new URL(base);
    if (url.protocol === "https:" && !url.username && !url.password)
      return url.origin + url.pathname.replace(/\/+$/, "");
  }
  async function lookupIssue(instance: string, key: string): Promise<JiraIssue | null> {
    const reply = await bb.sdk.plugins.callRpc({
      pluginId: "jira-boards", method: "issue", input: { key }, outputSchema: jiraDetail,
    }).catch(() => null);
    if (!reply || reply.issue.key !== key || reply.issue.url !== instance + "/browse/" + key) return null;
    const { url, status, statusId } = reply.issue;
    const category = reply.fields?.status?.statusCategory?.key;
    const summary = reply.issue.summary;
    return {
      key, url, ...(summary ? { summary } : {}),
      workflowStatus: { id: statusId, name: status, ...(category ? { category } : {}) },
    };
  }
  return {
    tasks_issue: async ({ scope, key }: { scope: string; key: string }) => {
      await context(scope);
      const instance = await jiraInstance();
      if (!instance || !jiraKey.test(key)) return null;
      const item = await lookupIssue(instance, key);
      await context(scope);
      return (await jiraInstance()) === instance ? item : null;
    },
    tasks_worktrees: async ({ scope, ids }: { scope: string; ids: string[] }) => {
      const c = await context(scope);
      const result = await worktrees(c, await lookup(c, ids, false));
      await context(scope);
      return result;
    },
    tasks_preview: async ({ scope, id, file }: { scope: string; id: string; file: string }) => {
      const c = await context(scope);
      await document(c.root, id, file);
      const path = join(c.root, "Work", id, file);
      const hostId = await registryHost(c.root);
      if (!hostId) return null;
      const { existence } = await bb.sdk.hosts.pathsExist({ hostId, paths: [path] });
      await context(scope);
      return existence[path] ? { hostId, path } : null;
    },
    tasks_appearance: async () => {
      const [style, instance, links, installed] = await Promise.all([
        pluginSettings("section-style"), jiraInstance(), pluginSettings("jira-thread-links"),
        bb.sdk.plugins.list().catch(() => null),
      ]);
      const enabled = (id: string) => installed?.plugins.some(p => p.id === id && p.enabled);
      const minutes = links?.values.statusCacheMinutes;
      return {
        ...(instance && { instance }),
        canOpen: enabled("open-in-workspace") ?? false,
        mrEnabled: enabled("gitlab-mr") ?? true,
        jiraMinutes: typeof minutes === "number" && minutes >= 1 ? minutes : 60,
        mrFirst: style?.values.badgeOrder === "mr",
      };
    },
    tasks_status: async ({ scope, keys }: { scope: string; keys: string[] }) => {
      const c = await context(scope);
      const instance = await jiraInstance();
      if (!instance) return {};
      const requested = new Set(keys);
      const rows = await readTasks(c.root, c.scope);
      const allowed = rows.filter(
        t =>
          requested.has(t.key) && jiraKey.test(t.key) && matchesJira(t.links, t.key, instance + "/browse/" + t.key),
      );
      const unique = [...new Set(allowed.map(t => t.key))];
      const result: Record<string, JiraIssue> = {};
      const loadIssue = async (key: string) => {
        const item = await lookupIssue(instance, key);
        if (item) result[key] = item;
      };
      for (let i = 0; i < unique.length; i += 4) await Promise.all(unique.slice(i, i + 4).map(loadIssue));
      await context(scope);
      return (await jiraInstance()) === instance ? result : {};
    },
    tasks_jira: async ({ scope, ids }: { scope: string; ids: string[] }) => {
      const c = await context(scope);
      const allowed = (await lookup(c, [...new Set(ids)])).map(t => t.id);
      const links = await readJiraLinks(bb.sdk.plugins, allowed, false);
      await context(scope);
      return links;
    },
    tasks_add: (input: AddRequest) => input.mode === "existing" && input.threadId
      ? serialize(input.threadId, () => locked(() => add(input)))
      : locked(() => add(input)),
    tasks_context: async () => {
      const { project, root } = await context();
      return { project, root };
    },
    tasks_closed: async ({ scope, keys }: { scope: string; keys: string[] }) => {
      const c = await context(scope);
      const [names, active] = await Promise.all([projects(c.root), readTasks(c.root, c.scope)]);
      const activeKeys = new Set(active.map(t => t.key.toLowerCase()));
      const closed: string[] = [];
      for (const key of new Set(keys)) {
        if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(key) || activeKeys.has(key.toLowerCase())) continue;
        const matches = [];
        for (const name of names) {
          const dir = join(c.root, "Work", name, key);
          const exists = await lstat(dir).then(() => true).catch(error => {
            if (error.code === "ENOENT") return false;
            throw error;
          });
          if (exists) matches.push(await document(c.root, name + "/" + key).catch(() => null));
        }
        if (matches.length === 1 && matches[0] && (closedMarker.test(matches[0].body) ||
          /^Закрыта в Companion по прямому указанию пользователя: \d{4}-\d\d-\d\d(?:[.][^\r\n]*)?[ \t]*\r?$/m.test(matches[0].body))) closed.push(key);
      }
      await context(scope);
      return closed;
    },
    tasks_get: () => locked(get),
    tasks_action: (input: BoardAction) => locked(() => edit(input)),
    tasks_close: (input: CloseRequest) => serialize(input.threadId, () => locked(() => close(input))),
    assigned: async (id: string) => {
      const cfg = await settings();
      if (!cfg.project) return false;
      const state = await kv.get<State>("tasks:" + digest(cfg.project, cfg.companionRoot));
      return state?.job?.threadId === id || state?.adding?.threadId === id;
    },
    settled: (id: string, gone = false) =>
      locked(async () => {
        const cfg = await settings();
        if (!cfg.project || !isAbsolute(cfg.companionRoot)) return;
        const c = await context();
        const state = await load(c);
        if (state.job?.threadId !== id && state.adding?.threadId !== id) return;
        const [thread] = gone ? [] : await lookup(c, [id]);
        if (thread && stillRunning(thread)) return;
        await interrupted(c, state);
      }),
  };
}
