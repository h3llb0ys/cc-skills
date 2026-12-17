import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';

export const checkoutIdentitySchema = z.object({
  gitDir: z.string().min(1),
  worktreeId: z.string().min(1),
});

export const worktreeContextSchema = z.object({
  path: z.string().min(1),
  branch: z.string().nullable(),
  repository: z.string().nullable(),
  baseBranch: z.string().nullable(),
  hostId: z.string().min(1),
});
export type WorktreeContext = z.infer<typeof worktreeContextSchema>;
export const worktreeContextTag = (threadId: string) => `worktree-context:${threadId}`;

export const checkoutProbeSchema = z.union([z.object({ path: z.string().min(1) }), checkoutIdentitySchema]);
export const verifiedCheckoutSchema = checkoutIdentitySchema.extend(
  worktreeContextSchema.pick({ path: true, branch: true, repository: true }).shape,
);
export type CheckoutProbe = z.infer<typeof checkoutProbeSchema>;
export type VerifiedCheckout = z.infer<typeof verifiedCheckoutSchema>;

export const worktreeContextRpc = defineRpcContract({
  worktreeContexts: {
    input: z.object({ keys: z.array(z.string().min(1)).min(1) }),
    output: z.record(z.string(), worktreeContextSchema.nullable()),
    keyTags: key => [worktreeContextTag(key)],
  },
});
