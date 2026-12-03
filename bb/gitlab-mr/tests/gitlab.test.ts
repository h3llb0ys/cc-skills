import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { details, discover, jobTrace, pipelineJobs, pipelineStages } from '../gitlab';

const project = 'group/repo';
const hostname = 'gitlab.example.com';

test('uses the selected push remote and per-host glab authentication without forwarding process-wide overrides', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bb-gitlab-test-'));
  const env = {
    PATH: `${directory}:${process.env.PATH}`,
    GITLAB_HOST: 'old.example.com',
    GITLAB_TOKEN: 'fixture-token',
    GITLAB_ACCESS_TOKEN: 'fixture-token',
    OAUTH_TOKEN: 'fixture-token',
    CI_JOB_TOKEN: 'fixture-token',
    GLAB_ENABLE_CI_AUTOLOGIN: 'true',
    GITLAB_API_HOST: 'old.example.com',
    GLAB_API_PROTOCOL: 'http',
    GLAB_DEBUG_HTTP: 'true',
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, stdio: 'ignore' });
    git('init', '-q', '-b', 'feature/one');
    git('remote', 'add', 'origin', 'https://gitlab.com/another/repo.git');
    git('remote', 'add', 'publish', 'https://gitlab.com/another/repo.git');
    git('remote', 'set-url', '--push', 'publish', `git@${hostname}:${project}.git`);
    git('config', 'branch.feature/one.remote', 'origin');
    git('config', 'branch.feature/one.pushRemote', 'publish');
    git('config', 'branch.feature/one.merge', 'refs/heads/main');

    const glab = join(directory, 'glab');
    await writeFile(glab, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
assert.deepEqual(args.slice(0, 5), ['api', '--method', args[5] === 'graphql' ? 'POST' : 'GET', '--hostname', 'gitlab.example.com']);
assert.equal(process.env.GITLAB_HOST, 'gitlab.example.com');
for (const key of ['GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN', 'CI_JOB_TOKEN',
  'GLAB_ENABLE_CI_AUTOLOGIN', 'GITLAB_API_HOST', 'GLAB_API_PROTOCOL', 'GLAB_DEBUG_HTTP']) {
  assert.equal(process.env[key], undefined);
}
const mr = {
  iid: 27, title: 'New MR', source_branch: 'feature/one', target_branch: 'main',
  state: 'opened', source_project_id: 42, target_project_id: 42,
  web_url: 'https://gitlab.example.com/group/repo/-/merge_requests/27',
};
const sha = 'a'.repeat(40);
const failed = { id: 21, name: 'lint', stage: 'check', status: 'failed', allow_failure: true, duration: 2 };
const endpoint = args.at(-1);
if (args[5] === 'graphql') {
  assert.ok(args.includes('path=group/repo'));
  const pipelineId = args.includes('iid=5') ? 81 : 82;
  console.log(JSON.stringify({ data: { project: { pipeline: {
    id: 'gid://gitlab/Ci::Pipeline/' + pipelineId, sha,
    stages: { nodes: [
      { name: 'check', status: 'SUCCESS', detailedStatus: { group: 'success-with-warnings' } },
      { name: 'build', status: 'RUNNING' },
    ], pageInfo: { hasNextPage: false } },
  } } } }));
} else if (endpoint.startsWith('projects/42/pipelines/81/jobs?')) {
  if (endpoint.endsWith('per_page=100&page=1')) {
    console.log(JSON.stringify([failed, ...Array.from({ length: 99 }, (_, index) => ({
      ...failed, id: 100 + index, name: 'json ][ text', status: 'success',
    }))]));
  } else {
    assert.ok(endpoint.endsWith('per_page=100&page=2'));
    console.log(JSON.stringify([{ ...failed, id: 22, allow_failure: false }]));
  }
} else if (endpoint === 'projects/42/pipelines/81/bridges?per_page=100&page=1') {
  console.log(JSON.stringify([{ ...failed, id: 23, stage: 'deploy', duration: null }]));
} else if (endpoint === 'projects/42/jobs/21/trace') {
  process.stdout.write('2026-11-27T17:40:34.084700Z 00O+section_start:123:run\\rRun tests\\r\\n');
  console.log('password=fixture-secret');
  console.log('lint failed');
} else if (endpoint === 'projects/42/jobs/21' || endpoint === 'projects/42/jobs/22') {
  const id = Number(endpoint.split('/').at(-1));
  console.log(JSON.stringify({ ...failed, id, pipeline: { id: id === 21 ? 81 : 82, sha } }));
} else if (endpoint.includes('/merge_requests?')) {
  assert.match(args.at(-1), /^projects\\/group%2Frepo\\/merge_requests\\?.*source_branch=feature%2Fone/);
  assert.ok(endpoint.endsWith('per_page=100&page=1'));
  console.log(JSON.stringify([mr]));
} else {
  assert.equal(args.at(-1), 'projects/42/merge_requests/27');
  console.log(JSON.stringify({ ...mr, head_pipeline: {
    id: 81, iid: 5, project_id: 42, sha, status: 'success', detailed_status: { group: 'success-with-warnings' },
  } }));
}
`);
    await chmod(glab, 0o700);
    Object.assign(process.env, env);
    const signal = AbortSignal.timeout(10_000);
    const found = await discover({ path: directory, hosts: [hostname] }, signal);
    assert.deepEqual(found.active, { hostname, project, branch: 'feature/one' });
    assert.deepEqual(found.candidates.map(mr => mr.iid), [27]);
    const mr = await details(found.candidates[0], signal);
    assert.equal(mr.pipeline, 'warning');
    const pipeline = { id: 81, iid: 5, sha: 'a'.repeat(40) };
    assert.deepEqual(mr.headPipeline, pipeline);
    assert.deepEqual(await pipelineStages(mr, pipeline, signal), {
      stages: [{ name: 'check', status: 'warning' }, { name: 'build', status: 'pending' }],
      truncated: false,
    });
    await assert.rejects(pipelineStages(mr, { ...pipeline, iid: 6 }, signal), /другой пайплайн/);
    const jobs = await pipelineJobs(mr, pipeline, signal);
    assert.equal(jobs.length, 102);
    assert.equal(jobs[1].name, 'json ][ text');
    assert.deepEqual(jobs.slice(-2).map(job => [job.status, job.trigger]), [['failed', false], ['warning', true]]);
    assert.equal(await jobTrace(mr, pipeline, 21, signal), 'Run tests\npassword=[скрыто]\nlint failed');
    assert.equal(await jobTrace(mr, pipeline, 22, signal), null);

    git('config', '--unset', 'branch.feature/one.pushRemote');
    git('config', 'branch.feature/one.remote', '.');
    git('remote', 'set-url', 'origin', `https://${hostname}/${project}.git`);
    const fromLocalUpstream = await discover({ path: directory, hosts: [hostname] }, signal);
    assert.deepEqual(fromLocalUpstream.candidates.map(mr => mr.iid), [27]);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
