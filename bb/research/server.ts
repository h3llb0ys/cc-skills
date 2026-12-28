import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { contract, edit, listTag } from "./contract";
import { createFields, key, link, messageSeq, patch, search, status, type Link, type Question, type SavedLink } from "./model";
import { createStore } from "./store";

export default function plugin(bb: BbPluginApi) {
  const store = createStore(bb);
  function publish(q: Question, previousRevision = 0) {
    if (q.revision !== previousRevision) bb.rpc.experimental_invalidate([listTag]);
    return q;
  }
  async function thread(projectId: string, threadId: string, signal: AbortSignal) {
    const row = await bb.sdk.threads.get({ threadId, signal });
    signal.throwIfAborted();
    if (row.projectId !== projectId || row.deletedAt != null) throw new Error("Тред недоступен в этом проекте.");
    return { title: (row.title || row.titleFallback || threadId).slice(0, 300), environmentId: row.environmentId };
  }

  bb.rpc.register(contract, {
    list: async () => {
      const projects = await bb.sdk.projects.list();
      return { questions: store.list(), projects: projects.map(({ id, name }) => ({ id, name })) };
    },
    status: ({ projectId, id, expectedRevision, status }) =>
      publish(store.update(projectId, id, expectedRevision, { status }, "manual"), expectedRevision),
  });

  bb.agents.registerTool({
    name: "research_search",
    description: "Search this project's questions before creating or editing. By id returns the full record. Otherwise returns ten summaries. threadId includes direct links and their immediate neighbors.",
    parameters: z.strictObject({
      id: z.uuid().optional(), threadId: key.optional(), query: z.string().max(200).optional(),
      status: status.optional(), offset: z.number().int().nonnegative().optional(),
    }),
    execute(input, ctx) {
      if (input.id) return JSON.stringify(store.get(ctx.projectId, input.id));
      const rows = search(store.list(ctx.projectId), input);
      const offset = input.offset ?? 0;
      const end = offset + 10;
      const items = rows.slice(offset, end).map(({ id, revision, title, status, task, summary, next }) =>
        ({ id, revision, title, status, task, summary: summary.slice(0, 180), next: next.slice(0, 120) }));
      return JSON.stringify({ items, total: rows.length, nextOffset: end < rows.length ? end : null });
    },
  });
  bb.agents.registerTool({
    name: "research_create",
    description: "Only for a standalone investigation explicitly requested or accepted by the user, or an idea they ask to save. Never for routine questions, diagnostics, code review or an agent suggestion. Automatically links this thread as source. Title alone creates an idea. Optional messageSeq refers to a decision in this thread.",
    parameters: createFields.extend({ messageSeq: messageSeq.optional() }),
    async execute({ messageSeq, ...fields }, ctx) {
      const { title } = await thread(ctx.projectId, ctx.threadId, ctx.signal);
      return JSON.stringify(publish(store.create(ctx.projectId, { threadId: ctx.threadId, title }, fields, messageSeq)));
    },
  });
  bb.agents.registerTool({
    name: "research_update",
    description: "Patch a known question after reading it. Set task to null to clear. Only a status change records the current thread and optional decision messageSeq. On conflict read again.",
    parameters: edit.extend({ patch, messageSeq: messageSeq.optional() }),
    execute({ id, expectedRevision, patch, messageSeq }, ctx) {
      const q = store.update(ctx.projectId, id, expectedRevision, patch, { threadId: ctx.threadId, messageSeq });
      return JSON.stringify(publish(q, expectedRevision));
    },
  });
  bb.agents.registerTool({
    name: "research_link",
    description: "A mention or reading results never establishes participation. Add or remove an explicit link to an existing project thread, a workspace-relative report in its environment, or another question (bidirectional). Use the same link with remove=true to unlink.",
    parameters: edit.extend({ link, remove: z.boolean().optional() }),
    async execute({ id, expectedRevision, link, remove }, ctx) {
      const save = (target: Link | SavedLink) =>
        JSON.stringify(publish(store.link(ctx.projectId, id, expectedRevision, target, remove), expectedRevision));
      if (remove || link.kind === "question") return save(link);
      const { title, environmentId } = await thread(ctx.projectId, link.threadId, ctx.signal);
      if (link.kind === "thread") return save({ ...link, title });
      if (!environmentId) throw new Error("У треда нет окружения для отчёта.");
      return save({ ...link, environmentId });
    },
  });

  bb.agents.contributeInstructions(() =>
    "Track only explicitly commissioned or accepted standalone research and ideas the user asks to save. " +
    "Skip ordinary questions, diagnostics, coding, review, unsolicited suggestions and ambiguous requests. " +
    "Use research_search first and reuse the id. Use research_link only for actual participants or explicit requests. " +
    "Mentions, reports and reuse alone do not link threads. Record confirmed outcomes via research_update. " +
    "Use waiting for a specific user question in next, review for agent review. Never infer status from idle. " +
    "Re-read on conflicts. See the research skill.");
}
