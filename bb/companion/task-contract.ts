import { z } from "zod";

const strings = z.array(z.string());
export const task = z.object({
  id: z.string(),
  project: z.string(),
  key: z.string(),
  parent: z.string(),
  summary: z.string(),
  title: z.string(),
  next: z.string(),
  stage: z.string(),
  updated: z.string(),
  problem: z.string(),
  version: z.string(),
  documentHash: z.string(),
  file: z.string(),
  docs: strings,
  links: strings,
  suggestions: strings,
});
export type Task = z.infer<typeof task>;

const id = z.string().min(1).max(255);
const selected = z.object({ id, version: id });
export const segment = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u;
export const addRequest = z.object({
  scope: id,
  requestId: id,
  project: z.string().max(100).regex(segment),
  key: z.string().max(100).regex(segment),
  title: z.string().trim().min(1).max(500),
  mode: z.enum(["existing", "new", "child"]),
  threadId: id.optional(),
  parent: selected.optional(),
  version: id.optional(),
  message: z.string().trim().max(2000).optional(),
});
export type AddRequest = z.infer<typeof addRequest>;
const common = { scope: id, threadId: id };
export const change = z.object({ ...common, action: z.enum(["account", "bind", "detach"]), id: id.optional() });
export const closeRequest = z.object({
  ...common,
  items: z.array(selected).min(1).max(100),
  worktree: z.string().min(1).optional(),
});
export const taskInput = z.object({
  action: z.enum(["context", "sync", "begin_add", "begin_close", "finish_close"]),
  scope: id.optional(),
  project: id.optional(),
  key: id.optional(),
  jobId: z.string().uuid().optional(),
  results: z
    .array(z.object({ id, closed: z.boolean(), note: z.string().max(400) }))
    .max(100)
    .optional(),
});
export const fallback = z.object({
  id,
  displayTitle: z.string(),
  status: z.string(),
  hasPendingInteraction: z.boolean(),
  queuedWork: z.string(),
  isArchived: z.boolean(),
});
export const data = z.object({
  scope: id,
  project: id,
  root: id,
  tasks: z.array(task),
  projects: strings,
  bindings: z.record(z.string(), strings),
  detached: z.record(z.string(), strings).optional(),
  account: z.string(),
  closing: strings,
  adding: z.object({ id, threadId: id }).optional(),
  results: strings,
  resultThread: z.string(),
  retry: z.array(selected).optional(),
  threads: z.array(fallback),
});
export type BoardAction = z.infer<typeof change>;
export type BoardData = z.infer<typeof data>;
export type CloseRequest = z.infer<typeof closeRequest>;
export type TaskInput = z.infer<typeof taskInput>;
export const taskTag = "companion:tasks";

export function hasWork(thread: { status: string; queuedWork?: string | null }) {
  return !["idle", "error"].includes(thread.status) || thread.queuedWork === "waiting";
}
