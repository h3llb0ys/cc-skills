import React, { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buildThreadTree, getThreadRowsFromTree, threadIdentity, type PickerProject, type PickerThread } from "./thread-tree";
import "./thread-picker.css";

const pageSize = 30;

export function ThreadPicker({ title, threads, projects, status, sourceId, selectedId, eligible, disabled,
  onChoose, onClose, beforeSearch, searchActions, afterSearch }: {
  title: string;
  threads: readonly PickerThread[];
  projects: readonly PickerProject[];
  status: "loading" | "ready" | "error";
  sourceId?: string;
  selectedId?: string;
  eligible?: (thread: PickerThread) => boolean;
  disabled?: boolean;
  onChoose(id: string): void;
  onClose(): void;
  beforeSearch?: ReactNode;
  searchActions?: ReactNode;
  afterSearch?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [rootLimit, setRootLimit] = useState(pageSize);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const search = query.trim().toLowerCase();
  const tree = useMemo(() => buildThreadTree(threads, projects), [threads, projects]);
  const { rows, hasMore } = getThreadRowsFromTree(tree, { sourceId, search, expanded, rootLimit, eligible });
  const titles = new Map<string, number>();
  for (const thread of threads) {
    if (thread.isHidden || thread.isArchived || (eligible && !eligible(thread))) continue;
    titles.set(thread.displayTitle, (titles.get(thread.displayTitle) ?? 0) + 1);
  }

  function toggleChildren(threadId: string) {
    setExpanded(current => {
      const next = new Set(current);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  }

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    searchInput.current?.focus();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} className="cc-thread-picker" aria-label={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.currentTarget === event.target) onClose(); }}>
    <section>
      <header><h2>{title}</h2><button type="button" aria-label="Закрыть" onClick={onClose}>×</button></header>
      {beforeSearch}
      <div className="cc-thread-picker-form">
        <input ref={searchInput} type="search" aria-label="Поиск чата или проекта" placeholder="Поиск чата или проекта"
          value={query} onChange={event => { setQuery(event.target.value); setRootLimit(pageSize); }} />
        {searchActions}
      </div>
      {afterSearch}
      <ul className="cc-thread-picker-targets">
        {rows.map(({ thread, rootProjectId, rootProjectName, otherProjectName, depth, hasChildren }, index) => {
          const isExpanded = expanded.has(thread.id);
          const identity = (titles.get(thread.displayTitle) ?? 0) > 1 ? threadIdentity(thread) : "";
          const detail = [otherProjectName, identity].filter(Boolean).join(" · ");
          const label = [thread.displayTitle, otherProjectName ?? rootProjectName, identity].filter(Boolean).join(" · ");
          return <Fragment key={thread.id}>
            {rows[index - 1]?.rootProjectId !== rootProjectId && <li className="cc-thread-picker-project">{rootProjectName}</li>}
            <li className="cc-thread-picker-row">
              {depth > 0 && <span aria-hidden="true" className="cc-thread-picker-branch" style={{ width: depth * 22 }} />}
              {hasChildren && !search ? (
                <button type="button" className="cc-thread-picker-toggle" aria-expanded={isExpanded}
                  aria-label={(isExpanded ? "Свернуть: " : "Развернуть: ") + thread.displayTitle}
                  onClick={() => toggleChildren(thread.id)}>
                  <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
                </button>
              ) : <span className="cc-thread-picker-toggle" />}
              <button type="button" className="cc-thread-picker-target" title={label} aria-label={label}
                aria-current={thread.id === selectedId || undefined}
                disabled={disabled || thread.id === sourceId || (eligible && !eligible(thread))}
                onClick={() => onChoose(thread.id)}>
                <span>{thread.displayTitle}</span>{detail && <small>{detail}</small>}
              </button>
            </li>
          </Fragment>;
        })}
        {hasMore && <li><button type="button" onClick={() => setRootLimit(current => current + pageSize)}>Показать ещё</button></li>}
      </ul>
      {!rows.length && <p role="status">
        {status === "loading" ? "Загружаю чаты…" : status === "error" ? "Не удалось загрузить чаты" : "Чаты не найдены"}
      </p>}
    </section>
  </dialog>;
}
