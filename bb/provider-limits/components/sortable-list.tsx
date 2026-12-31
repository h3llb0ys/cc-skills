import { useState, type DragEvent, type ReactNode } from "react";
import { move, ordered } from "../order";

type Item = { id: string; name: string };
type Target = { id: string; after: boolean };

export function SortableList<T extends Item>({
  items,
  order,
  disabled,
  save,
  children,
}: {
  items: T[];
  order?: string[];
  disabled?: boolean;
  save: (ids: string[]) => Promise<boolean>;
  children: (item: T) => ReactNode;
}) {
  const [source, setSource] = useState<string>();
  const [target, setTarget] = useState<Target>();
  const list = ordered(items, order);
  const ids = list.map((item) => item.id);
  const clear = () => {
    setSource(undefined);
    setTarget(undefined);
  };
  function commit(from: string, to: Target) {
    clear();
    const next = move(ids, from, to.id, to.after, order);
    if (next && !disabled) return save(next);
  }
  function position(e: DragEvent, id: string) {
    const rect = e.currentTarget.getBoundingClientRect();
    return { id, after: e.clientY >= rect.top + rect.height / 2 };
  }
  return (
    <>
      {list.map((item, index) => (
        <div
          key={item.id}
          className="pl-sort-row"
          data-dragging={source === item.id}
          data-drop={target?.id === item.id ? (target.after ? "after" : "before") : undefined}
          onDragOver={(e) => {
            if (!source || disabled) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const to = position(e, item.id);
            if (to.id === source) setTarget(undefined);
            else if (to.id !== target?.id || to.after !== target.after) setTarget(to);
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
              setTarget(undefined);
          }}
          onDrop={(e) => {
            if (!source) return;
            e.preventDefault();
            commit(source, position(e, item.id));
          }}
        >
          {list.length > 1 && !disabled && (
            <button
              type="button"
              className="pl-grip"
              draggable
              aria-label={"Переместить · " + item.name}
              aria-keyshortcuts="ArrowUp ArrowDown"
              title="Перетащите или используйте ↑ и ↓"
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("application/x-provider-limits", "move");
                e.dataTransfer.setDragImage(e.currentTarget.parentElement!, 10, 24);
                setSource(item.id);
              }}
              onDragEnd={clear}
              onKeyDown={(e) => {
                if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                e.preventDefault();
                const after = e.key === "ArrowDown";
                const adjacent = list[index + (after ? 1 : -1)];
                if (!adjacent) return;
                const grip = e.currentTarget;
                commit(item.id, { id: adjacent.id, after })?.then(() => {
                  // The settings fieldset is disabled during autosave.
                  requestAnimationFrame(() => {
                    if (document.activeElement === document.body && grip.isConnected) grip.focus();
                  });
                });
              }}
            >
              ⠿
            </button>
          )}
          {children(item)}
        </div>
      ))}
    </>
  );
}
