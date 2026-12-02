import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { contract, palette, type WatchSettings } from "./contract";

import { widgetLayouts, type WidgetLayout, listLayouts, type ListLayout, headerModes, type HeaderMode, sourceTargets, watchActions } from "./settings";

const execute = promisify(execFile);
function watchOptions(input: WatchSettings) {
  const args = ["--interval", String(input.interval), "--rule=" + input.rule];
  if (input.destination) args.push("--destination", input.destination);
  if (input.push) args.push("--push=" + input.push);
  if (input.draft) args.push("--draft");
  if (input.accent !== undefined) args.push("--accent=" + (input.accent ?? ""));
  if (input.until !== null) args.push("--until", new Date(input.until * 1000).toISOString());
  return args;
}

export default function mattermost(bb: BbPluginApi) {
  const config = bb.settings.define({
    openTarget: { type: "select", label: "Кнопка «Открыть»", options: Object.values(sourceTargets), default: sourceTargets.web },
    subscriptionClick: { type: "select", label: "При нажатии на подписку",
      options: Object.values(watchActions), experimental_optionLabels: { [watchActions.web]: "Открыть в браузере" }, default: watchActions.thread },
    showThreadSubscriptions: { type: "boolean", label: "Показывать подписки в правой панели", default: true },
    stateDirectory: { type: "string", label: "Каталог подписок (MM_STATE_DIR)", default: "" },
  });
  const lifecycle = new AbortController();
  bb.onDispose?.(() => lifecycle.abort());
  let script: string | undefined;
  async function cli(
    args: string[],
    options?: {
      input?: { url: string; cookie: string };
      signal?: AbortSignal;
      cancellable?: boolean;
      stateDirectory?: string;
    },
  ) {
    if (!script) {
      const plugins = await bb.sdk.plugins.list();
      const own = plugins.plugins.find(p => p.id === bb.pluginId);
      if (!own) throw new Error("Не найден каталог плагина Mattermost");
      script = join(own.rootDir, "skills/mattermost/scripts/mm.py");
    }
    const stateDirectory = options?.stateDirectory !== undefined
      ? options.stateDirectory
      : (await config.get()).stateDirectory;
    const env = { ...process.env };
    if (stateDirectory) env.MM_STATE_DIR = stateDirectory;
    const signals = options?.cancellable
      ? [lifecycle.signal, options.signal].filter((item): item is AbortSignal => item !== undefined)
      : [];
    const effectiveSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    try {
      const task = execute("python3", ["-B", script, ...args], {
        env,
        timeout: 70000,
        maxBuffer: 8 * 1024 * 1024,
        signal: effectiveSignal,
      });
      if (options?.input) {
        task.child.stdin?.on("error", () => { /* execFile reports child failures below. */ });
        task.child.stdin?.end(JSON.stringify(options.input));
      }
      const { stdout } = await task;
      return JSON.parse(stdout);
    } catch (cause) {
      const err = cause as { stderr?: string; killed?: boolean; code?: string; name?: string };
      if (options?.cancellable && (effectiveSignal?.aborted || err.code === "ABORT_ERR" || err.name === "AbortError")) {
        throw new Error("Операция Mattermost отменена.");
      }
      if (err.killed) throw new Error("Операция Mattermost не завершилась за 70 с. Проверьте состояние подписки и повторите попытку.");
      throw new Error(err.stderr?.trim().slice(0, 300) || "Не удалось прочитать хранилище подписок Mattermost");
    }
  }
  async function targetThread(chat: string) {
    const thread = await bb.sdk.threads.get({ threadId: chat });
    if (thread.archivedAt || thread.deletedAt || thread.visibility === "hidden" || !thread.environmentId)
      throw new Error("Выбери активный тред BB с рабочим окружением");
    return ["--chat=" + thread.id, "--owner=" + thread.projectId, "--environment=" + thread.environmentId];
  }
  async function finishSetup(id: string, target: string[], stateDirectory?: string) {
    try {
      await cli(["finish-setup", id, ...target], stateDirectory !== undefined ? { stateDirectory } : undefined);
    } catch (cause) {
      throw new Error("Расписание не включено. Нажми «Включить расписание» у подписки. " + String(cause));
    } finally {
      bb.realtime.publish("changed", {});
    }
    return null;
  }
  async function colors() {
    const [answer, attention, resolved] = await Promise.all(
      (["answer", "attention", "resolved"] as const).map(key => bb.storage.kv.get<string>(key)),
    );
    return palette.parse({ answer: answer ?? null, attention: attention ?? null, resolved: resolved ?? null });
  }
  bb.agents.contributeInstructions(() => 'When relaying a Mattermost watch notification, keep its summary and permalink. For a notification headed "Уведомление Mattermost · Ждут ответа", "Стоит посмотреть" or "Решено", show the corresponding status as a standalone ::mattermost-status{status="answer"} directive, using attention or resolved for the other two. An ordinary notification needs no directive.');
  bb.rpc.register(contract, {
    widgetLayout: async () => {
      const saved = await bb.storage.kv.get<WidgetLayout>("widgetView");
      if (saved && widgetLayouts.includes(saved)) return saved;
      const start = await bb.storage.kv.get<string>("widgetStart");
      const legacy = await bb.storage.kv.get<string>("widgetLayout");
      if (start === "off" || (!start && legacy === "off")) return "off";
      const layout = await bb.storage.kv.get<WidgetLayout>("widgetExpandedLayout") ?? legacy;
      return widgetLayouts.find(value => value !== "off" && value === layout) ?? "context";
    },
    setWidgetLayout: async layout => {
      await bb.storage.kv.set("widgetView", layout);
      bb.rpc.experimental_invalidate(["widget-layout"]);
      return null;
    },
    listLayout: async () => {
      const saved = await bb.storage.kv.get<ListLayout>("listLayout");
      return saved && listLayouts.includes(saved) ? saved : "flat";
    },
    setListLayout: async layout => {
      await bb.storage.kv.set("listLayout", layout);
      bb.rpc.experimental_invalidate(["list-layout"]);
      return null;
    },
    headerMode: async () => {
      const saved = await bb.storage.kv.get<HeaderMode>("headerMode");
      return saved && headerModes.includes(saved) ? saved : "combined";
    },
    setHeaderMode: async mode => {
      await bb.storage.kv.set("headerMode", mode);
      bb.rpc.experimental_invalidate(["header-mode"]);
      return null;
    },
    board: ({ chat, handled, ...offsets }, context) => cli(
      ["board", ...(handled ? ["--handled"] : []), ...(chat ? ["--chat=" + chat] : []), ...Object.entries(offsets).flatMap(([status, offset]) =>
        offset ? ["--" + status, String(offset)] : [])],
      { cancellable: true, signal: context?.experimental_signal },
    ),
    findWatches: ({ url }, context) => cli(["find-watches", url],
      { cancellable: true, signal: context?.experimental_signal }),
    preview: ({ id, chat, root, before, channel_cursor }, context) => cli(
      ["preview", id, "--chat=" + chat, ...(root ? ["--root", root] : []),
        ...(before ? ["--before", before.id, "--at", String(before.at)] : []),
        ...(channel_cursor ? ["--channel-cursor=" + JSON.stringify(channel_cursor)] : [])],
      { cancellable: true, signal: context?.experimental_signal },
    ),
    setWatchAccent: async ({ id, accent }) => {
      await cli(["set-watch-accent", id, "--accent=" + (accent ?? "")]);
      bb.realtime.publish("changed", {});
      return null;
    },
    renameWatch: async ({ id, alias }) => {
      await cli(["rename-watch", id, "--alias=" + alias]);
      bb.realtime.publish("changed", {});
      return null;
    },
    setHandled: async ({ id, revision, handled }) => {
      await cli(["set-handled", String(id), String(revision), ...(handled ? ["--handled"] : [])]);
      bb.realtime.publish("changed", {});
      return null;
    },
    readCard: async ({ id, revision }) => {
      await cli(["read-card", String(id), String(revision)]);
      bb.realtime.publish("changed", {});
      return null;
    },
    setPaused: async ({ id, suspended }) => {
      try { await cli([suspended ? "pause" : "resume", id, "--platform", "bb"]); }
      finally { bb.realtime.publish("changed", {}); }
      return null;
    },
    check: async ({ id }) => {
      const result = await cli(["check", id, "--platform", "bb"]);
      bb.realtime.publish("changed", {});
      return result;
    },
    inbox: ({ chat, before, watch }, context) => cli(
      ["inbox", "--chat=" + chat, ...(before ? ["--before", String(before)] : []), ...(watch ? ["--watch=" + watch] : [])],
      { cancellable: true, signal: context?.experimental_signal },
    ),
    summaryLink: async ({ chat, id }, context) => {
      const receipt: { thread?: string | null; seq?: number; marker?: string; created?: number } =
        await cli(["summary-link", String(id), "--chat=" + chat], { cancellable: true, signal: context?.experimental_signal });
      const { thread, seq, marker, created } = receipt;
      if (!marker || created === undefined) return { link: null };
      if (thread && seq) return { link: { thread, seq } };
      const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(5000),
        ...(context?.experimental_signal ? [context.experimental_signal] : [])]);
      // A timed-out spawn may have created a child before returning its ID.
      const candidates = thread ? [thread] : (await bb.sdk.threads.list({ parentThreadId: chat, limit: 100, signal }))
        .filter(child => child.createdAt >= created * 1000).map(child => child.id);
      for (const threadId of candidates) {
        let beforeSeq: string | undefined;
        while (!signal.aborted) {
          const events = await bb.sdk.threads.events.list({
            threadId, types: ["client/turn/requested"], order: "desc", limit: "100", beforeSeq, signal,
          });
          for (const event of events) {
            if (event.createdAt < created * 1000) break;
            if (event.type !== "client/turn/requested") continue;
            // BB's message permalink resolves to the first visible input of a grouped dispatch.
            const input = (event.data.inputGroups ?? [event.data.input])
              .map(parts => parts.filter(part => part.visibility !== "agent-only"))
              .find(parts => parts.some(part => part.type !== "text" || part.text.trim()));
            const text = input?.flatMap(part => part.type === "text" ? [part.text] : []).join("").trimEnd();
            if (text?.endsWith(`<!-- mattermost-summary:${marker} -->`)) return { link: { thread: threadId, seq: event.seq } };
          }
          const oldest = events.at(-1);
          if (!oldest || oldest.createdAt < created * 1000 || String(oldest.seq) === beforeSeq) break;
          beforeSeq = String(oldest.seq);
        }
      }
      return { link: null };
    },
    openSummary: async ({ chat, id }) => {
      const detail = await cli(["open-summary", String(id), "--chat=" + chat]);
      bb.realtime.publish("changed", {});
      return detail;
    },
    sourceServer: (_input, context) => cli(
      ["connection", "source-url"],
      { cancellable: true, signal: context?.experimental_signal },
    ),
    connection: (_input, context) => cli(
      ["connection", "status"],
      { cancellable: true, signal: context?.experimental_signal },
    ),
    saveConnection: async input => {
      const saved = await cli(["connection", "save"], { input });
      bb.realtime.publish("connection-changed", {});
      bb.rpc.experimental_invalidate(["connection"]);
      bb.realtime.publish("changed", {});
      return saved;
    },
    testConnection: (input, context) => cli(
      ["connection", "test"],
      { input, cancellable: true, signal: context?.experimental_signal },
    ),
    colors,
    list: async (_input, context) => {
      const [watches, currentColors] = await Promise.all([
        cli(["watch", "list", "--platform", "bb"], { cancellable: true, signal: context?.experimental_signal }),
        colors(),
      ]);
      return { watches, colors: currentColors };
    },
    unwatch: async ({ id }) => {
      await cli(["unwatch", id, "--platform", "bb"]);
      bb.realtime.publish("changed", {});
      return null;
    },
    finishSetup: async ({ id, chat }) => finishSetup(id, await targetThread(chat)),
    create: async input => {
      const { stateDirectory } = await config.get();
      const target = await targetThread(input.chat);
      const created = await cli(
        ["watch", input.url, "--new", "--platform", "bb", ...target, "--timezone=" + input.timezone, ...watchOptions(input)],
        { stateDirectory },
      );
      return finishSetup(created.id, target, stateDirectory);
    },
    edit: async input => {
      const target = input.chat ? await targetThread(input.chat) : [];
      await cli(["edit", input.id, "--platform", "bb", ...target, ...watchOptions(input)]);
      bb.realtime.publish("changed", {});
      return null;
    },
    color: async input => {
      if (input.color === null) await bb.storage.kv.delete(input.status);
      else await bb.storage.kv.set(input.status, input.color);
      bb.realtime.publish("colors", {});
      bb.realtime.publish("changed", {});
      return null;
    },
  });
}
