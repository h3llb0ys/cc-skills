import { jiraLinks, issue } from "./task-integrations";
import { addRequest, change, closeRequest, data, taskTag } from "./task-contract";
import { z } from "zod";

const threadId = z.string().min(1).max(100);
export const scopeTag = "companion:project";
export const contract = {
  tasks_issue: {
    input: z.object({ scope: z.string(), key: z.string().max(100) }),
    output: issue.nullable(),
    tags: () => [scopeTag],
  },
  tasks_add: { input: addRequest, output: z.object({ threadId }) },
  tasks_worktrees: {
    input: z.object({ scope: z.string(), ids: z.array(threadId) }),
    output: z.record(threadId, z.string()),
    tags: () => [scopeTag, taskTag],
  },
  tasks_preview: {
    input: z.object({ scope: z.string(), id: z.string(), file: z.string().min(1) }),
    output: z.object({ hostId: z.string(), path: z.string() }).nullable(),
  },
  tasks_appearance: {
    input: z.null(),
    output: z.object({
      mrFirst: z.boolean(),
      mrEnabled: z.boolean(),
      canOpen: z.boolean(),
      jiraMinutes: z.number(),
      instance: z.string().optional(),
    }),
    tags: () => [scopeTag, taskTag],
  },
  tasks_status: {
    input: z.object({ scope: z.string(), keys: z.array(z.string()) }),
    output: z.record(z.string(), issue),
    tags: () => [scopeTag],
  },
  tasks_jira: {
    input: z.object({ scope: z.string(), ids: z.array(threadId) }),
    output: jiraLinks.nullable(),
    tags: () => [taskTag, scopeTag],
  },
  tasks_closed: {
    input: z.object({ scope: z.string(), keys: z.array(z.string().max(100)).max(500) }),
    output: z.array(z.string()),
    tags: () => [taskTag, scopeTag],
  },
  tasks_get: { input: z.null(), output: data, tags: () => [taskTag, scopeTag] },
  tasks_action: { input: change, output: z.null() },
  tasks_close: { input: closeRequest, output: z.null() },
} as const;
export const work = { contract, pluginId: "companion" };
