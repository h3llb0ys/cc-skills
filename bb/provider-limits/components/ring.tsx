import { QuotaGauge, formatPercent } from "./quota-gauge";
import { QuotaTooltip } from "./quota-tooltip";
import { periodName } from "./shared";
import { useState, useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { experimental_useProviders, experimental_ProviderIcon as ProviderIcon } from "@get-bb/plugin-sdk/app";
import { remaining, selectedWindows, statusText, type Options, type Row } from "../model";

export function Ring({
  row,
  options,
  updatedAt,
  error,
}: {
  row: Row;
  options: Options;
  updatedAt: number | null;
  error: string | null;
}) {
  const { providers } = experimental_useProviders();
  const provider = providers.find((p) => p.id === row.id);
  const name = row.account ? `${row.account.name} · Starimg` : (provider?.displayName ?? row.id);
  const now = Date.now();
  const windows = selectedWindows(row, options).map((window) => ({
    ...window,
    value: remaining(window, now),
  }));
  const tooltipId = useId();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = tooltip.current;
    if (!node || !anchor) return;
    const position = () => {
      const bottom = window.innerHeight - node.offsetHeight - 8;
      node.style.top = Math.max(8, Math.min(anchor.top, bottom)) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(node);
    return () => observer.disconnect();
  }, [anchor]);
  const stale = Boolean(error) || row.status === "error" || windows.some(({ value }) => value === null);
  const summary = windows.map(
    ({ label, value }) =>
      `${periodName(label)}: ${value === null ? "ожидаем обновления" : `${formatPercent(value)} осталось`}`,
  );
  if (row.status !== "ok") summary.push(statusText[row.status]);

  return (
    <>
      <button
        className="pl-ring"
        style={{ width: options.iconSize, height: options.iconSize }}
        aria-label={`${name}: ${summary.join(", ")}`}
        aria-describedby={anchor ? tooltipId : undefined}
        onMouseEnter={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
        onMouseLeave={(e) => {
          if (!(
            e.relatedTarget instanceof Node && document.getElementById(tooltipId)?.contains(e.relatedTarget)
          )) {
            setAnchor(null);
          }
        }}
        onFocus={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
        onBlur={() => setAnchor(null)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setAnchor(null);
        }}
        onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
      >
        <QuotaGauge windows={windows} star={row.account?.color} stale={stale} />
        {!row.account && (
          <ProviderIcon
            providerKind="agent"
            provider={provider ?? { id: row.id }}
            className="pl-provider-icon"
          />
        )}
        {(stale || row.status !== "ok") && <span className="pl-warning">!</span>}
      </button>
      {anchor &&
        createPortal(
          <div
            className="pl-tooltip"
            data-bb-plugin="provider-limits"
            role="tooltip"
            id={tooltipId}
            style={{ left: anchor.right }}
            onMouseLeave={() => setAnchor(null)}
            ref={tooltip}
          >
            <QuotaTooltip
              historyEnabled={options.historyEnabled}
              {...{ row, name, windows, updatedAt, error }}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
