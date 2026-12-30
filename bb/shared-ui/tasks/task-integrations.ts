import { z } from "zod";
import { jiraLinks } from "../../companion/board/jira";

// Only fields the board consumes. No runtime imports from optional plugins.
const text = z.string();
const keys = z.object({ keys: z.array(text) });
const link = z.object({
  hostname: text,
  project: text,
  iid: z.number().int().positive(),
  state: text,
  pipeline: text,
  stale: z.boolean(),
});
export type MR = z.infer<typeof link>;
export const pipelineRun = z.object({
  id: text,
  project: text,
  author: text.optional(),
  coordinator: text,
  request: z.object({ key: text, goal: text }),
  profile: z.object({ mode: text }),
  step: text,
  decision: z.object({ plan: z.boolean() }).optional(),
  presenting: z.boolean().optional(),
  atBreakpoint: z.boolean().optional(),
  position: text.optional(),
  label: text.optional(),
  paused: z.boolean(),
  stopped: z.boolean(),
  issue: z.object({ question: text }).optional(),
  error: text.optional(),
  warning: text.optional(),
  pending: z.object({ submitted: z.boolean(), missingReport: z.boolean().optional() }).optional(),
  afterAnswer: text.optional(),
  needsRepeat: z.boolean().optional(),
  continuable: z.boolean().optional(),
  boardOrigin: z.union([z.object({ scope: text, taskId: text }), z.object({ threadId: text })]).optional(),
});
export type PipelineRun = z.infer<typeof pipelineRun>;
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const solo = z.object({
  active: z.boolean(),
  treeOwner: text.nullable().optional(),
  organizationMode: text,
  soloThreads: z.array(text),
});
export const sources = {
  board_jira: { input: z.object({ ids: z.array(text) }), output: jiraLinks.nullable() },
  sidebarAppearance: {
    input: z.null(),
    output: z.object({
      instance: text.optional(),
      color: color.nullable(),
      statusColors: z.record(text, color).optional(),
    }),
    tags: () => ["sidebar-appearance"],
  },
  watchLinks: { input: keys, output: z.record(text, z.literal(true)) },
  refreshLinks: { input: z.object({ threadIds: z.array(text) }), output: z.null() },
  snapshot: {
    input: keys,
    output: z.record(text, z.object({ links: z.array(link) })),
    keyTags: (id: string) => ["snapshot:" + id],
  },
  runs: { input: z.null(), output: z.array(pipelineRun), tags: () => ["pipeline"] },
  cycle_get: {
    input: keys,
    output: z.record(
      text,
      z.object({ stages: z.array(z.object({ status: text })), dismissed: z.boolean() }).nullable(),
    ),
    keyTags: (id: string) => ["cycle:" + id],
  },
  status: {
    input: keys,
    output: z.record(
      text,
      z.object({
        workspace: z
          .object({
            branch: z.object({ currentBranch: text.nullable() }),
            checkout: z.object({ kind: text, headSha: text.nullable().optional() }).optional(),
          })
          .optional(),
      }),
    ),
  },
  linkedWorktrees: {
    input: keys,
    output: z.record(text, z.object({ branch: text, path: text, hostId: text }).nullable()),
    keyTags: (id: string) => ["linked-worktree:" + id],
  },
  labelColors: {
    input: z.null(),
    output: z.object({ worktree: color.nullable(), branch: color.nullable() }),
    tags: () => ["workspace-label-colors"],
  },
  getState: { input: z.null(), output: solo, tags: () => ["solo-state"] },
  setSolo: {
    input: z.object({
      threadIds: z.array(text),
      keepGroups: z.array(text),
      treeOwner: text,
      previousTreeOwner: text.optional(),
    }),
    output: solo,
  },
  stopSolo: { input: z.object({ treeOwner: text }), output: solo },
  open: { input: z.object({ threadId: text, application: z.literal("finder") }), output: z.null() },
} as const;
