import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { z } from 'zod';
import { hostname, mergeRequest, pipelineRef, projectPath, type Identity, type MergeRequest, type PipelineRef } from './contract';

const exec = promisify(execFile);
const rawMr = z.object({
  iid: z.number().int().positive(),
  title: z.string(),
  source_branch: z.string(),
  target_branch: z.string(),
  state: mergeRequest.shape.state,
  source_project_id: z.number().nullable().optional(),
  target_project_id: z.number().int().positive(),
  web_url: z.string(),
  head_pipeline: z.object({
    id: z.number().optional(),
    iid: z.number().optional(),
    sha: z.string().optional(),
    project_id: z.number().optional(),
    status: z.string(),
    detailed_status: z.object({ group: z.string().optional(), icon: z.string().optional() }).nullish(),
  }).nullish(),
});

function parseRemote(remote: string) {
  const ssh = /^(?:[^@/]+@)?([^:/]+):([^/].*)$/.exec(remote);
  let host: string;
  let path: string;
  if (ssh && !remote.includes('://')) {
    [, host, path] = ssh;
  } else {
    const url = URL.parse(remote);
    if (!url || !['https:', 'ssh:'].includes(url.protocol) || url.port || url.search || url.hash) return null;
    host = url.hostname;
    path = url.pathname;
  }
  const parsedHost = hostname.safeParse(host.toLowerCase());
  const project = projectPath.safeParse(path.replace(/^\//, '').replace(/\.git$/, ''));
  return parsedHost.success && project.success ? { hostname: parsedHost.data, project: project.data } : null;
}

function ciStatus(
  status: string | undefined,
  detail?: { group?: string; icon?: string } | null,
): MergeRequest['pipeline'] {
  switch (status?.toLowerCase()) {
    case 'success':
      return detail?.group === 'success-with-warnings' || detail?.icon === 'status_warning' ? 'warning' : 'passed';
    case 'failed': return 'failed';
    case 'canceled': return 'canceled';
    case 'skipped': return 'skipped';
    case 'manual': case 'blocked': return 'manual';
    case 'created': case 'pending': case 'running': case 'preparing': case 'scheduled':
    case 'waiting_for_resource': case 'waiting_for_callback': case 'canceling':
      return 'pending';
    default: return 'unknown';
  }
}

function summarize(repo: Pick<Identity, 'hostname' | 'project'>, raw: z.infer<typeof rawMr>): MergeRequest {
  const head = raw.head_pipeline;
  const pipeline = head === null ? 'none' : ciStatus(head?.status, head?.detailed_status);
  const ref = head?.project_id === raw.target_project_id ? pipelineRef.safeParse(head) : null;
  const url = URL.parse(raw.web_url);
  const suffix = `/-/merge_requests/${raw.iid}`;
  const canonicalPath = url?.origin === `https://${repo.hostname}` && url.pathname.endsWith(suffix)
    ? projectPath.safeParse(url.pathname.slice(1, -suffix.length)) : null;
  return {
    ...repo, project: canonicalPath?.success ? canonicalPath.data : repo.project,
    projectId: raw.target_project_id, iid: raw.iid, title: raw.title, branch: raw.source_branch,
    target: raw.target_branch, state: raw.state, pipeline,
    ...(ref?.success ? { headPipeline: ref.data } : {}),
  };
}

async function git(path: string, args: string[], signal: AbortSignal) {
  const { stdout } = await exec('git', args, { cwd: path, signal, timeout: 5_000, maxBuffer: 64 * 1024 });
  return stdout.trim();
}

async function symbolicValue(path: string, args: string[], signal: AbortSignal) {
  try {
    return await git(path, args, signal);
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

function taggedError(category: string, message: string) {
  return Object.assign(new Error(message), { category });
}

async function runGlab(host: string, method: 'GET' | 'POST', args: string[], signal: AbortSignal) {
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, GLAB_NO_PROMPT: '1', GITLAB_HOST: host };
    // Use glab's credentials and API configuration for the selected host.
    for (const key of [
      'GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN', 'CI_JOB_TOKEN', 'GLAB_ENABLE_CI_AUTOLOGIN',
      'GITLAB_REPO', 'GITLAB_URI', 'GITLAB_URL', 'GITLAB_API_HOST', 'GITLAB_SUBFOLDER',
      'GLAB_API_PROTOCOL', 'API_PROTOCOL', 'GLAB_DEBUG_HTTP',
    ]) delete env[key];
    const { stdout } = await exec('glab', ['api', '--method', method, '--hostname', host, ...args], {
      cwd: tmpdir(), signal, timeout: 15_000, maxBuffer: 4 * 1024 * 1024,
      env,
    });
    return stdout;
  } catch (error) {
    signal.throwIfAborted();
    const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
    if (err.code === 'ENOENT') throw taggedError('glab_missing', 'glab недоступен на машине окружения.');
    if (err.killed || err.code === 'ETIMEDOUT') throw taggedError('glab_timeout', 'GitLab не ответил вовремя. Проверьте сеть и авторизацию glab.');
    throw taggedError('glab_command_failed', 'GitLab не ответил на запрос. Проверьте доступ и авторизацию glab.');
  }
}

async function gitLabJson(host: string, method: 'GET' | 'POST', args: string[], signal: AbortSignal): Promise<unknown> {
  const stdout = await runGlab(host, method, args, signal);
  try {
    return JSON.parse(stdout);
  } catch {
    throw taggedError('glab_invalid_json', 'GitLab вернул некорректный JSON-ответ.');
  }
}

function readGitLab(host: string, endpoint: string, signal: AbortSignal) {
  return gitLabJson(host, 'GET', [endpoint], signal);
}

async function readPages<T>(host: string, endpoint: string, schema: z.ZodType<T[]>, signal: AbortSignal) {
  const all: T[] = [];
  const pageSize = 100;
  const separator = endpoint.includes('?') ? '&' : '?';
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const items = schema.parse(await readGitLab(host, `${endpoint}${separator}per_page=${pageSize}&page=${page}`, signal));
    all.push(...items);
    if (items.length < pageSize) return all;
  }
}

export async function inspectCheckout({ path, hosts }: { path: string; hosts: string[] }, signal: AbortSignal) {
  try {
    if (await git(path, ['rev-parse', '--is-inside-work-tree'], signal) !== 'true') {
      return null;
    }
  } catch (error) {
    if ((error as { code?: unknown }).code === 128) return null;
    throw error;
  }
  const ref = await symbolicValue(path, ['symbolic-ref', '--quiet', 'HEAD'], signal);
  if (!ref?.startsWith('refs/heads/')) return null;
  const branch = ref.slice('refs/heads/'.length);
  const remotes = (await git(path, ['remote'], signal)).split('\n').filter(Boolean);
  const pushRemote = await symbolicValue(path, ['config', '--get', `branch.${branch}.pushRemote`], signal) ||
    await symbolicValue(path, ['config', '--get', 'remote.pushDefault'], signal);
  const upstream = pushRemote ? null
    : await symbolicValue(path, ['config', '--get', `branch.${branch}.remote`], signal);
  const remote = pushRemote || (upstream === '.' ? null : upstream) ||
    (remotes.length === 1 ? remotes[0] : 'origin');
  if (!remotes.includes(remote)) return null;
  const repo = parseRemote(await git(path, ['remote', 'get-url', '--push', '--', remote], signal));
  if (!repo || !hosts.includes(repo.hostname)) return null;
  return { ...repo, branch };
}

export async function discover({ path, hosts }: { path: string; hosts: string[] }, signal: AbortSignal) {
  const checkout = await inspectCheckout({ path, hosts }, signal);
  if (!checkout) return { active: null, checkout: null, candidates: [] };
  const repo = { hostname: checkout.hostname, project: checkout.project };
  const endpoint = `projects/${encodeURIComponent(repo.project)}/merge_requests?state=opened&source_branch=${encodeURIComponent(checkout.branch)}`;
  const open = await readPages(repo.hostname, endpoint, z.array(rawMr), signal);
  const candidates = open.filter(mr => mr.source_branch === checkout.branch && mr.source_project_id === mr.target_project_id)
    .map(mr => summarize(repo, mr));
  return {
    active: { ...repo, project: candidates[0]?.project ?? repo.project, branch: checkout.branch },
    checkout,
    candidates,
  };
}

export async function details(mr: Identity, signal: AbortSignal) {
  const endpoint = `projects/${mr.projectId}/merge_requests/${mr.iid}`;
  const result = rawMr.parse(await readGitLab(mr.hostname, endpoint, signal));
  if (result.iid !== mr.iid || result.target_project_id !== mr.projectId) throw new Error('GitLab вернул другой MR.');
  return summarize(mr, result);
}

const rawStages = z.object({
  data: z.object({ project: z.object({ pipeline: z.object({
    id: z.string(),
    sha: z.string(),
    stages: z.object({
      nodes: z.array(z.object({
        name: z.string(),
        status: z.string(),
        detailedStatus: z.object({ group: z.string().optional(), icon: z.string().optional() }).nullish(),
      })),
      pageInfo: z.object({ hasNextPage: z.boolean() }),
    }),
  }) }) }),
});

export async function pipelineStages(mr: Identity, pipeline: PipelineRef, signal: AbortSignal) {
  const query = 'query($path: ID!, $iid: ID!) { project(fullPath: $path) { pipeline(iid: $iid) { id sha stages(first: 50) { nodes { name status detailedStatus { group icon } } pageInfo { hasNextPage } } } } }';
  const parsed = rawStages.parse(await gitLabJson(mr.hostname, 'POST', [
    'graphql', '-f', `query=${query}`, '-f', `path=${mr.project}`, '-f', `iid=${pipeline.iid}`,
  ], signal)).data.project.pipeline;
  if (parsed.id !== `gid://gitlab/Ci::Pipeline/${pipeline.id}` || parsed.sha !== pipeline.sha) {
    throw new Error('GitLab вернул другой пайплайн.');
  }
  return {
    stages: parsed.stages.nodes.map(stage => ({ name: stage.name, status: ciStatus(stage.status, stage.detailedStatus) })),
    truncated: parsed.stages.pageInfo.hasNextPage,
  };
}

const rawJob = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  stage: z.string(),
  status: z.string(),
  duration: z.number().nonnegative().nullish(),
  allow_failure: z.boolean(),
});

