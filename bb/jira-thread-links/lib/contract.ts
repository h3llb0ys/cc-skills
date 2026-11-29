import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { sidebarAppearanceSchema } from './sidebar-appearance';
import { bindingSchema } from './store';

export const threadIdSchema = z.string().regex(/^thr_[a-z0-9]+(?:_[a-z0-9]+)*$/);

export const issueSchema = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9_]*-[1-9]\d*$/),
  summary: z.string().max(1000),
  url: z.string().url().refine(url => new URL(url).protocol === 'https:'),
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

export const rpcContract = defineRpcContract({
  sidebarAppearance: { input: z.null(), output: sidebarAppearanceSchema, tags: () => [sidebarAppearanceTag] },
  saveSidebarAppearance: { input: sidebarAppearanceSchema, output: sidebarAppearanceSchema },
  candidates: {
    input: z.object({ threadId: threadIdSchema, scanId: z.string().min(1).max(100).optional() }),
    output: z.object({
      candidates: z.array(z.object({ key: z.string(), context: z.string() })).max(100),
      truncated: z.boolean(),
    }),
  },
  cancelCandidates: {
    input: z.object({ scanId: z.string().min(1).max(100) }),
    output: z.object({ cancelled: z.boolean() }),
  },
  sidebarLinks: {
    input: z.object({ threadIds: z.array(threadIdSchema).max(200) }),
    output: z.record(z.string(), z.array(issueSchema)),
  },
  list: { input: z.object({ threadIds: z.array(threadIdSchema).max(200) }), output: z.record(z.string(), viewSchema) },
  edit: { input: editSchema, output: viewSchema },
  refresh: { input: z.object({ threadId: threadIdSchema }), output: viewSchema },
});
