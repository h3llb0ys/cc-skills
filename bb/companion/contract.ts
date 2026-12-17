import { contract as tasks, scopeTag } from "../shared-ui/tasks/contract";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { MAX_PROPOSALS, proposal } from "./model";

export { scopeTag };
const threadId = z.string().min(1).max(100);
export const tag = (id: string) => `companion:${id}`;
export const ruleTag = (id: string) => `companion:rules:${id}`;
export const ruleMode = z.enum(["minimal", "adaptive", "full"]);
export const modeLabels = {
  minimal: "Базовые",
  adaptive: "Базовые и недавно прочитанные",
  full: "Все правила",
};
const ruleFile = z.string().max(128).regex(/^(?:AGENTS|CLAUDE|rules\/[a-z0-9-]+)\.md$/);
export const ruleRefresh = z.object({
  at: z.number().int().nonnegative().max(8_640_000_000_000),
  source: z.enum(["startup", "resume", "fork", "clear", "compact"]),
  mode: ruleMode,
  files: z.array(ruleFile).max(128),
  omitted: z.array(ruleFile).max(128),
  bytes: z.number().int().nonnegative(),
});
export const ruleStatus = z.object({ mode: ruleMode, refresh: ruleRefresh.nullable() });

export const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("apply"), ids: z.array(z.string().uuid()).min(1).max(MAX_PROPOSALS) }),
  z.object({ kind: z.literal("remove"), id: z.string().uuid() }),
  z.object({ kind: z.literal("clear") }),
  z.object({ kind: z.literal("add"), text: z.string().trim().min(1).max(280) }),
  z.object({ kind: z.literal("defer"), ids: z.array(z.string().uuid()).max(MAX_PROPOSALS) }),
]);
export const board = z.object({
  proposals: z.array(proposal),
  applying: z.array(z.string()),
  selected: z.array(z.string()),
  error: z.string().nullable(),
});
export const contract = defineRpcContract({
  ...tasks,
  tasks_context: {
    input: z.null(),
    output: z.object({ project: z.string(), root: z.string() }),
    tags: () => [scopeTag],
  },
  rules_get: {
    input: z.object({ keys: z.array(threadId).max(20) }),
    output: z.record(z.string(), ruleStatus.nullable()),
    keyTags: id => [ruleTag(id), tag(id), scopeTag],
  },
  board_get: {
    input: z.object({ keys: z.array(threadId).max(20) }),
    output: z.record(z.string(), board),
    keyTags: id => [tag(id), scopeTag],
  },
  board_action: {
    input: z.object({ threadId, action }),
    output: board,
  },
});
