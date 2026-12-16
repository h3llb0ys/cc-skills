import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { pinInput, pinSchema, pinsTag } from "./board-pins";
import { boardOrigin, cardSchema, commandSchema, launchSchema, profileSchema, runSchema } from "./pipeline";
import { cycleSchema } from "./model";

// BB reloads local server entries inside the plugin directory. Keep the wire schema local.
const issue = z.object({
  key: z.string(),
  url: z.string(),
  summary: z.string().optional(),
  workflowStatus: z.object({ id: z.string(), name: z.string(), category: z.string().optional() }).optional(),
});
export const jiraLinks = z.record(z.string(), z.array(issue));

export const cycleTag = (threadId: string) => `cycle:${threadId}`;

// Shared by server.ts and app.tsx: the frontend needs the runtime contract for keyed reads.
export const historyTag = (id: string) => "history:" + id;
export const boardTag = "pipeline";
const rowStatusSchema = runSchema
  .pick({ step: true, updated: true, paused: true, kind: true })
  .extend({ position: z.string().optional() });
export type RowStatus = z.infer<typeof rowStatusSchema>;

export const rpcContract = defineRpcContract({
  board_jira: { input: z.object({ ids: z.array(z.string()) }), output: jiraLinks.nullable() },
  pins: { input: z.null(), output: z.array(pinSchema), tags: () => [pinsTag] },
  pin: { input: pinInput, output: z.string() },
  runs: { input: z.null(), output: z.array(cardSchema), tags: () => [boardTag] },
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
  profile: { input: z.null(), output: profileSchema, tags: () => [boardTag] },
  save_profile: { input: profileSchema, output: profileSchema },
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
