import { reviewOrder } from "./legacy-review";
import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  begin,
  acceptResult,
  pendingDecision,
  documentThreads,
  runRecipe,
  afterStage,
  precedingApproval,
  canAssist,
  nextStops,
  stopLabels,
  checkReport,
  jsonData,
  missingParticipant,
  move,
  editRun,
  isActive,
  isDocument,
  repeatable,
  thread,
  settle,
  sourceDocument,
  withRole,
  type Command,
  type Launch,
  type Report,
  type Role,
  type Run,
} from "./pipeline";
import {
  op,
  peer,
  isImplementation,
  usesCheckout,
  isReport,
  implementation,
  taskStep,
  hasTask,
  getStage,
  isReviewStage,
  routeIds,
} from "./routes";
import { prompt } from "./prompts";

import { modeStore } from "./modes";
import { workspaceRpc } from "./contract";
import { runStore } from "./run-store";
export const hiddenKey = (thread: string) => "hidden-group:" + thread;

const FAILED_TURN = "Ошибка выполнения хода.";
type AssignmentFiles = Pick<NonNullable<Run["pending"]>, "document" | "skillFile" | "implementationSpec">;
const assignment = (token: string) => createHash("sha256").update(token).digest("hex");
const reviewerKey = (project: string, providerId?: string) =>
  "reviewer:" + project + ":" + (providerId ?? "default");

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

