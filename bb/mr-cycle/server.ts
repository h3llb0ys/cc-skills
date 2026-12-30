import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { commands, execute } from "./commands";
import {
  rerunDraft,
  listModes,
  card,
  jsonData,
  reportSchema,
  stageProgress,
  type Card,
  type Run,
} from "./pipeline";
import { boardPins } from "./board-pins";
import { hiddenKey, runner } from "./runner";
import { boardTag, jiraLinks, previewFile, publicContract, rpcContract } from "./contract";
import { metadataStore } from "./store";

export function acceptanceCriteria(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => /^#{1,6}\s+Критерии при[её]мки\s*:?\s*$/iu.test(line));
  if (start < 0) return "";
  const result: string[] = [];
  for (const raw of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(raw)) break;
    const line = raw.trim();
    if (!line) continue;
    if (/^\s/.test(raw) && result.length) result[result.length - 1] += " " + line;
    else result.push(line.replace(/^(?:[-*+] |\d+[.)] )\s*(?:\[[xX ]\]\s*)?/, "").trim());
  }
  return result.join("\n");
}

export default async function plugin(bb: BbPluginApi) {
  const store = metadataStore(bb);
  const membership = (ids: string[]) => JSON.stringify([...ids].sort());
  const engine = runner(bb);
  const now = () => new Date().toISOString();
  async function byAuthor<T>(keys: string[], pick: (r: Run) => T): Promise<Record<string, T | null>> {
    return engine.read((rows) => {
      const result: Record<string, T | null> = Object.fromEntries(keys.map((id) => [id, null]));
      for (const run of rows) {
        if (run.author && !run.stopped && result[run.author] === null) result[run.author] = pick(run);
      }
      return result;
    });
  }

  function publicStatus(r: Run) {
    const { id, step, label, position, kind, round, paused, stopped, updated, error } = card(r);
    return jsonData({
      id,
      step,
      label,
      position,
      kind,
      round,
      paused,
      stopped,
      updated,
      error,
      modeId: r.recipe?.id ?? r.profile.mode,
      modeName: r.recipe?.name ?? (r.profile.mode === "task" ? "Task Pipeline" : "MR Cycle"),
    });
  }
  bb.rpc.register(
    publicContract,
    {
      listModes: async () => listModes(await engine.profile()),
      startMode: async ({ coordinator, request }) => publicStatus(await engine.launch(request, coordinator)),
      getRun: ({ id }) =>
        engine.read((rows) => {
          const r = rows.find((x) => x.id === id);
          if (!r) throw Error("Нет такого запуска.");
          return publicStatus(r);
        }),
      controlRun: async (input) => publicStatus(await engine.command(input)),
    },
    {
      experimental_discoverable: true,
      experimental_description: "Task Pipeline — режимы, запуск и управление задачей",
    },
  );
  bb.rpc.register(rpcContract, {
    route: ({ id }) => engine.route(id),
    ...boardPins(bb),
    board_jira: async ({ ids, cached }) => {
      const links: ReturnType<typeof jiraLinks.parse> = {};
      for (let i = 0; i < ids.length; i += 200) {
        const batch = await bb.sdk.plugins
          .callRpc({
            pluginId: "jira-thread-links",
            method: "sidebarLinks",
            input: { threadIds: ids.slice(i, i + 200), refreshStatuses: !cached },
            outputSchema: jiraLinks,
          })
          .catch(() => null);
        if (!batch) return null;
        Object.assign(links, batch);
      }
      return links;
    },
    work_criteria: async ({ scope, id, file, hash }) => {
      // Companion validates the scope and resolves the document. Never accept a path from the form.
      const doc = await bb.sdk.plugins.callRpc({
        pluginId: "companion",
        method: "tasks_preview",
        input: { scope, id, file },
        outputSchema: previewFile,
      });
      if (!doc) return null;
      const body = await readFile(doc.path, "utf8");
      if (createHash("sha256").update(body).digest("hex") !== hash) return null;
      return { id, hash, criteria: acceptanceCriteria(body) };
    },
    runs: () => engine.read((rows) => rows.map(card)),
    rerunDraft: ({ id }) =>
      engine.read((rows) => {
        const run = rows.find((r) => r.id === id);
        if (!run) throw Error("Запуск не найден.");
        return rerunDraft(run);
      }),
    history: ({ id }) => engine.read((rows) => jsonData(rows.find((r) => r.id === id)?.history ?? [])),
    dismiss_group: async ({ coordinator, ids }) => {
      await bb.storage.kv.set(hiddenKey(coordinator), membership(ids));
      bb.rpc.experimental_invalidate([boardTag]);
      return null;
    },
    by_coordinator: async ({ keys }) => {
      const grouped = await engine.read((rows) => {
        const grouped = new Map(keys.map((id) => [id, [] as Card[]]));
        const seen = new Set<string>();
        for (const r of rows) {
          const group = grouped.get(r.coordinator);
          if (!group) continue;
          const key = JSON.stringify([r.coordinator, r.request.key]);
          if (seen.has(key)) continue;
          seen.add(key);
          if (r.author !== r.coordinator && !r.stopped) group.push(card(r));
        }
        return grouped;
      });
      await Promise.all(
        [...grouped].map(async ([thread, group]) => {
          if (!group.length) return;
          const hidden = await bb.storage.kv.get<string>(hiddenKey(thread));
          if (hidden === membership(group.map((r) => r.id))) grouped.set(thread, []);
          else group.sort((a, b) => Number(a.step === "done") - Number(b.step === "done"));
        }),
      );
      return Object.fromEntries(grouped);
    },
    by_author: ({ keys }) => byAuthor(keys, card),
    row_status: ({ keys }) =>
      byAuthor(keys, (r) => {
        const { step, updated, paused, kind } = r;
        return { step, updated, paused, kind, position: stageProgress(r)?.position ?? "" };
      }),
    launch: async ({ coordinator, request, origin }) =>
      card(await engine.launch(request, coordinator, origin)),
    change: async (input) => card(await engine.command(input)),
    profile: () => engine.profile(),
    save_profile: (cfg) => engine.save(cfg),
    cycle_get: ({ keys }) => store.readMany(keys),
    cycle_dismiss: ({ threadId }) =>
      store.update(threadId, (cycle) =>
        cycle === null
          ? { next: null, write: false, result: { ok: true as const } }
          : {
              next: { ...cycle, dismissed: true, updatedAt: now() },
              write: true,
              result: { ok: true as const },
            },
      ),
  });

  bb.background.service("recover", {
    async start(signal) {
      await engine.recover(signal);
      // An idle event can be lost, and removing a queued message need not emit one.
      while (!signal.aborted) {
        try {
          await sleep(15_000, undefined, { signal });
        } catch (error) {
          if (signal.aborted) return;
          throw error;
        }
        await engine.retryWaiting(signal);
      }
    },
  });
  bb.events.on("thread.idle", ({ thread }) => engine.idle(thread.id));
  bb.events.on("thread.failed", ({ thread }) => engine.fail(thread.id));
  bb.events.on("thread.archived", ({ thread }) => engine.fail(thread.id, "Тред архивирован.", true));
  bb.events.on("thread.deleted", ({ thread }) => engine.fail(thread.id, "Тред удалён.", true));

  bb.agents.registerTool({
    name: "mr_cycle_result",
    description:
      "Submit one MR Cycle or Task Pipeline stage report for the assigned token. Only use when instructed by this plugin.",
    parameters: reportSchema,
    execute: async (result, ctx) => {
      try {
        return await engine.report(ctx.threadId, result);
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: String(error) }] };
      }
    },
  });
  bb.cli.register({
    name: "mr-cycle",
    summary: "Track MR Cycle or run Task Pipeline in separate turns",
    commands,
    run: (argv, ctx) => execute(engine, store, argv, ctx.threadId, ctx.projectId),
  });
}
