import { useState } from 'react';
import { experimental_Icon as Icon, experimental_useRpcQuery, UrlLink, useComposers } from '@get-bb/plugin-sdk/app';
import { mrKey, mrUrl, rpc, type CiJob, type MergeRequest, type PipelineRef, type PipelineRequest } from './contract';
import { pipelineStatus } from './presentation';

function JobDetails({ input, mr, pipeline, job, jobUrl }: {
  input: PipelineRequest;
  mr: MergeRequest;
  pipeline: PipelineRef;
  job: CiJob;
  jobUrl: string;
}) {
  const { data: trace, isLoading } = experimental_useRpcQuery({
    contract: rpc, method: 'jobTrace', input: { ...input, jobId: job.id }, enabled: !job.trigger,
  });
  const composers = useComposers();
  const [delivery, setDelivery] = useState<'idle' | 'added' | 'failed'>('idle');
  function addToDraft() {
    const composer = composers.find(handle => handle.scope.kind === 'thread' && handle.scope.threadId === input.threadId);
    if (!composer) {
      setDelivery('failed');
      return;
    }
    const context = [
      `Разбери падение CI в MR !${mr.iid}.`,
      `MR: ${mrUrl(mr)}`,
      `Пайплайн #${pipeline.id}, коммит ${pipeline.sha}`,
      `Джоба: ${job.name} (${job.stage})`,
      `GitLab: ${jobUrl}`,
    ];
    if (trace) context.push('', 'Фрагмент вывода джобы:', ...trace.split('\n').map(line => `    ${line}`));
    try {
      composer.insert(context.join('\n'), { at: 'end', block: true });
    } catch {
      setDelivery('failed');
      return;
    }
    setDelivery('added');
    try { composer.focus(); } catch { /* The draft was already updated. */ }
  }

  return <div className="gitlab-ci-details">
    {!job.trigger && (isLoading ? <span>Загружаем лог…</span> : trace ? <pre>{trace}</pre> : <span>Фрагмент лога недоступен.</span>)}
    <div className="gitlab-ci-actions">
      <button type="button" className="gitlab-ci-draft" onClick={addToDraft}
        disabled={isLoading || delivery === 'added'}>Отправить агенту</button>
      {delivery !== 'idle' && <span role="status">{delivery === 'added'
        ? 'Добавлено в черновик' : 'Не удалось открыть черновик треда'}</span>}
    </div>
  </div>;
}

export function Pipeline({ threadId, mr, pipeline }: {
  threadId: string; mr: MergeRequest; pipeline: PipelineRef;
}) {
  const input = { threadId, key: mrKey(mr), pipelineId: pipeline.id };
  const stages = experimental_useRpcQuery({ contract: rpc, method: 'pipelineStages', input });
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<string>();
  const [expandedJob, setExpandedJob] = useState<number>();
  const jobs = experimental_useRpcQuery({ contract: rpc, method: 'pipelineJobs', input, enabled: open });
  const available = stages.data?.stages ?? [];
  const active = available.find(stage => stage.name === selection) ??
    available.find(stage => stage.status === 'failed' || stage.status === 'warning') ?? available[0];
  const hasFailure = (job: CiJob) => job.status === 'failed' || job.status === 'warning';
  const selectedJobs = (jobs.data ?? []).filter(job => !active || job.stage === active.name)
    .sort((a, b) => Number(hasFailure(b)) - Number(hasFailure(a)));
  const projectUrl = `https://${mr.hostname}/${mr.project}/-`;
  const pipelineUrl = `${projectUrl}/pipelines/${pipeline.id}`;

  return <div className="gitlab-ci">
    <div className="gitlab-ci-header">
      <button type="button" className="gitlab-ci-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'ChevronDown' : 'ChevronRight'} /> Pipeline #{pipeline.id}
      </button>
      <div className="gitlab-ci-stages" role="group" aria-label="Этапы пайплайна">
        {available.map(stage => {
          const status = pipelineStatus[stage.status];
          const caption = `${stage.name} · ${status.detail}`;
          return <button key={stage.name} type="button" className={`gitlab-ci-square gitlab-mr-${status.color}`}
            title={caption} aria-label={caption} aria-pressed={open && stage.name === active?.name}
            onClick={() => { setSelection(stage.name); setExpandedJob(undefined); setOpen(true); }} />;
        })}
        {stages.error && <button type="button" className="gitlab-ci-toggle" onClick={() => void stages.refetch()}
          title="Не удалось загрузить этапы">Повторить</button>}
        {stages.data?.truncated && <UrlLink href={pipelineUrl} title="Все этапы в GitLab">…</UrlLink>}
        <UrlLink href={pipelineUrl} className="gitlab-ci-external" title="Открыть пайплайн в GitLab"
          aria-label="Открыть пайплайн в GitLab"><Icon name="ExternalLink" /></UrlLink>
      </div>
    </div>
    {open && <div className="gitlab-ci-jobs">
      {active && <div className="gitlab-ci-stage-label">{active.name}</div>}
      {jobs.isLoading && <div>Загружаем джобы…</div>}
      {jobs.error && <div>Не удалось загрузить джобы. <button type="button" onClick={() => void jobs.refetch()}>Повторить</button></div>}
      {jobs.data && !selectedJobs.length && <div>Детали этапа доступны <UrlLink href={pipelineUrl}>в GitLab</UrlLink>.</div>}
      {selectedJobs.map(job => {
        const status = pipelineStatus[job.status];
        const jobUrl = job.trigger ? pipelineUrl : `${projectUrl}/jobs/${job.id}`;
        const expanded = expandedJob === job.id;
        const linkLabel = job.trigger ? 'Открыть триггерную джобу в пайплайне GitLab' : `Открыть ${job.name} в GitLab`;
        return <div key={job.id}>
          <div className="gitlab-ci-job">
            {hasFailure(job)
              ? <button type="button" className="gitlab-ci-job-name" aria-expanded={expanded}
                  onClick={() => setExpandedJob(expanded ? undefined : job.id)}>
                  <Icon name={expanded ? 'ChevronDown' : 'ChevronRight'} />
                  <span>{job.name}</span>
                </button>
              : <span className="gitlab-ci-job-name">{job.name}</span>}
            <span className={`gitlab-mr-${status.color}`}>{status.label}</span>
            {job.duration !== null && <span className="gitlab-ci-duration">{Math.round(job.duration)} с</span>}
            <UrlLink href={jobUrl} className="gitlab-ci-external" title={linkLabel} aria-label={linkLabel}><Icon name="ExternalLink" /></UrlLink>
          </div>
          {hasFailure(job) && expanded && <JobDetails input={input} mr={mr} pipeline={pipeline} job={job} jobUrl={jobUrl} />}
        </div>;
      })}
    </div>}
  </div>;
}
