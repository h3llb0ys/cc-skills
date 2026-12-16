import { useState } from "react";
import type { Row } from "./task-hooks";
import { rowKeys } from "./board-feed";

function usePreference<T>(name: string, initial: T, valid: (value: unknown) => boolean) {
  const key = "bb.tasks." + name;
  const [value, set] = useState<T>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (valid(saved)) return saved;
    } catch {
      /* Storage may be disabled. */
    }
    return initial;
  });
  return [
    value,
    (next: T) => {
      set(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* Keep this view usable. */
      }
    },
  ] as const;
}

export function useFavorites(scope: string) {
  const [ids, save] = usePreference<string[]>(
    "favorites." + scope,
    [],
    v => Array.isArray(v) && v.every(x => typeof x === "string"),
  );
  const favorite = (row: Row) => rowKeys(row).some(k => k && ids.includes(k));
  function toggleFavorite(row: Row) {
    save(favorite(row) ? ids.filter(id => !rowKeys(row).includes(id)) : [...ids, row.task.id]);
  }
  return { favorite, toggleFavorite };
}

export function PanelWidth() {
  const [width, save] = usePreference("width", 36, v => typeof v === "number" && v >= 28 && v <= 52);
  const clamp = (n: number) => Math.round(Math.min(52, Math.max(28, n)));
  return (
    <div
      className="cb-resize"
      role="separator"
      aria-label="Ширина панели"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={28}
      aria-valuemax={52}
      onDoubleClick={() => save(36)}
      onKeyDown={e => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        save(clamp(width + (e.key === "ArrowLeft" ? 2 : -2)));
      }}
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const list = e.currentTarget.closest(".cb-list")!.getBoundingClientRect();
        save(clamp((100 * (list.right - e.clientX)) / list.width));
      }}
      ref={node => {
        node?.closest<HTMLElement>(".cb-list")?.style.setProperty("--cb-size", width + "%");
      }}
    />
  );
}
