// Queued runs created before 2.0 or explicitly requested through the compatibility API.
import type { Run, Report } from "./pipeline";
import { getStage, isReviewStage, op } from "./routes";

type QueueEntry = { pending?: unknown; paused: boolean; queuedAt?: number };
export function reviewOrder(a: QueueEntry, b: QueueEntry) {
  return (
    Number(!!b.pending) - Number(!!a.pending) ||
    Number(a.paused) - Number(b.paused) ||
    (a.queuedAt ?? 0) - (b.queuedAt ?? 0)
  );
}
export const checkProduction = (step: string) => step.startsWith("7.") || step === "8";

function queueReview(r: Run) {
  r.kind = "review";
  r.round++;
  r.queuedAt = Date.now();
  return true;
}

export function continueReview(r: Run, doc: boolean, previous: string | undefined, skip: Report["skip"]) {
  if (r.kind === "review") {
    r.kind = "resolve";
    r.queuedAt = undefined;
    return true;
  }
  if (doc || isReviewStage(r)) {
    if (r.kind === "work") return queueReview(r);
    const changed = previous !== r.revision;
    const rounds = getStage(r)?.rounds;
    const repeat = rounds
      ? r.round < rounds
      : doc
        ? r.round < r.profile.rounds
        : op(r.step) === "6" && (r.round < 2 || (r.round === 2 && changed));
    if (repeat && !skip) return queueReview(r);
    if (changed) {
      r.warning = "Последние правки после вердикта ревьюер не проверял.";
      r.history.at(-1)!.warning = r.warning;
    }
  }
  return false;
}

export function repeatTests(route: string[], index: number) {
  const first = route.findIndex((id) => id.startsWith("7."));
  if (first >= 0 && first <= index && checkProduction(route[index])) return route[first];
}
