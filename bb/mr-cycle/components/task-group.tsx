import { useState } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { isActive, type Card } from "../pipeline";
import { PIPELINE_ICON } from "./icons";
import { TaskCard } from "./task-card";

export function needsAttention(r: Card) {
  return isActive(r) && !!(r.atBreakpoint || r.issue || r.step === "approval" || r.error || r.warning);
}

export function TaskGroup({ runs }: { runs: Card[] }) {
  const [open, setOpen] = useState(true);
  if (!runs.length) return null;
  const attention = runs.filter(needsAttention).length;
  return (
    <div className="pc pc-group">
      <button
        className="pc-group-title"
        type="button"
        aria-label={`Задачи ${runs.length}${attention ? ", нужно внимание " + attention : ""}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name={PIPELINE_ICON} />
        <strong>Задачи</strong>
        <span className="pc-count">{runs.length}</span>
        {attention > 0 && <span className="pc-attention">Нужно внимание · {attention}</span>}
        <Icon name={open ? "ChevronUp" : "ChevronDown"} />
      </button>
      <div hidden={!open} className="pc-group-items">
        {runs.map((run) => (
          <TaskCard key={run.id} run={run} />
        ))}
      </div>
    </div>
  );
}
