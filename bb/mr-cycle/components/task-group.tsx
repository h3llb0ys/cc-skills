import { useEffect, useState } from "react";
import { experimental_Icon as Icon, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import { pipelineStatus } from "../../shared-ui/tasks/pipeline-status";
import { boardPanel } from "../../shared-ui/tasks/board-tools";
import { isActive, type Card } from "../pipeline";
import { PIPELINE_ICON } from "./icons";
import { TaskCard } from "./task-card";

export function needsAttention(r: Card) {
  return isActive(r) && !!pipelineStatus(r).reason;
}

export function TaskGroup({ runs }: { runs: Card[] }) {
  const nav = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const done = runs.filter((r) => r.step === "done").length;
  const complete = done === runs.length;
  const [open, setOpen] = useState(!complete);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setOpen(!complete), [complete]);
  if (!runs.length) return null;
  const attention = runs.filter(needsAttention).length;
  const count = done ? `${done} из ${runs.length}` : runs.length;
  async function dismiss() {
    setBusy(true);
    setError("");
    try {
      await rpc.call("dismiss_group", { coordinator: runs[0].coordinator, ids: runs.map((r) => r.id) });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="pc pc-group">
      <div className="pc-group-header">
        <button
          className="pc-group-title"
          type="button"
          aria-label={`Задачи ${runs.length}${done ? ", завершено " + count : ""}${attention ? ", нужно внимание " + attention : ""}`}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {complete ? <span aria-hidden>✓</span> : <Icon name={PIPELINE_ICON} />}
          <strong>Задачи</strong>
          <span className="pc-count">{count}</span>
          {attention > 0 && <span className="pc-attention">Ждут тебя · {attention}</span>}
          <Icon name={open ? "ChevronUp" : "ChevronDown"} />
        </button>
        <button type="button" className="pc-all" onClick={() => nav.toPluginPanel(boardPanel.id)}>
          Все задачи →
        </button>
        <button type="button" disabled={busy} title="Скрыть задачи до нового запуска" onClick={dismiss}>
          ×
        </button>
      </div>
      {error && <span role="alert">{error}</span>}
      <div hidden={!open} className="pc-group-items">
        {runs.map((run) => (
          <TaskCard key={run.id} run={run} />
        ))}
      </div>
    </div>
  );
}
