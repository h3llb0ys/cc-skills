import { useEffect, useState } from "react";
import {
  experimental_FilePreview as FilePreview,
  experimental_Icon as Icon,
  experimental_useRpcQuery,
  experimental_useSidebarThreads,
  Markdown,
  useBbNavigate,
  type ExperimentalLiveFileTarget,
  type PluginFileOpenerProps,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { ReviewResult, useRunCommand } from "./task-actions";
import { rpcContract } from "../contract";
import { pendingDecision, nextStops, type Card, type Command } from "../pipeline";

export const planOpener = "pipeline-plan";

function targetFor(
  author: PluginSidebarThread | undefined,
  path: string,
): ExperimentalLiveFileTarget | undefined {
  if (!path.startsWith("/")) return;
  const env = author?.environment;
  if (env?.id && env.path && path.startsWith(env.path + "/"))
    return { kind: "workspace", environmentId: env.id, path: path.slice(env.path.length + 1) };
  if (author?.host) return { kind: "host", hostId: author.host.id, path };
}

export function approvalAction(run: Card): Omit<Command, "id"> | undefined {
  if (run.stopped || (run.approval && !run.decision)) return;
  const decision = pendingDecision(run);
  const revision = decision?.plan ? run.revision : decision?.file?.revision;
  if (decision && (!decision.plan || revision))
    return {
      action: "approve",
      receipt: decision.receipt,
      revision,
      value: "Пользователь подтвердил результат в BB",
    };
  if (!run.revision) return;
  if (run.profile.stop === "plan" && nextStops(run).includes("local"))
    return {
      action: "continue",
      stop: "local",
      revision: run.revision,
      value: "Пользователь выбрал в BB «Согласовать и реализовать»",
    };
}

function approvalFile(run: Card) {
  return run.decision ? run.decision.file : run.plan;
}

function documentTarget(threads: readonly PluginSidebarThread[], run: Card, path: string) {
  const actor = run.documentThreads?.[path] ?? run.author;
  return targetFor(
    threads.find((t) => t.id === actor),
    path,
  );
}

export function Documents({ run, compact = false }: { run: Card; compact?: boolean }) {
  const { threads } = experimental_useSidebarThreads();
  const nav = useBbNavigate();
  const [failed, setFailed] = useState("");
  const task = run.links.find((p) => p.endsWith("/TASK.md"));
  const files = [run.decision?.file?.path, run.plan?.path, run.specPath, task, ...run.links].filter(
    (p): p is string => !!p,
  );
  const paths = [...new Set(files)];
  if (!paths.length) return null;
  return (
    <div className={compact ? "pc-doc" : "pc-links"}>
      {(compact ? paths.filter((p) => p.startsWith("/")).slice(0, 1) : paths).map((path) => {
        const target = documentTarget(threads, run, path);
        const plan = path === run.plan?.path;
        const name = plan
          ? "План"
          : path === run.specPath
            ? "Спецификация"
            : path === task
              ? "Задача"
              : path.split("/").pop();
        if (!target) return compact ? null : <span key={path}>{path}</span>;
        return (
          <button
            key={path}
            type="button"
            title={path}
            aria-label={"Открыть · " + name}
            onClick={() => {
              const opened = nav.experimental_openFilePreview({
                target,
                location: null,
                ...(path === approvalFile(run)?.path && approvalAction(run) && { opener: planOpener }),
              });
              setFailed(opened ? "" : path);
            }}
          >
            <Icon name="FileText" />
            <span>{compact ? name : path.split("/").pop()}</span>
          </button>
        );
      })}
      {failed && (
        <span role="alert" title={failed}>
          Не удалось открыть файл
        </span>
      )}
    </div>
  );
}

export function BoardDecision({ run }: { run: Card }) {
  const { busy, error, submit } = useRunCommand(run);
  const action = approvalAction(run);
  if (!action || !approvalFile(run)) return null;
  return (
    <div className="pc pc-flex tp-decision">
      <Documents run={run} compact />
      <button
        type="button"
        className="pc-primary"
        disabled={busy || !!run.issue}
        onClick={() => void submit(action)}
      >
        Согласовать
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

// BB calls this opener only for documents opened from Task Pipeline.
export function PlanPreview({ path, source, Original }: PluginFileOpenerProps) {
  const { data } = experimental_useRpcQuery({ contract: rpcContract, method: "runs", input: null });
  const { threads } = experimental_useSidebarThreads();
  const matches = (data ?? []).flatMap((run) => {
    const file = approvalFile(run);
    if (!file || !approvalAction(run)) return [];
    const target = documentTarget(threads, run, file.path);
    if (!target || target.path !== path || target.kind !== source.kind) return [];
    const sameSource =
      target.kind === "workspace"
        ? target.environmentId === source.environmentId
        : target.kind === "host" && target.hostId === source.experimental_hostId;
    return sameSource ? [{ run, target }] : [];
  });
  if (matches.length !== 1) return <Original />;
  const [{ run, target }] = matches;
  return (
    <FilePreview
      target={target}
      renderPreview={({ content }) => (
        <PlanBody key={run.id + (run.decision?.receipt ?? run.revision)} run={run} content={content} />
      )}
    />
  );
}

function PlanBody({ run, content }: { run: Card; content: string }) {
  const [verified, setVerified] = useState<{ text: string; hash: string }>();
  const { busy, error, setError, submit } = useRunCommand(run);
  const action = approvalAction(run)!;
  useEffect(() => {
    let current = true;
    setError("");
    async function check() {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
      const hash = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
      if (current) setVerified({ text: content, hash });
    }
    void check().catch(() => {
      if (current) setError("Не удалось проверить редакцию документа.");
    });
    return () => {
      current = false;
    };
  }, [content, setError]);
  const hash = verified?.text === content ? verified.hash : undefined;
  const file = approvalFile(run)!;
  const valid = hash === file.revision && hash === action.revision;
  const disabled = busy || !!run.issue;
  return (
    <div className="pc-plan-preview">
      <div className="pc pc-flex">
        <strong>{run.request.key}</strong>
        <span className="pc-sub">
          {run.decision ? run.label : "План"} · {file.revision.slice(0, 10)}
        </span>
        <button
          type="button"
          className="pc-primary"
          disabled={!valid || disabled}
          onClick={() => void submit(action)}
        >
          {action.action === "continue" ? "Согласовать и реализовать" : "Согласовать"}
        </button>
        {action.action === "approve" && <ReviewResult preview run={run} act={submit} disabled={disabled} />}
        {run.issue && <span>Сначала ответьте на вопрос в задаче.</span>}
        {hash && !valid && <span role="alert">Файл изменился. Повторите проверку документа.</span>}
        {error && <span role="alert">{error}</span>}
      </div>
      <div className="pc-page">
        <Markdown content={content} />
      </div>
    </div>
  );
}
