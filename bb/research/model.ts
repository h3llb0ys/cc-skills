import { z } from "zod";

export const key = z.string().trim().min(1).max(200);
export const status = z.enum(["idea", "active", "review", "waiting", "done", "deferred"]);
export type Status = z.infer<typeof status>;
export const revision = z.number().int().positive();
export const messageSeq = z.number().int().nonnegative();
const fields = z.strictObject({
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().max(800),
  next: z.string().trim().max(400),
  task: z.string().trim().min(1).max(80).nullable(),
  status,
});
export const patch = fields.partial().refine(value => Object.keys(value).length > 0, "Empty patch");
export const createFields = fields.partial().required({ title: true });
const role = z.enum(["source", "research", "implementation", "review"]);
const path = z.string().trim().min(1).max(1024)
  .refine(s => !/[\x00-\x1f\\:]/.test(s) && !s.startsWith("~") &&
    s.split("/").every(p => p !== "" && p !== "." && p !== ".."), "Expected a workspace-relative file");
const thread = z.strictObject({ kind: z.literal("thread"), threadId: key, role });
const report = z.strictObject({ kind: z.literal("report"), threadId: key, path });
const related = z.strictObject({ kind: z.literal("question"), questionId: z.uuid() });
export const link = z.discriminatedUnion("kind", [thread, report, related]);
export type Link = z.infer<typeof link>;
const savedLink = z.discriminatedUnion("kind", [
  thread.extend({ title: z.string().max(300) }),
  report.extend({ environmentId: key }),
]);
export type SavedLink = z.infer<typeof savedLink>;
export const record = fields.extend({
  links: z.array(savedLink),
  decision: z.union([z.literal("manual"), z.strictObject({ threadId: key, messageSeq: messageSeq.optional() })]),
  updatedAt: z.number().int(),
  statusChangedAt: z.number().int(),
});
export const question = record.extend({
  id: z.uuid(), projectId: key, revision, relatedIds: z.array(z.uuid()),
});
export type Question = z.infer<typeof question>;

export function openInThread(rows: Question[], threadId: string) {
  return rows.filter(q => q.status !== "done" && q.status !== "deferred" &&
    q.links.some(l => l.kind === "thread" && l.threadId === threadId));
}

// Expand only direct thread matches. Reports and second-hop neighbors never seed the search.
function oneHop(rows: Question[], matches: (link: Extract<SavedLink, { kind: "thread" }>) => boolean) {
  return new Set(rows.flatMap(q =>
    q.links.some(l => l.kind === "thread" && matches(l)) ? [q.id, ...q.relatedIds] : []));
}

export function search(rows: Question[], { query, threadId, status }: { query?: string; threadId?: string; status?: Status }) {
  const text = query?.trim().toLowerCase();
  const scope = threadId ? oneHop(rows, l => l.threadId === threadId) : null;
  const threads = text ? oneHop(rows, l => l.threadId.toLowerCase().includes(text) || l.title.toLowerCase().includes(text)) : null;
  return rows.filter(q => (!scope || scope.has(q.id)) && (!status || q.status === status)
    && (!text || threads?.has(q.id) || [q.title, q.summary, q.next, q.task].some(s => s?.toLowerCase().includes(text))));
}