export async function pipelineJobs(mr: Identity, pipeline: PipelineRef, signal: AbortSignal) {
  const endpoint = `projects/${mr.projectId}/pipelines/${pipeline.id}`;
  const schema = z.array(rawJob);
  const [jobs, triggers] = await Promise.all([
    readPages(mr.hostname, `${endpoint}/jobs`, schema, signal),
    readPages(mr.hostname, `${endpoint}/bridges`, schema, signal).catch(() => {
      // A server without the bridges endpoint can still show its regular jobs.
      signal.throwIfAborted();
      return [];
    }),
  ]);
  const summarizeJob = (job: z.infer<typeof rawJob>, trigger: boolean) => ({
    id: job.id, name: job.name, stage: job.stage, duration: job.duration ?? null, trigger,
    status: job.status === 'failed' && job.allow_failure ? 'warning' as const : ciStatus(job.status),
  });
  return [...jobs.map(job => summarizeJob(job, false)), ...triggers.map(job => summarizeJob(job, true))];
}

export async function jobTrace(mr: Identity, pipeline: PipelineRef, jobId: number, signal: AbortSignal) {
  const endpoint = `projects/${mr.projectId}/jobs/${jobId}`;
  const job = rawJob.extend({ pipeline: z.object({ id: z.number(), sha: z.string() }) })
    .parse(await readGitLab(mr.hostname, endpoint, signal));
  if (job.id !== jobId || job.status !== 'failed' || job.pipeline.id !== pipeline.id ||
      job.pipeline.sha !== pipeline.sha) return null;
  try {
    const trace = await runGlab(mr.hostname, 'GET', [`${endpoint}/trace`], signal);
    const clean = trace
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/^(?:[0-9T:.Z-]+ [0-9]{2}[A-Z][+ ] *)?section_(?:start|end):[^\n]*\n?/gm, '')
      .replace(/\b(?:glpat|gldt|glrt|glptt|glsoat|ghp|gho)-[\w-]+|\bgh[pousr]_[\w-]+/g, '[скрыто]')
      .replace(/(https?:\/\/)[^\s/@]+@/g, '$1[скрыто]@')
      .replace(/((?:authorization|token|password|secret|api[_-]?key)\s*[:=]\s*)[^\r\n]+/gi, '$1[скрыто]')
      .trim();
    return clean.split('\n').slice(-35).join('\n').slice(-3500) || null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}
