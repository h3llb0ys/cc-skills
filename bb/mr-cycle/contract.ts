import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { pinInput, pinSchema, pinsTag } from "./board-pins";
import {
  worktreeSchema,
  boardOrigin,
  cardSchema,
  commandSchema,
  launchSchema,
  rerunSchema,
  settingsSchema,
  runSchema,
} from "./pipeline";
import { recipeSchema } from "./routes";
import { cycleSchema } from "./model";

// BB reloads local server entries inside the plugin directory. Keep the wire schema local.
const issue = z.object({
  key: z.string(),
  url: z.string(),
  summary: z.string().optional(),
  workflowStatus: z.object({ id: z.string(), name: z.string(), category: z.string().optional() }).optional(),
});
export const jiraLinks = z.record(z.string(), z.array(issue));
export const previewFile = z.object({ hostId: z.string(), path: z.string() }).nullable();

// Only the read-only Workspace Tools contract. Cleanup bindings are separate.
export const workspaceRpc = defineRpcContract({
  worktreeContexts: {
    input: z.object({ keys: z.array(z.string()).min(1) }),
    output: z.record(z.string(), worktreeSchema.nullable()),
    keyTags: (id: string) => ["worktree-context:" + id],
  },
});
export const cycleTag = (threadId: string) => `cycle:${threadId}`;

// Shared by server.ts and app.tsx: the frontend needs the runtime contract for keyed reads.
export const historyTag = (id: string) => "history:" + id;
export const boardTag = "pipeline";
const rowStatusSchema = runSchema
  .pick({ step: true, updated: true, paused: true, kind: true })
  .extend({ position: z.string().optional() });
export type RowStatus = z.infer<typeof rowStatusSchema>;

const publicRun = cardSchema
  .pick({
    id: true,
    step: true,
    label: true,
    position: true,
    kind: true,
    round: true,
    paused: true,
    stopped: true,
    updated: true,
    error: true,
  })
  .extend({ modeId: z.string(), modeName: z.string() });
export const publicContract = defineRpcContract({
  listModes: {
    input: z.null(),
    output: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        base: recipeSchema.shape.base,
        count: z.number(),
        isDefault: z.boolean(),
      }),
    ),
    tags: () => [boardTag],
  },
  startMode: {
    input: z.object({
      coordinator: runSchema.shape.coordinator,
      request: launchSchema
        .omit({ route: true, mode: true, approved: true, approvedRevision: true })
        .required({ modeId: true, requestId: true }),
    }),
    output: publicRun,
  },
  getRun: { input: z.object({ id: z.string() }), output: publicRun, tags: () => [boardTag] },
  controlRun: { input: z.object({ id: z.string(), action: z.enum(["pause", "resume"]) }), output: publicRun },
});
export const rpcContract = defineRpcContract({
  board_jira: {
    input: z.object({ ids: z.array(z.string()), cached: z.boolean().optional() }),
    output: jiraLinks.nullable(),
  },
  pins: { input: z.null(), output: z.array(pinSchema), tags: () => [pinsTag] },
  pin: { input: pinInput, output: z.string() },
  work_criteria: {
    input: z.object({ scope: z.string(), id: z.string(), file: z.string(), hash: z.string() }),
    output: z.object({ id: z.string(), hash: z.string(), criteria: z.string() }).nullable(),
  },
  runs: { input: z.null(), output: z.array(cardSchema), tags: () => [boardTag] },
  rerunDraft: {
    input: z.object({ id: z.string() }),
    output: rerunSchema,
    tags: ({ id }) => [historyTag(id)],
  },
  history: {
    input: z.object({ id: z.string() }),
    output: runSchema.shape.history,
    tags: ({ id }) => [historyTag(id)],
  },
  row_status: {
    input: z.object({ keys: z.array(z.string()).max(2000) }),
    output: z.record(z.string(), rowStatusSchema.nullable()),
    keyTags: () => [boardTag],
  },
  dismiss_group: {
    input: z.object({ coordinator: runSchema.shape.coordinator, ids: z.array(z.string()).min(1) }),
    output: z.null(),
  },
  by_coordinator: {
    input: z.object({ keys: z.array(z.string()).max(2000) }),
    output: z.record(z.string(), z.array(cardSchema)),
    keyTags: () => [boardTag],
  },
  by_author: {
    input: z.object({ keys: z.array(z.string()).max(2000) }),
    output: z.record(z.string(), cardSchema.nullable()),
    keyTags: () => [boardTag],
  },
  launch: {
    input: z.object({
      coordinator: z.string().min(1),
      request: launchSchema,
      origin: boardOrigin.optional(),
    }),
    output: cardSchema,
  },
  change: { input: commandSchema, output: cardSchema },
  route: {
    input: z.object({ id: z.string() }),
    output: z.object({ recipe: recipeSchema, updated: z.number() }),
    tags: ({ id }) => [historyTag(id)],
  },
  profile: { input: z.null(), output: settingsSchema, tags: () => [boardTag] },
  save_profile: { input: settingsSchema, output: settingsSchema },
  cycle_get: {
    input: z.object({ keys: z.array(z.string()).max(2000) }),
    output: z.record(z.string(), cycleSchema.nullable()),
    keyTags: (key) => [cycleTag(key)],
  },
  cycle_dismiss: {
    input: z.object({ threadId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
});
