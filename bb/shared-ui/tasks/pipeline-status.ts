import type { PipelineRun } from "./task-integrations";

type Progress = Pick<
  PipelineRun,
  "step" | "decision" | "presenting" | "atBreakpoint" | "pending" | "issue" | "error" | "warning"
>;

// Legacy runs pause directly at approval. New runs first present the result.
export function legacyApproval(run: Pick<Progress, "step" | "presenting">) {
  return !run.presenting && run.step.slice(run.step.indexOf(":") + 1) === "approval";
}

export function pipelineStatus(run?: Progress) {
  if (!run) return {};
  if (run.issue) return { reason: run.issue.question };
  if (run.pending?.missingReport && !run.pending.submitted) return { reason: "Ход завершён без отчёта" };
  if (run.error) return { reason: run.error };
  if (run.atBreakpoint) return { reason: "Пауза перед этапом" };
  if (run.decision || legacyApproval(run))
    return {
      approval: true,
      reason: run.decision?.plan === false ? "Согласовать результат" : "Согласовать план",
    };
  return { reason: run.warning };
}