export function runner(bb: BbPluginApi) {
  const { kv } = bb.storage;
  const { threads } = bb.sdk;
  const { runs, serial, persist } = runStore(bb);
  const modes = modeStore(bb, serial);
  const { profile } = modes;
  const active = () => [...runs.values()].filter(isActive);
  const forAuthor = (id: string) => active().find((r) => r.author === id);
  const nonReviewer = (id: string) => active().some((r) => r.author === id || r.coordinator === id);
  function read<T>(select: (rows: Run[]) => T) {
    return serial(async () => select([...runs.values()].sort((a, b) => b.updated - a.updated)));
  }
  const get = (id: string) => threads.get({ threadId: id });
  async function lookup(id: string) {
    try {
      return await get(id);
    } catch (error) {
      // A transport failure must not create another shared reviewer.
      if (error instanceof Error && "status" in error && error.status === 404) return;
      throw error;
    }
  }

  type Participant = "reviewer" | "author" | "coordinator";
  function bindProvider(r: Run, role: Participant, providerId: string) {
    const requested = r.request[role];
    if (requested?.providerId && requested.providerId !== providerId)
      throw Error("У треда другой провайдер. Выберите совместимый тред.");
    const defaults = r.profile[role];
    if (defaults.providerId && defaults.providerId !== providerId)
      r.profile[role] = { providerId, ...requested };
  }

  async function participant(id: string, project: string) {
    const t = await get(id);
    if (t.projectId !== project || t.archivedAt || t.deletedAt)
      throw Error("Тред недоступен или относится к другому проекту.");
    return t;
  }

  async function verifyCheckout(r: Run, { id, environmentId }: { id: string; environmentId: string | null }) {
    const expected = r.request.worktree;
    if (!expected) return;
    const host = environmentId && (await bb.sdk.environments.get({ environmentId })).hostId;
    if (!expected.branch) throw Error("Для повторного использования ворктри выберите ветку.");
    if (host !== expected.hostId)
      throw Error("Ворктри находится на другой машине. Проверьте окружение исполнителя.");
    const contexts = await bb.sdk.plugins.callRpc({
      pluginId: "workspace-labels",
      method: "worktreeContexts",
      input: { keys: [id] },
      outputSchema: workspaceRpc.worktreeContexts.output,
    });
    if (!isDeepStrictEqual(contexts[id], expected))
      throw Error("Ворктри или ветка изменились. Проверьте ворктри исполнителя перед продолжением.");
  }

  async function assignmentFiles(r: Run, environmentId?: string | null): Promise<AssignmentFiles> {
    const approval = precedingApproval(r);
    if (approval || (isImplementation(r.step) && taskStep(r.step, r.profile.mode))) {
      if (!r.plan || !r.approval) throw Error("Сначала согласуйте план этой задачи.");
      return { implementationSpec: sourceDocument(r, approval ?? r.step, "spec") };
    }
    if (!isDocument(r.step)) return {};
    const document: AssignmentFiles["document"] =
      op(r.step) === "spec"
        ? { skill: "brainstorming" }
        : { skill: "writing-plans", spec: sourceDocument(r, r.step, "spec") };
    // Reviewers can be in a different environment with a different edition of the same skill.
    if (r.kind !== "work") {
      const last = [...r.history].reverse().find((h) => h.step === r.step && h.report.outcome === "done");
      if (last?.report.skillFile) return { document, skillFile: last.report.skillFile };
    }
    const authorEnv =
      r.kind === "review"
        ? (await participant(r.author ?? r.coordinator, r.project)).environmentId
        : environmentId;
    const { skills } = await bb.sdk.skills.list({ projectId: r.project, environmentId: authorEnv ?? null });
    const skill =
      skills.find((s) => s.name === document.skill) ??
      skills.find((s) => s.name === "superpowers:" + document.skill);
    if (!skill?.filePath)
      throw Error(`В окружении автора не найден /${document.skill}. Проверьте bb skill list --json.`);
    return { document, skillFile: skill.filePath };
  }

  async function queueBlocker(threadId: string, count: number) {
    try {
      const rows = await threads.queuedMessages.list({ threadId });
      if (rows.length !== count) return "Счётчик сообщений расходится с очередью";
      const now = Date.now();
      for (const { state, waitingOn, sendAt } of rows) {
        if (state === "waiting" && waitingOn?.kind === "plugin") {
          if (waitingOn.pluginId === "drafts") continue;
          return "Сообщение удерживает плагин " + waitingOn.pluginId;
        }
        if (state === "scheduled" && waitingOn?.kind === "time" && sendAt != null && sendAt > now) continue;
        if (state === "scheduled") return "Ожидает отправки сообщения по расписанию";
        if (state === "claimed") return "BB отправляет сообщение из очереди";
        return "В очереди есть сообщение перед этапом";
      }
    } catch {
      return "Не удалось прочитать очередь сообщений";
    }
  }

  function clearWait(r: Run) {
    delete r.waitingForThread;
    delete r.wait;
  }

  async function waitForThread(r: Run, reason: string, queued = false) {
    if (r.waitingForThread && r.wait?.reason === reason && r.wait.queued === queued) return;
    const since = r.wait?.since ?? (r.waitingForThread ? r.updated : Date.now());
    r.wait = { since, reason, queued };
    r.waitingForThread = true;
    await persist(r);
  }

  // Only a definite rejection is safe to retry. Keep pending on ambiguous transport errors.
  const busy = Symbol("busy");
  function onBusyThread(error: unknown): typeof busy {
    const status = error instanceof Error && "status" in error ? error.status : undefined;
    const message = errorText(error);
    if (status === 409 && message === "Thread is already active") return busy;
    if ((status == null || status === 409) && message === "HTTP 409: Thread is already active") return busy;
    throw error;
  }

  async function dispatch(r: Run, manual: boolean) {
    const review = r.kind === "review";
    const role = review
      ? "reviewer"
      : (!r.recipe && op(r.step) === "accept") || getStage(r)?.role === "coordinator"
        ? "coordinator"
        : "author";
    const config: Role = withRole(r.profile[role], r.nextRole);
    const assigned = r[role];
    let target = assigned ? await participant(assigned, r.project) : undefined;
    const key = reviewerKey(r.project, config.providerId);
    if (review && !target && r.request.reviewerThread !== "new") {
      // Do not create a second shared reviewer while its first spawn is unconfirmed.
      if (active().some((x) => x.project === r.project && missingParticipant(x) === "reviewer"))
        return waitForThread(r, "BB ещё не подтвердил создание треда ревьюера", true);
      const saved = await kv.get<string>(key);
      if (saved && !nonReviewer(saved)) {
        const t = await lookup(saved);
        if (t?.projectId === r.project && !t.archivedAt && !t.deletedAt) target = t;
      }
    }
    const actor = target?.id;
    if (target) {
      const name = { author: "Автор", reviewer: "Ревьюер", coordinator: "Координатор" }[role];
      // BB can be idle before an earlier assignment has a receipt.
      const owner = active().find(x => x.pending?.actor === target.id);
      if (owner) return waitForThread(r, name + " занят задачей " + owner.request.key, true);
      if (target.status === "error" && !r.resumed)
        throw Error("Ошибка треда. Проверьте состояние и повторите этап.");
      const occupied = target.status !== "idle" && target.status !== "error";
      // Re-read the queue before resuming even if BB now reports zero messages.
      const prolonged = r.wait && Date.now() - r.wait.since >= 120_000;
      if (manual || prolonged || (!occupied && (r.waitingForThread || target.queuedMessageCount))) {
        const blocker = await queueBlocker(target.id, target.queuedMessageCount ?? 0);
        if (blocker) return waitForThread(r, name + " · " + blocker, true);
      }
      if (occupied)
        return waitForThread(r, target.status === "active" ? name + " работает" : name + " · ожидание треда");
      if (config.providerId && target.providerId !== config.providerId)
        throw Error("У треда другой провайдер. Выберите совместимый тред.");
      if (review) {
        if (nonReviewer(target.id)) throw Error("Тред занят другой ролью.");
        r.reviewer = target.id;
      }
    }
    if (
      target &&
      r.request.worktree &&
      (role === "author" || (role === "coordinator" && usesCheckout(r.step)))
    )
      await verifyCheckout(r, target);
    const parentThreadId =
      review && getStage(r)?.role !== "coordinator" ? (r.author ?? r.coordinator) : r.coordinator;
    const environmentId = actor ? undefined : (await participant(parentThreadId, r.project)).environmentId;
    if (!actor && !environmentId) throw Error("Нет рабочего окружения для дочернего треда.");
    const files = await assignmentFiles(r, target?.environmentId ?? environmentId);
    if (review && actor && (isReviewStage(r) || (await kv.get("review-task:" + actor)) !== r.id)) {
      const reset = await threads.clearContext({ threadId: actor }).catch(onBusyThread);
      if (reset === busy) return waitForThread(r, "Тред ревьюера занят перед очисткой контекста");
      // Older SDK versions returned only { ok: true }.
      if (!reset.ok || ("progress" in reset && reset.progress !== "complete"))
        throw Error("Очистка контекста ещё не завершена. Проверьте тред перед продолжением.");
    }
    // Record the assignment before delivery. BB may start the turn but lose the acknowledgement.
    if (review && actor) await kv.set("review-task:" + actor, r.id);
    const token = randomUUID();
    r.pending = { token, actor, startedAt: Date.now(), ...files };
    if (op(r.step) === "setup" && r.profile.companion) r.pending.registerWork = true;
    const nextRole = r.nextRole;
    r.nextRole = undefined;
    const previousWait = r.wait;
    clearWait(r);
    await persist(r);
    const { message, text } = prompt(r);
    const execution = jsonData({ model: config.model, reasoningLevel: config.reasoningLevel });
    if (actor) {
      const sent = await threads.send({
        threadId: actor,
        mode: "start",
        ...execution,
        originPluginId: bb.pluginId,
        input: [
          ...(message ? [{ type: "text" as const, mentions: [], text: message }] : []),
          { type: "text", visibility: "agent-only", mentions: [], text },
        ],
      }).catch(error => {
        r.pending!.sendFailed = true;
        return onBusyThread(error);
      });
      if (sent !== busy) return;
      r.pending = undefined;
      r.nextRole = nextRole;
      // The competing turn may have populated the context after our reset.
      if (review) await kv.delete("review-task:" + actor);
      r.wait = previousWait;
      return waitForThread(r, "BB отклонил отправку · тред занят");
    }
    const child = await threads.spawn({
      projectId: r.project,
      environment: { type: "reuse", environmentId: environmentId! },
      parentThreadId,
      parentNotifications: review ? "off" : "stuck",
      providerId: config.providerId,
      title: review ? "MR Cycle · Общее ревью" : r.request.key + " · " + r.request.goal.slice(0, 80),
      ...execution,
      pluginMetadata: { assignment: assignment(token) },
      prompt: message + text,
    });
    r.pending.actor = child.id;
    if (review) r.reviewer = child.id;
    else r.author = child.id;
    await persist(r);
    if (review) await rememberReviewer(r, child.id, key);
  }

  async function rememberReviewer(r: Run, actor: string, key: string) {
    await kv.set("review-task:" + actor, r.id);
    await kv.set(key, actor);
  }

  async function pump(manual?: Run) {
    const list = active().sort(reviewOrder);
    for (const r of list) {
      if ((manual && manual !== r) || r.paused || r.pending || pendingDecision(r)) continue;
      try {
        const owner = r.kind === "review" && list.find(x => x.kind === "review" && x.pending && !x.error);
        if (owner) await waitForThread(r, "Ревьюер занят задачей " + owner.request.key, true);
        else await dispatch(r, !!manual);
      } catch (error) {
        await interrupt(r, errorText(error));
      }
    }
  }

  function sendToCoordinator(r: Run, text: string) {
    return threads.send({
      threadId: r.coordinator,
      mode: "queue-if-active",
      originPluginId: bb.pluginId,
      input: [{ type: "text", mentions: [], visibility: "agent-only", text }],
    });
  }

  async function notify(r: Run, message: string) {
    if (r.author === r.coordinator || (!r.recipe && op(r.step) === "accept") || !r.author) return;
    try {
      await sendToCoordinator(
        r,
        `MR Cycle · ${r.request.key} · ${message}\nАвтор @thread:${r.author}. Проверь bb mr-cycle status ${r.id}. Следуй task-pipeline и решению пользователя. Не дублируй служебные сообщения.`,
      );
    } catch (error) {
      r.warning = "Не удалось уведомить координатора: " + errorText(error);
      await persist(r);
    }
  }

  async function complete(r: Run) {
    const result = r.pending!.report!;
    const coordinatorTurn = r.pending?.actor === r.coordinator;
    const previousQuestion = r.issue?.question;
    settle(r);
    await persist(r);
    if (r.issue && r.issue.question !== previousQuestion) await notify(r, r.issue.question);
    else if (r.error) await notify(r, r.error);
    else if (pendingDecision(r) && !r.issue && !coordinatorTurn)
      await notify(r, "Результат готов. Требуется решение пользователя.");
    else if (r.step === "done" && !coordinatorTurn) await notify(r, "Завершено. " + result.summary);
  }

  async function interrupt(r: Run, message: string, unavailable = false) {
    r.paused = true;
    clearWait(r);
    r.error = message;
    if (unavailable) r.pending = undefined;
    await persist(r);
  }

  async function actorStatus(r: Run, actor: string) {
    const t = await lookup(actor);
    if (!t || t.deletedAt || t.archivedAt) {
      await interrupt(r, "Тред недоступен. Назначьте другой тред.", true);
      return;
    }
    return t.status;
  }

  // Re-read the actor for late idle events and for turns which ended while BB was offline.
  async function reconcile({ id, signal, periodic }: { id?: string; signal?: AbortSignal; periodic?: boolean }) {
    const list = active().filter(r => !periodic || r.waitingForThread || (r.pending?.report && !r.error));
    if (!list.length) return;
    for (const r of list) {
      if (signal?.aborted) return;
      const pending = r.pending;
      if (!pending || (id && pending.actor !== id)) continue;
      if (!pending.actor) {
        if (!r.error) await interrupt(r, "Нет подтверждения создания треда. Сверьте историю перед повтором.");
        continue;
      }
      let status;
      try {
        status = await actorStatus(r, pending.actor);
      } catch (error) {
        if (periodic) continue;
        await interrupt(r, errorText(error));
        continue;
      }
      if (status === "error" && !r.error) await interrupt(r, FAILED_TURN);
      else if (status === "idle" && !r.error) {
        if (pending.report) await complete(r);
        else if (!pending.missingReport) {
          pending.missingReport = true;
          r.warning = "Нет отчёта. Сверьте ход и при необходимости повторите потерянный запрос.";
          await persist(r);
        }
      }
    }
    if (!signal?.aborted) await pump();
  }

  async function launch(request: Launch, coordinator: string, origin?: Run["boardOrigin"]) {
    const ctx = await get(coordinator);
    if (request.requestId) {
      const previous = [...runs.values()].find(
        (x) => x.requestOwner === coordinator && x.request.requestId === request.requestId,
      );
      if (previous) {
        const fields = ["key", "modeId", "mode", "stop", "startAt", "endAt"] as const;
        if (fields.some((key) => previous.request[key] !== request[key]))
          throw Error("Идентификатор запроса уже занят.");
        return previous;
      }
    }
    const existing = active().find((r) => r.project === ctx.projectId && r.request.key === request.key);
    if (existing) {
      if (request.requestId)
        throw Error("По этому ключу уже есть другой запуск. Проверьте его перед повтором.");
      const requested = request.modeId ?? request.mode;
      if (
        requested &&
        requested !== (existing.recipe?.id ?? existing.profile.mode) &&
        requested !== existing.recipe?.name
      )
        throw Error("Задача уже выполняется в другом режиме.");
      if (origin && JSON.stringify(origin) !== JSON.stringify(existing.boardOrigin))
        throw Error("Уже есть запуск с этим ключом. Открой его на доске и проверь связь.");
      return existing;
    }
    if (ctx.archivedAt || ctx.deletedAt || active().some((x) => x.reviewer === coordinator))
      throw Error("Тред координатора недоступен.");
    const r = begin(randomUUID(), ctx.projectId, coordinator, request, await profile());
    if (
      r.direct &&
      request.companion === undefined &&
      !r.profile.companion &&
      r.recipe?.stages.some((s) => op(s.id) === "setup")
    ) {
      const lookup = (method: string) =>
        bb.sdk.plugins.callRpc({
          pluginId: "companion",
          method,
          input: null,
          outputSchema: z.object({ project: z.string(), root: z.string().startsWith("/").max(512) }),
        });
      const work = await lookup("tasks_context")
        .catch(() => lookup("tasks_get")) // Companion before 1.13
        .catch(() => undefined);
      if (work?.project === r.project) r.profile.companion = work.root;
    }
    if (origin && "threadId" in origin && origin.threadId !== coordinator && origin.threadId !== r.author)
      throw Error("Выбранный тред не участвует в запуске");
    if (origin) r.boardOrigin = origin;
    bindProvider(r, "coordinator", ctx.providerId);
    if (r.author) {
      const t = r.author === coordinator ? ctx : await participant(r.author, r.project);
      bindProvider(r, "author", t.providerId);
      await verifyCheckout(r, t);
      if (forAuthor(t.id) || active().some((x) => x.reviewer === t.id)) throw Error("Тред уже занят.");
    }
    if (r.reviewer) {
      const t = await participant(r.reviewer, r.project);
      bindProvider(r, "reviewer", t.providerId);
      if (nonReviewer(r.reviewer)) throw Error("Ревьюер занят другой ролью.");
    }
    await persist(r);
    await pump();
    return r;
  }

  async function report(id: string, result: Report) {
    const r = active().find((x) => x.pending?.actor === id && x.pending.token === result.token);
    if (!r) {
      if (
        [...runs.values()].some((x) =>
          x.history.some((h) => h.actor === id && h.report.token === result.token),
        )
      )
        return "Отчёт уже принят.";
      throw Error("Чужой или устаревший запрос.");
    }
    if (r.pending!.report) return "Отчёт уже принят.";
    r.warning = checkReport(r, result);
    // Only a new validated receipt supersedes an earlier turn failure. Still wait for idle.
    if (r.error === FAILED_TURN) {
      r.error = undefined;
      r.paused = !!r.heldBy;
    }
    r.pending!.missingReport = undefined;
    r.pending!.report = result;
    await persist(r);
    return "Отчёт сохранён. Заверши ход. Следующее поручение придёт отдельно.";
  }

  function unpause(r: Run) {
    r.paused = false;
    r.atBreakpoint = undefined;
    r.heldBy = undefined;
    r.resumed = true;
    r.error = undefined;
  }
  async function resume(r: Run, { action, value }: Command) {
    if (action === "retry" && (!r.pending || r.pending.report || !value))
      throw Error("Для повтора нужны потерянный запрос и причина.");
    if (r.afterAnswer) throw Error("Сначала разрешите открытый вопрос.");
    if (r.needsRepeat)
      throw Error("Редакция устарела. Сверьте изменения и повторите затронутый этап через repeat.");
    if (r.pending) {
      const { actor, report } = r.pending;
      const status = actor && (await actorStatus(r, actor));
      if (actor && !status) return;
      if (actor && status !== "idle" && status !== "error") {
        if (r.error) throw Error("Сверьте состояние треда и дождитесь завершения хода.");
        if (action === "retry") throw Error("Дождитесь завершения хода.");
      } else if (report && actor) {
        r.error = undefined;
        await complete(r);
        if (r.error || r.afterAnswer || r.atBreakpoint) return;
      } else if (action === "retry" && value) {
        r.answers.push("Повтор запроса — " + value);
        r.pending = undefined;
        r.warning = undefined;
      } else throw Error("Сначала сверьте тред и укажите причину повтора через retry.");
    }
    unpause(r);
  }
  function checkAvailable(r: Run) {
    if (
      active().some(
        (x) =>
          x.id !== r.id &&
          ((x.project === r.project && x.request.key === r.request.key) ||
            x.author === r.author ||
            x.reviewer === r.author ||
            x.reviewer === r.coordinator ||
            (r.reviewer && (r.reviewer === x.author || r.reviewer === x.coordinator))),
      )
    )
      throw Error("У задачи или участника уже есть активный запуск.");
  }

  async function verifyPlan(r: Run, revision?: string) {
    if (!r.plan || r.plan.revision !== revision || r.revision !== revision)
      throw Error("Нужна согласованная редакция плана.");
    await verifyFile(r, r.plan);
  }

  async function verifyFile(r: Run, doc: NonNullable<Run["plan"]>) {
    const actor = documentThreads(r)[doc.path] ?? r.author ?? r.history.at(-1)?.actor;
    const author = actor && (await participant(actor, r.project));
    if (!author || !author.environmentId) throw Error("Недоступно окружение создателя документа.");
    const { hostId } = await bb.sdk.environments.get({ environmentId: author.environmentId });
    if (!hostId || (r.request.worktree && hostId !== r.request.worktree.hostId))
      throw Error("Проверьте машину создателя документа.");
    const file = await bb.sdk.files.read({ hostId, path: doc.path });
    if (file.sha256 !== doc.revision) throw Error("Файл изменился. Повторите проверку документа.");
  }

  async function approve(r: Run, { value, receipt, revision }: Command) {
    const decision = pendingDecision(r);
    if (
      !decision ||
      !value ||
      r.issue ||
      r.pending ||
      (receipt !== undefined && receipt !== decision.receipt)
    )
      throw Error("Проверьте текущий результат и ответьте на открытые вопросы.");
    // Prior clients confirm plans by digest. Other results always need their receipt.
    if (decision.plan) {
      await verifyPlan(r, revision ?? (receipt ? decision.file?.revision : undefined));
    } else {
      if (!receipt || (revision && revision !== decision.file?.revision))
        throw Error("Нужен текущий результат.");
      if (decision.file) await verifyFile(r, decision.file);
    }
    acceptResult(r, value);
  }

  async function extend(r: Run, { stop, value, revision }: Command) {
    if (!stop || !nextStops(r).includes(stop) || !value || r.issue || r.pending)
      throw Error("Выберите следующую точку остановки и укажите поручение пользователя.");
    checkAvailable(r);
    const from = r.profile.stop;
    if (from === "plan") {
      await verifyPlan(r, revision);
      r.approval ??= value;
    }
    r.answers.push("Продолжение · " + stopLabels[stop] + " — " + value);
    r.profile.stop = stop;
    unpause(r);
    afterStage(r, from);
  }

  // Send once, even when BB loses the acknowledgement. Only the coordinator can decide to retry a turn.
  async function assist(r: Run) {
    if (r.assistance) return r;
    if (!canAssist(r)) throw Error("Нет сбоя, который требует разбора координатором.");
    await participant(r.coordinator, r.project);
    r.assistance = "uncertain";
    await persist(r);
    const text = [
      "Пользователь попросил разобраться в сбое и продолжить этот запуск, если это безопасно.",
      "Следуй task-pipeline. Сначала проверь bb mr-cycle status " +
        r.id +
        " и историю участников, документы и Git.",
      "При потерянной доставке проверь дочерние треды и привяжи найденный. Не повторяй полученное поручение.",
      "Проверь актуальные разрешения. Не снимай ручную паузу, не согласовывай план, не меняй объём и не публикуй. При неоднозначности спроси пользователя.",
    ].join("\n");
    try {
      await sendToCoordinator(r, text);
    } catch {
      return r; // The stored state already covers both a lost receipt and an interrupted send.
    }
    r.assistance = "sent";
    await persist(r);
    return r;
  }

  function repeat(r: Run, input: Command) {
    const { value } = input;
    const step = input.step;
    if (input.expected !== undefined && input.expected !== r.updated)
      throw Error("Результат изменился. Откройте его заново.");
    if (r.pending || !step || !value || !repeatable(r).includes(step))
      throw Error("Укажите пройденный этап и основание возврата, дождитесь конца хода.");
    checkAvailable(r);
    const ids = routeIds(r);
    const index = ids.indexOf(step);
    r.needsRepeat = false;
    r.answers.push("Повтор " + step + " — " + value);
    r.afterAnswer = undefined;
    if (!isReport(step)) r.revision = undefined;
    // A custom first step has no task prefix. Resolve its enclosing approval in the frozen route.
    const boundary = ids
      .slice(0, index + 1)
      .reverse()
      .find((id) => op(id) === "approval" || isDocument(id) || ["research", "setup"].includes(op(id)));
    if (boundary && boundary !== step && ["plan", "approval"].includes(op(boundary))) {
      const beforeApproval =
        op(boundary) === "plan" &&
        ids.includes(peer(boundary, "approval")) &&
        !r.recipe?.stages.find((s) => s.id === boundary)?.requireApproval;
      const saved = r.plans?.[peer(boundary, implementation)];
      if (beforeApproval) {
        r.plan = sourceDocument(r, boundary, "plan");
        r.approval = undefined;
      } else if (saved) Object.assign(r, saved);
      else if (ids.slice(index).some((id) => op(id) === "plan" && r.history.some((h) => h.step === id)))
        throw Error("Для этого этапа не сохранено согласование. Повторите подготовку плана.");
    }
    r.breakpoints = r.breakpoints?.filter((id) => ids.indexOf(id) > index);
    if (isImplementation(step) && !taskStep(step, r.profile.mode)) {
      r.workspace = undefined;
      r.baseline = r.request.baseline;
    }
    unpause(r);
    move(r, step);
  }

  async function assign(r: Run, action: "transfer" | "author" | "reviewer", value?: string) {
    if ((r.pending && missingParticipant(r) !== action) || !value || !thread.safeParse(value).success)
      throw Error("Нужен ID треда и завершённый ход.");
    const target = await participant(value, r.project);
    if (
      forAuthor(value) ||
      active().some((x) => x.reviewer === value && action !== "reviewer") ||
      (action === "reviewer" && nonReviewer(value)) ||
      (action === "author" &&
        value === r.coordinator &&
        (r.recipe ? hasTask(r.recipe) : r.profile.mode === "task"))
    )
      throw Error("Тред занят другой ролью.");
    const role = action === "transfer" ? "coordinator" : action;
    if (r.pending) {
      const metadata = await threads.getPluginMetadata({ threadId: value });
      if (metadata.assignment !== assignment(r.pending.token))
        throw Error("Тред не относится к потерянному поручению.");
    }
    bindProvider(r, role, target.providerId);
    if (r.pending) {
      if (role === "reviewer") {
        await rememberReviewer(r, value, reviewerKey(r.project, r.profile.reviewer.providerId));
      }
      // Keep the original token. The child may already be processing it.
      r.pending.actor = value;
      r.error = target.status === "error" ? FAILED_TURN : undefined;
      r.paused = !!r.heldBy || !!r.error;
      if (target.status === "idle") {
        r.pending.missingReport = true;
        r.warning = "Сверьте ход и сдайте исходный отчёт или подтвердите повтор.";
      }
    }
    r[role] = value;
    r.resumed = true;
  }

  async function change(input: Command, caller?: string) {
    const r = runs.get(input.id);
    if (!r || r.stopped) throw Error("Запуск не найден или остановлен.");
    if (r.step === "done" && input.action !== "repeat" && input.action !== "continue")
      throw Error("Запуск завершён. Для возврата выберите пройденный этап.");
    if (caller && caller !== r.coordinator && caller !== r.author) throw Error("Тред не участвует в задаче.");
    const authorOnly = caller && caller !== r.coordinator;
    if (authorOnly && (r.heldBy === "coordinator" || !["pause", "resume", "retry"].includes(input.action)))
      throw Error("Действие доступно координатору.");
    const { value, action } = input;
    if (action === "recheck") {
      if (!r.waitingForThread || input.expected !== r.updated) throw Error("Состояние ожидания изменилось.");
      await pump(r);
      return r;
    }
    if (action === "assist") return assist(r);
    const reopening = r.step === "done";
    if (action !== "override") r.assistance = undefined;
    if (action === "edit") editRun(r, input);
    if (action === "continue") await extend(r, input);
    if (action === "pause") {
      r.paused = true;
      r.heldBy = authorOnly ? "author" : "coordinator";
    }
    if (action === "finish") {
      if (value) r.answers.push("Остановка — " + value);
      r.stopped = true;
      r.paused = true;
      r.pending = undefined;
    }
    if (action === "retry" && input.expected !== undefined && input.expected !== r.updated)
      throw Error("Состояние поручения изменилось. Сверьте тред перед повтором.");
    if (action === "resume" || action === "retry") await resume(r, input);
    if (action === "approve") await approve(r, input);
    if (action === "answer") {
      if (!r.issue || !value) throw Error("Нет открытого вопроса или ответа.");
      r.answers.push(r.issue.question + " → " + value);
      if (r.pending) r.pending.answered = r.issue.question;
      r.issue = undefined;
      if (op(r.step) === "approval" && r.approval && !r.decision && !r.pending) afterStage(r, r.step);
      if (r.afterAnswer) {
        if (r.afterAnswer === "finish") move(r, "done");
        r.afterAnswer = undefined;
        r.paused = !!r.heldBy && r.step !== "done";
        r.resumed = true;
      }
    }
    if (action === "repeat") repeat(r, input);
    if (action === "reviewer" && r.direct) throw Error("Ревью задаётся в промпте автора.");
    if (action === "author" || action === "reviewer" || action === "transfer") {
      await assign(r, action, value);
    }
    if (action === "override") {
      if (!input.role) throw Error("Укажите модель и/или усилие следующего хода.");
      if (input.forRole) r.profile[input.forRole] = withRole(r.profile[input.forRole], input.role);
      else r.nextRole = input.role;
    }
    if (r.paused) clearWait(r);
    if (reopening && isActive(r)) await kv.delete(hiddenKey(r.coordinator));
    await persist(r);
    if (action === "transfer" && !r.paused)
      await notify(
        r,
        "Вам передано управление. Восстановите контекст из статуса, документов и рабочей памяти.",
      );
    await pump();
    return r;
  }

  return {
    read,
    ...modes,
    route: (id: string) =>
      read((rows) => {
        const r = rows.find((x) => x.id === id);
        if (!r) throw Error("Запуск не найден.");
        return jsonData({
          recipe: runRecipe(r),
          updated: r.updated,
        });
      }),
    launch: (req: Launch, threadId: string, origin?: Run["boardOrigin"]) =>
      serial(async () => structuredClone(await launch(req, threadId, origin))),
    report: (id: string, result: Report) => serial(() => report(id, result)),
    command: (input: Command, caller?: string) =>
      serial(async () => structuredClone(await change(input, caller))),
    idle: (id: string) => serial(() => reconcile({ id })),
    retryWaiting: (signal?: AbortSignal) => serial(() => reconcile({ signal, periodic: true })),
    recover: (signal?: AbortSignal) => serial(() => reconcile({ signal })),
    fail: (id: string, reason = FAILED_TURN, unavailable = false) =>
      serial(async () => {
        const r = active().find((x) => x.pending?.actor === id);
        if (!r) return;
        await interrupt(r, reason, unavailable);
        await pump();
      }),
  };
}
export type Runner = ReturnType<typeof runner>;
