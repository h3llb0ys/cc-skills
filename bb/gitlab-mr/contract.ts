import { defineRpcContract } from '@get-bb/plugin-sdk';
import { z } from 'zod';

const threadId = z.string().regex(/^thr_[a-zA-Z0-9_-]+$/);
const keys = z.object({ keys: z.array(threadId).max(50) });
export const hostname = z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/i);
export const projectPath = z.string().regex(/^[\w.-]+(?:\/[\w.-]+)+$/).refine(
  path => path.split('/').every(part => part !== '.' && part !== '..'),
);
export const identity = z.object({
  hostname,
  project: projectPath,
  projectId: z.number().int().positive(),
  iid: z.number().int().positive(),
});
const positiveId = z.number().int().positive();
export const pipelineRef = z.object({
  id: positiveId,
  iid: positiveId,
  sha: z.string().regex(/^[a-f0-9]{40,64}$/),
});
export const ciStatus = z.enum(['passed', 'warning', 'failed', 'pending', 'manual', 'canceled', 'skipped', 'none', 'unknown']);
const ciStage = z.object({ name: z.string(), status: ciStatus });
const ciJob = z.object({
  id: positiveId,
  name: z.string(),
  stage: z.string(),
  status: ciStatus,
  duration: z.number().nonnegative().nullable(),
  trigger: z.boolean(),
});
export type PipelineRef = z.infer<typeof pipelineRef>;
export type CiJob = z.infer<typeof ciJob>;
export const mergeRequest = identity.extend({
  title: z.string(),
  branch: z.string(),
  target: z.string(),
  state: z.enum(['opened', 'closed', 'merged', 'locked']),
  pipeline: ciStatus,
  headPipeline: pipelineRef.optional(),
});
export const checkoutIdentity = z.object({
  environmentId: z.string(),
  hostId: z.string(),
  path: z.string(),
  hostname,
  project: projectPath,
  branch: z.string(),
});
export const snapshot = z.object({
  links: z.array(mergeRequest.extend({ hostId: z.string(), stale: z.boolean() })),
  candidates: z.array(mergeRequest.extend({ hostId: z.string() })),
  candidatesCheckout: checkoutIdentity.optional(),
  active: z.object({ hostname, project: projectPath, branch: z.string() }).nullable(),
  notice: z.string().nullable(),
});
export type CheckoutIdentity = z.infer<typeof checkoutIdentity>;
export type MergeRequest = z.infer<typeof mergeRequest>;
export type Identity = z.infer<typeof identity>;
export type Snapshot = z.infer<typeof snapshot>;
export const mrKey = ({ hostname, projectId, iid }: Identity) => `${hostname}/${projectId}!${iid}`;
export const mrUrl = ({ hostname, project, iid }: Identity) => `https://${hostname}/${project}/-/merge_requests/${iid}`;

export const snapshotTag = (id: string) => `snapshot:${id}`;
export const pipelineTag = (id: string) => `pipeline:${id}`;
const pipelineRequest = z.object({ threadId, key: z.string().max(1024), pipelineId: positiveId });
export type PipelineRequest = z.infer<typeof pipelineRequest>;
const hostPipelineRequest = z.object({ mr: identity, pipeline: pipelineRef });
export const rpc = defineRpcContract({
  snapshot: {
    input: z.object({ keys: z.array(threadId) }), output: z.record(threadId, snapshot),
    keyTags: id => [snapshotTag(id)],
  },
  refreshLinks: {
    input: z.object({ threadIds: z.array(threadId).min(1).max(50) }), output: z.null(),
  },
  watchLinks: {
    input: z.object({ keys: z.array(threadId) }), output: z.record(threadId, z.literal(true)),
  },
  watch: {
    input: keys, output: z.record(threadId, z.literal(true)),
  },
  pipelineStages: {
    input: pipelineRequest,
    output: z.object({ stages: z.array(ciStage), truncated: z.boolean() }),
    tags: ({ threadId: id }) => [pipelineTag(id)],
  },
  pipelineJobs: {
    input: pipelineRequest,
    output: z.array(ciJob),
    tags: ({ threadId: id }) => [pipelineTag(id)],
  },
  jobTrace: {
    input: pipelineRequest.extend({ jobId: positiveId }),
    output: z.string().nullable(),
  },
  choose: {
    input: z.object({ threadId, key: z.string().max(1024) }),
    output: z.boolean(),
  },
});

export const worker = defineRpcContract({
  checkout: {
    input: z.object({ path: z.string(), hosts: z.array(hostname) }),
    output: snapshot.shape.active,
  },
  discover: {
    input: z.object({ path: z.string(), hosts: z.array(hostname) }),
    output: z.object({
      active: snapshot.shape.active,
      checkout: snapshot.shape.active.optional(),
      candidates: z.array(mergeRequest),
    }),
  },
  pipelineStages: { input: hostPipelineRequest, output: rpc.pipelineStages.output },
  pipelineJobs: { input: hostPipelineRequest, output: rpc.pipelineJobs.output },
  jobTrace: {
    input: hostPipelineRequest.extend({ jobId: positiveId }),
    output: rpc.jobTrace.output,
  },
  details: {
    input: z.object({ mr: identity }),
    output: mergeRequest,
  },
});
