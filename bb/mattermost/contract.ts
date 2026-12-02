import { defineRpcContract } from "@get-bb/plugin-sdk";
import { widgetLayouts, headerModes, listLayouts } from "./settings";
import { z } from "zod";

export const labels = { answer: "Ждут ответа", attention: "Стоит посмотреть", resolved: "Решено" } as const;
export type Signal = keyof typeof labels;
export const defaults = { answer: "#ef4444", attention: "#f97316", resolved: "#22c55e" };
const signal = z.enum(["answer", "attention", "resolved"]);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const id = z.string().regex(/^[a-f0-9]{20}$/);
const url = z.url({ protocol: /^https$/ }).refine(value => {
  return URL.canParse(value) && !new URL(value).username && !new URL(value).password;
}, "Нужна ссылка HTTPS на Mattermost");
const settings = z.object({
  interval: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  rule: z.string().trim().min(1), push: z.string().nullable(), draft: z.boolean().default(false),
  destination: z.enum(["chat", "shared"]).optional(),
  accent: color.nullish(),
  until: z.number().int().min(0).max(253402300799).nullable(),
});
export type WatchSettings = z.infer<typeof settings>;
export const watch = settings.extend({
  rule: z.string(), // Existing records with an empty rule can still be opened and edited.
  id, url, chat: z.string(), summary_thread: z.string().optional(), owner: z.string(), title: z.string().optional(),
  alias: z.string().optional(), first_review_result: z.object({ at: z.number().int().nonnegative(), count: z.number().int().nonnegative(), question: z.boolean() }).optional(),
  kind: z.enum(["thread", "channel"]).default("thread"), channel: z.string().nullable().optional(),
  status: z.union([signal, z.literal("normal")]).default("normal"),
  delivery_problem: z.string().optional(),
  dispatch_problem: z.string().optional(),
  review_stage: z.enum(["queued", "reading", "reviewing"]).optional(),
  latest_summary: z.object({ id: z.number().int().positive(), created: z.number().int(), opened: z.boolean().optional(), has_draft: z.boolean().optional(),
    thread: z.string().optional(), seq: z.number().int().positive().optional() }).optional(),
  older_drafts: z.boolean().optional(),
  last_check_quiet: z.boolean().optional(),
  last_review_notified: z.boolean().optional(),
  processing_pending: z.boolean().optional(),
  last_processed_at: z.number().int().nonnegative().optional(),
  last_checked_at: z.number().int().nonnegative().optional(),
  schedule: z.string().nullable(), setup_pending: z.boolean().optional(), suspended: z.boolean().optional(), paused: z.boolean(), timezone: z.string(),
  push_problem: z.string().optional(), source_problem: z.string().optional(),
  connection_issue: z.enum(["server", "configuration", "expired"]).optional(), source_link_blocked: z.boolean().optional(),
});
export type Watch = z.infer<typeof watch>;
export function watchTitle(w: Pick<Watch, "alias" | "title" | "channel" | "url">) {
  return w.alias || w.title || w.channel || w.url;
}
export const palette = z.object({ answer: color.nullable(), attention: color.nullable(), resolved: color.nullable() });
const credentials = z.object({ url: z.string().max(4096), cookie: z.string().max(65536) });
const connectionState = z.object({
  url: z.string(),
  hasCookie: z.boolean(),
  needsRepair: z.boolean().optional(),
  envUrl: z.string().optional(),
  envUrlInvalid: z.boolean().optional(),
});
const summary = z.object({
  id: z.number().int().positive(), headline: z.string(), source: z.string(), watch_id: id.nullish(), url,
  status: z.union([signal, z.literal("normal")]), created: z.number().int(), opened: z.number().int(),
});
const thread = z.string().min(1);
const cursor = z.number().int().positive();
export type Summary = z.infer<typeof summary>;
const card = z.object({ id: cursor, revision: cursor, headline: z.string(), body: z.string(), draft: z.string(), author: z.string(),
  updated: z.number().int(), opened: z.boolean(), source: z.string(), url, chat: thread });
