import { useEffect, useState } from 'react';
import { experimental_useRpcQuery, experimental_useSidebarThreads } from '@get-bb/plugin-sdk/app';
import { rpcContract } from '../server';
import type { Appearance, Target } from '../lib/appearance';
import { EditorLoader, Glyph } from './editor';
import { decorateHeaders, editEvent } from '../lib/decorate';

let decorator: ReturnType<typeof decorateHeaders> | undefined;
let latest: Record<string, Appearance> = {};

export function mountHeadingAppearance() {
  decorator = decorateHeaders(document);
  decorator.update(latest);
  return () => {
    decorator?.dispose();
    decorator = undefined;
  };
}

export function useAppearances() {
  return experimental_useRpcQuery({ contract: rpcContract, method: 'list', input: null });
}

export function AppearanceUI({ settings = false }: { settings?: boolean }) {
  const query = useAppearances();
  const { projects, sections } = experimental_useSidebarThreads();
  const [editing, setEditing] = useState<Target | null>(null);
  const data = query.data ?? latest;

  useEffect(() => {
    if (!query.data) return;
    latest = query.data;
    decorator?.update(query.data);
  }, [query.data]);

  useEffect(() => {
    if (settings) return;
    const listener = (event: Event) => setEditing((event as CustomEvent<Target>).detail);
    window.addEventListener(editEvent, listener);
    return () => window.removeEventListener(editEvent, listener);
  }, [settings]);

  const targets = [
    ...sections.map(s => ({ key: `section:${s.id}`, name: s.name })),
    ...projects.map(p => ({ key: `project:${p.id}`, name: p.name })),
  ];

  return (
    <div className="section-style-ui" data-bb-plugin="section-style">
      {settings && (
        <>
          <p>Иконки и цвет заголовков стандартного списка BB. Порядок, группировка и высота строк сохраняются.</p>
          <div className="section-style-targets">
            {targets.map(target => (
              <button key={target.key} type="button" onClick={() => setEditing(target)}>
                <span style={{ color: data[target.key]?.color ?? 'inherit' }}>
                  {data[target.key]?.emoji}
                  {data[target.key]?.icon && <Glyph name={data[target.key].icon!} />} {target.name}
                </span>
                <span>Оформление…</span>
              </button>
            ))}
          </div>
          <p className="section-style-hint">
            Также доступно в меню заголовка секции или проекта. Работает со стандартным Thread list.
          </p>
        </>
      )}
      {query.error && settings && (
        <p role="alert">
          Не удалось загрузить оформление: {query.error.message}{' '}
          <button type="button" onClick={() => void query.refetch()}>Повторить</button>
        </p>
      )}
      {editing && (
        <EditorLoader
          key={editing.key}
          target={editing}
          onClose={() => setEditing(null)}
          onSaved={() => void query.refetch()}
        />
      )}
    </div>
  );
}

export function Settings() {
  return <AppearanceUI settings />;
}
