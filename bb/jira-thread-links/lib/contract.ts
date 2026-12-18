import { candidateLimit } from './candidates';
import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { hexColorSchema, jiraStatusSchema, sidebarAppearanceInputSchema, sidebarAppearanceSchema, statusIdSchema } from './sidebar-appearance';
import { bindingSchema } from './store';

export const threadIdSchema = z.string().regex(/^thr_[a-z0-9]+(?:_[a-z0-9]+)*$/);

export const issueSchema = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/),
  summary: z.string().max(1000),
  url: z.url({ protocol: /^https$/ }),
  workflowStatus: jiraStatusSchema.optional(),
});

export type Issue = z.infer<typeof issueSchema>;

export const viewSchema = bindingSchema.extend({
  issues: z.array(issueSchema),
  prefix: z.string(),
  currentInstance: z.string().nullable().optional(),
});
export type ThreadBindingView = z.infer<typeof viewSchema>;

export const editSchema = z.object({
  threadId: threadIdSchema,
  expectedRevision: z.number().int().nonnegative(),
  operation: z.enum(['add', 'remove', 'replace']),
  keys: z.array(z.string().max(100)).max(20),
  reason: z.string().min(1).max(500),
  expectedInstance: z.string().nullable().optional(),
});

export const sidebarAppearanceTag = 'sidebar-appearance';

export const jiraBoardSchema = z.object({ id: z.number().int().positive(), name: z.string() });
export const jiraProjectSchema = z.object({ key: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,99}$/), name: z.string() });
const workflowScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('board'), boardId: jiraBoardSchema.shape.id }),
  z.object({ kind: z.literal('project'), projectKey: jiraProjectSchema.shape.key }),
]);
const workflowScopesSchema = z.object({
  instance: z.string().nullable(),
  boards: z.array(jiraBoardSchema).nullable(),
  projects: z.array(jiraProjectSchema).nullable(),
  activeBoardId: jiraBoardSchema.shape.id.nullable(),
});
const workflowCatalogSchema = z.object({ instance: z.string().nullable(), statuses: z.array(jiraStatusSchema), complete: z.boolean() });
export type WorkflowScope = z.infer<typeof workflowScopeSchema>;
export type WorkflowScopes = z.infer<typeof workflowScopesSchema>;
export type WorkflowCatalog = z.infer<typeof workflowCatalogSchema>;

export const rpcContract = defineRpcContract({
  sidebarAppearance: { input: z.null(), output: sidebarAppearanceSchema, tags: () => [sidebarAppearanceTag] },
  saveSidebarAppearance: { input: sidebarAppearanceInputSchema, output: sidebarAppearanceSchema },
  workflowScopes: { input: z.null(), output: workflowScopesSchema },
  workflowStatuses: {
    input: z.object({ instance: z.string(), scope: workflowScopeSchema }).nullable(),
    output: workflowCatalogSchema,
  },
  saveStatusColor: {
    input: z.object({ instance: z.string(), statusId: statusIdSchema, color: hexColorSchema.nullable() }),
    output: sidebarAppearanceSchema,
  },
  candidates: {
    input: z.object({ threadId: threadIdSchema, scanId: z.string().min(1).max(100).optional() }),
    output: z.object({
      candidates: z.array(z.object({ key: z.string(), context: z.string() })).max(candidateLimit),
      truncated: z.boolean(),
    }),
  },
  cancelCandidates: {
    input: z.object({ scanId: z.string().min(1).max(100) }),
    output: z.object({ cancelled: z.boolean() }),
  },
  sidebarLinks: {
    input: z.object({ threadIds: z.array(threadIdSchema).max(200), refreshStatuses: z.boolean().optional() }),
    output: z.record(z.string(), z.array(issueSchema)),
  },
  list: { input: z.object({ threadIds: z.array(threadIdSchema).max(200) }), output: z.record(z.string(), viewSchema) },
  edit: { input: editSchema, output: viewSchema },
  refresh: { input: z.object({ threadId: threadIdSchema }), output: viewSchema.extend({ refreshError: z.string().optional() }) },
});