export type BoardCard = z.infer<typeof card>;
const offset = z.number().int().nonnegative();
const section = z.object({ total: z.number().int().nonnegative(), rows: z.array(card) });
const postId = z.string().regex(/^[a-z0-9]{26}$/);
const previewCursor = z.object({ id: postId, at: cursor });
const channelCursor = z.object({ before: postId.nullable(), page: offset.max(1000000), last_ids: z.array(postId).max(30) });
const previewPost = z.object({
  id: postId, author: z.string(), message: z.string(), time: z.iso.datetime({ offset: true }), url,
  replies: z.number().int().nonnegative().nullish(), edited: z.boolean(), reactions: z.record(z.string(), z.number().int().positive()),
  files: z.array(z.object({ id: postId, name: z.string().nullish() })),
});
export type PreviewPost = z.infer<typeof previewPost>;
export type PreviewPage = { before: z.infer<typeof previewCursor> | null; channel_cursor: z.infer<typeof channelCursor> | null };
export const contract = defineRpcContract({
  widgetLayout: { input: z.null(), output: z.enum(widgetLayouts), tags: () => ["widget-layout"] },
  setWidgetLayout: { input: z.enum(widgetLayouts), output: z.null() },
  listLayout: { input: z.null(), output: z.enum(listLayouts), tags: () => ["list-layout"] },
  setListLayout: { input: z.enum(listLayouts), output: z.null() },
  headerMode: { input: z.null(), output: z.enum(headerModes), tags: () => ["header-mode"] },
  setHeaderMode: { input: z.enum(headerModes), output: z.null() },
  board: { input: z.object({ answer: offset, attention: offset, resolved: offset, chat: thread.optional(), handled: z.boolean().optional() }), output: z.record(signal, section) },
  findWatches: { input: z.object({ url, revision: offset }), output: z.array(z.object({
    id, chat: thread, interval: z.number(), draft: z.boolean(), suspended: z.boolean(), setup_pending: z.boolean().optional(), ended: z.boolean().optional(),
  })) },
  preview: { input: z.object({ id, chat: thread, root: postId.optional(), before: previewCursor.nullish(), channel_cursor: channelCursor.nullish(), revision: offset }),
    output: z.object({ root: previewPost.nullable(), posts: z.array(previewPost).max(30), before: previewCursor.nullable(), channel_cursor: channelCursor.nullable() }),
    tags: () => ["connection"] },
  setWatchAccent: { input: z.object({ id, accent: color.nullable() }), output: z.null() },
  renameWatch: { input: z.object({ id, alias: z.string().trim().max(80) }), output: z.null() },
  setHandled: { input: z.object({ id: cursor, revision: cursor, handled: z.boolean() }), output: z.null() },
  readCard: { input: z.object({ id: cursor, revision: cursor }), output: z.null() },
  setPaused: { input: z.object({ id, suspended: z.boolean() }), output: z.null() },
  check: { input: z.object({ id }), output: z.object({
    outcome: z.enum(["busy", "reviewing", "quiet", "failed"]), problem: z.string().optional() }) },
  inbox: { input: z.object({ chat: thread, before: cursor.optional(), watch: id.optional() }), output: z.object({
    rows: z.array(summary), latest: summary.nullable(), unread: z.number(), more: z.boolean(), child: z.string().nullable(),
  }) },
  summaryLink: { input: z.object({ chat: thread, id: cursor }),
    output: z.object({ link: z.object({ thread, seq: cursor }).nullable() }) },
  openSummary: { input: z.object({ chat: thread, id: cursor }), output: summary.extend({ body: z.string(), draft: z.string() }) },
  sourceServer: { input: z.null(), output: z.string(), tags: () => ["connection"] },
  connection: { input: z.null(), output: connectionState, tags: () => ["connection"] },
  saveConnection: { input: credentials, output: connectionState },
  testConnection: { input: credentials, output: z.object({ username: z.string() }) },
  list: { input: z.null(), output: z.object({ watches: z.array(watch), colors: palette }) },
  colors: { input: z.null(), output: palette },
  unwatch: { input: z.object({ id }), output: z.null() },
  finishSetup: { input: z.object({ id, chat: thread }), output: z.null() },
  create: { input: settings.extend({ url, chat: thread, timezone: z.string().min(1) }), output: z.null() },
  edit: { input: settings.extend({ id, chat: thread.optional() }), output: z.null() },
  color: { input: z.object({ status: signal, color: color.nullable() }), output: z.null() },
});
