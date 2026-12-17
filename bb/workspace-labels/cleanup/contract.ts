import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { checkoutIdentitySchema, checkoutProbeSchema, verifiedCheckoutSchema } from '../worktree-context-contract';

export const actionSchema = z.enum(['archive', 'delete']);
const worktreeIdentitySchema = checkoutIdentitySchema.extend({
  branch: z.string().min(1),
});
export const linkedWorktreeSchema = worktreeIdentitySchema.extend({
  path: z.string().min(1),
  hostId: z.string().min(1),
  defaultBranch: z.string().min(1),
  baseBranch: z.string().min(1),
});
export type LinkedWorktree = z.infer<typeof linkedWorktreeSchema>;
export const worktreeTag = (threadId: string) => `linked-worktree:${threadId}`;
export const worktreeHistoryTag = 'worktree-history';
const worktreeState = z.enum(['available', 'removed', 'unavailable']);
const worktreeRow = z.object({
  key: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  repository: z.string().nullable(),
  sourceId: z.string(),
  sourceTitle: z.string().nullable(),
  state: worktreeState,
  blockedReason: z.string().nullable(),
});
export type WorktreeRow = z.infer<typeof worktreeRow>;

export const targetSchema = z.object({
  path: z.string().min(1),
  defaultBranch: z.string().min(1),
  baseBranch: z.string().min(1),
  managed: z.boolean().optional(),
  expected: worktreeIdentitySchema.optional(),
});
export const inspectionSchema = z.object({
  path: z.string(),
  gitDir: z.string(),
  worktreeId: z.string(),
  branch: z.string().nullable(),
  head: z.string(),
  baseRef: z.string(),
  files: z.array(z.string()),
  fileCount: z.number().int().nonnegative(),
  commits: z.array(z.string()),
  unmergedCount: z.number().int().nonnegative(),
  unmergedFingerprint: z.string(),
  fingerprint: z.string(),
});
export type Target = z.infer<typeof targetSchema>;
export type Inspection = z.infer<typeof inspectionSchema>;
export type CleanupAction = z.infer<typeof actionSchema>;

export const pendingBranchSchema = z.object({
  gitDir: z.string().min(1),
  worktreeId: z.string().min(1),
  path: z.string().min(1),
  branch: z.string().min(1),
  baseBranch: z.string().min(1),
  defaultBranch: z.string().min(1),
  expectedHead: z.string().min(1),
});
export type PendingBranch = z.infer<typeof pendingBranchSchema>;

export const hostCleanup = defineRpcContract({
  resolveCheckout: {
    input: checkoutProbeSchema,
    output: verifiedCheckoutSchema.nullable(),
    experimental_retryable: true,
  },
  identify: {
    input: z.object({
      repo: z.string().min(1), path: z.string().min(1), baseBranch: z.string().min(1),
      expectedBranch: z.string().min(1).optional(),
    }),
    output: linkedWorktreeSchema.omit({ hostId: true }),
    experimental_retryable: true,
  },
  worktreePathsInUse: {
    input: z.object({ path: z.string(), candidates: z.array(z.string()).max(200), excludeRoot: z.boolean().optional() }),
    output: z.array(z.string()),
    experimental_retryable: true,
  },
  worktreePathMissing: {
    input: z.object({ path: z.string().min(1) }),
    output: z.boolean(),
    experimental_retryable: true,
  },
  worktreeStates: {
    input: z.object({ paths: z.array(z.object({
      key: z.string(), path: z.string(), expected: worktreeIdentitySchema.optional(),
    })).max(50) }),
    output: z.record(z.string(), worktreeState),
    experimental_retryable: true,
  },
  inspect: { input: targetSchema, output: inspectionSchema, experimental_retryable: true },
  inspectBranch: {
    input: pendingBranchSchema,
    output: inspectionSchema.nullable(),
    experimental_retryable: true,
  },
  removeCheckout: {
    input: z.object({ target: targetSchema, inspection: inspectionSchema, force: z.boolean() }),
    output: z.boolean(),
  },
  removeBranch: {
    input: z.object({ inspection: inspectionSchema, force: z.boolean() }),
    output: z.boolean(),
  },
});

const threadRequest = z.object({ threadId: z.string(), action: actionSchema });
const worktreeRequest = z.object({ threadId: z.string(), action: z.literal('worktree'), worktreeKey: z.string().min(1) });
const request = z.union([threadRequest, worktreeRequest]);
const confirmation = z.object({
  token: z.string(), discardFiles: z.boolean(), discardCommits: z.boolean(),
  confirmDelete: z.boolean(), confirmArchive: z.boolean().optional(),
});
export type CleanupRequestInput = z.infer<typeof request>;
const preview = z.object({
  path: z.string().nullable(),
  title: z.string(),
  inspection: inspectionSchema.nullable(),
  nativeLifecycle: z.object({ relatedThreadCount: z.number().int().nonnegative() }).nullable(),
  group: z.object({
    relatedTitles: z.array(z.string()),
    worktrees: z.array(inspectionSchema),
    managedWorkspace: z.boolean(),
  }).optional(),
  token: z.string(),
});
const outcome = z.object({
  state: z.enum(['done', 'failed']),
  message: z.string(),
});
export type Preview = z.infer<typeof preview>;

export const cleanupRpc = defineRpcContract({
  worktreeHistory: {
    input: z.object({ threadId: z.string() }),
    output: z.array(worktreeRow),
    tags: () => [worktreeHistoryTag],
  },
  linkedWorktrees: {
    input: z.object({ keys: z.array(z.string().min(1)).min(1) }),
    output: z.record(z.string(), linkedWorktreeSchema.nullable()),
    keyTags: key => [worktreeTag(key)],
  },
  prepare: { input: request, output: preview },
  execute: {
    input: z.union([threadRequest.extend(confirmation.shape), worktreeRequest.extend(confirmation.shape)]),
    output: outcome,
  },
});
