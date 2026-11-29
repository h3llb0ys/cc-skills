import * as Menu from "@radix-ui/react-dropdown-menu";
import type { WidgetLayout } from "../settings";
import { CompactLine, WidgetRows } from "./widget-layout";
import { groupWatches } from "../group-watches";
import { useAsyncAction } from "../hooks/use-async-action";
import { useEffect, useState } from "react";
import { experimental_useSidebarThreads, experimental_Icon as Icon, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { contract, defaults, watchTitle, type Watch } from "../contract";
import { WatchAction } from "./watch-action";
import { WatchEditor } from "./watch-editor";
import { OpenSource } from "./open-source";
import { WatchResult } from "./check-watch";
import { PauseWatch } from "./pause-watch";
import { WatchMarker, type Colors } from "./status";
import type { useSubscriptions } from "../hooks/use-subscriptions";

type Detail = { kind: "edit" | "remove" | "rename"; id: string } | { kind: "create"; id?: never } | null;

function RemoveWatch({ watch, cancel, removed }: { watch: Watch; cancel(): void; removed(): void }) {
  const rpc = useRpc<typeof contract>();
  const { run: remove, busy: pending, error } = useAsyncAction(async () => {
    await rpc.call("unwatch", { id: watch.id });
    removed();
  });
  return <div className="mm-sheet" role="group" aria-label="Подтверждение удаления">
    <span>Удалить подписку «{watchTitle(watch)}»{watch.schedule ? " и её автоматизацию в BB" : ""}?</span>
    <div className="mm-actions">
      <button type="button" disabled={pending} onClick={() => void remove()}>{pending ? "Удаляем…" : "Удалить"}</button>
      <button type="button" disabled={pending} onClick={cancel}>Отмена</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function FinishSetup({ watch, refresh }: { watch: Watch; refresh: () => Promise<unknown> }) {
  const rpc = useRpc<typeof contract>();
  const { run: activate, busy, error } = useAsyncAction(async () => {
    await rpc.call("finishSetup", { id: watch.id, chat: watch.chat });
    await refresh();
  });
  return <div className="mm-actions">
    <button disabled={busy} onClick={() => void activate()}>{busy ? "Включаем…" : "Включить расписание"}</button>
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function SubscriptionList({ query, threadId, layout, grouped = false, sharedProblems, rows = query.data?.watches ?? [] }: { query: ReturnType<typeof useSubscriptions>; threadId?: string; grouped?: boolean; sharedProblems?: Set<string>; layout?: WidgetLayout; rows?: Watch[] }) {
  const nav = useBbNavigate();
  const { threads } = experimental_useSidebarThreads();
  const [detail, setDetail] = useState<Detail>(null);
  const creating = detail?.kind === "create";
  const colors = query.data?.colors ?? defaults;
  const names = new Map(threads.map(t => [t.id, t.displayTitle]));

  function closeDetail(opened: Detail) {
    setDetail(current => current === opened ? null : current);
    void query.refetch();
  }

  function row(w: Watch) {
    return <WatchRow key={w.id} w={w} selected={detail?.id === w.id ? detail.kind : null} setDetail={setDetail} close={() => closeDetail(detail)}
      suppressSourceError={sharedProblems?.has(w.id) ?? false}
      layout={layout} chatTitle={grouped || layout ? undefined : names.get(w.chat) ?? w.chat} colors={colors} refresh={query.refetch} />;
  }
  return <section className="mm-ui">
    <header className="mm-create-bar">
      {threadId && <button className="mm-all-watches" onClick={() => nav.toPluginPanel("subscriptions", { subPath: "list" })}>Все подписки</button>}
      <button type="button" className="mm-icon" aria-label="Добавить подписку" title="Добавить подписку"
        aria-expanded={creating} disabled={creating} onClick={() => setDetail({ kind: "create" })}>
        <Icon name="Plus" className="mm-action-glyph" aria-hidden />
      </button>
    </header>
    {creating && <WatchEditor threadId={threadId} close={() => closeDetail(detail)} />}
    {query.error && <div role="alert">Ошибка загрузки подписок <button onClick={() => void query.refetch()}>Повторить</button></div>}
    {!rows.length && !creating && !query.error && <p>{query.isLoading ? "Загрузка…" : "Подписок пока нет. Нажми «+», чтобы добавить канал или ветку."}</p>}
    {layout ? <WidgetRows rows={rows} layout={layout} row={row} /> : grouped ? [...groupWatches(rows)].map(([id, items]) => <details key={id} open><summary>{names.get(id) ?? id} · {items.length}</summary>{items.map(row)}</details>) : rows.map(row)}
  </section>;
}


function WatchRow({ layout, w, selected, setDetail, close, colors, chatTitle, refresh, suppressSourceError }: {
  layout?: WidgetLayout; w: Watch; selected: "edit" | "remove" | "rename" | null; setDetail(value: Detail): void; colors: Colors;
  chatTitle?: string; suppressSourceError: boolean; close(): void; refresh(): Promise<unknown>;
}) {
  const rpc = useRpc<typeof contract>();
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const check = useAsyncAction(async () => {
    setFeedback("");
    try {
      const result = await rpc.call("check", { id: w.id });
      await refresh();
      const outcomes = { busy: "Проверка уже идёт", reviewing: "Идёт разбор", quiet: "Изменений нет" };
      setFeedback(result.outcome === "failed" ? result.problem || "Проверка не удалась" : outcomes[result.outcome]);
    } catch (err) { setFeedback(String(err)); }
  });
  const checkStatus = check.busy ? "Проверяем…" : feedback;
  const title = watchTitle(w);
  const originalTitle = watchTitle({ ...w, alias: undefined });
  const rename = useAsyncAction(async (alias: string) => {
    await rpc.call("renameWatch", { id: w.id, alias });
    close();
  });
  const renameItem = <Menu.Item onSelect={() => setDetail({ kind: "rename", id: w.id })}>Переименовать для себя</Menu.Item>;
  const edit = () => setDetail({ kind: "edit", id: w.id });
  const remove = () => setDetail({ kind: "remove", id: w.id });
  const sourceActions = <><PauseWatch watch={w} name={title || w.url} /><OpenSource watch={w} /></>;
  const checkDisabled = check.busy || w.paused || w.suspended;
  return <div className={layout ? "mm-compact" : "mm-item"} data-suspended={!!w.suspended && !w.paused}>{layout ? <CompactLine w={w} layout={layout} colors={colors} feedback={checkStatus}
    title={<WatchAction watch={w} className="mm-main mm-compact-name" onEdit={edit}><span title={originalTitle}>{title}</span></WatchAction>}
    actions={<>{sourceActions}
      <Menu.Root modal={false}><Menu.Trigger asChild><button className="mm-more" aria-label={"Действия: " + title}>···</button></Menu.Trigger>
        <Menu.Portal><Menu.Content className="mm-open-menu mm-actions-menu" align="end" sideOffset={4}>
          <Menu.Item disabled={checkDisabled} onSelect={() => void check.run()}>Проверить сейчас</Menu.Item>
          <Menu.Item onSelect={edit}>Настроить подписку</Menu.Item>
          {renameItem}
          <Menu.Item onSelect={remove}>Удалить подписку</Menu.Item>
        </Menu.Content></Menu.Portal></Menu.Root></>} /> : <><div className="mm-line">
    <WatchAction watch={w} className="mm-main" onEdit={edit}>
      <span className="mm-title"><strong title={originalTitle}>{title}</strong><small>{w.kind === "channel" ? "Канал" : "Ветка"}</small>
        {!w.suspended && <WatchMarker watch={w} colors={colors} />}</span>
      <span className="mm-meta">{w.channel && (w.kind !== "channel" || title !== w.channel) && `#${w.channel} · `}{w.interval} мин
        {chatTitle && ` · BB: ${chatTitle}`}</span>
      {!w.suspended && w.push_problem && <span className="mm-meta">Push ожидает доставки</span>}
    </WatchAction>
    <button type="button" className="mm-icon" title="Проверить сейчас" aria-label={`Проверить сейчас: ${title}`}
      disabled={checkDisabled} onClick={() => void check.run()}>
      <Icon name="RefreshCw" aria-hidden /></button>
    {sourceActions}
    <button className="mm-icon" title="Настроить подписку" aria-label={`Настройки: ${title}`}
      onClick={() => setDetail(selected === "edit" ? null : { kind: "edit", id: w.id })}>
      <svg viewBox="0 0 24 24" className="mm-action-glyph" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden="true">
        <path d="M3 7h18M3 17h18" />
        <circle cx="9" cy="7" r="2.5" /><circle cx="15" cy="17" r="2.5" />
      </svg>
    </button>
    <button type="button" className="mm-icon" title="Удалить подписку" aria-label={`Удалить подписку: ${title}`}
      onClick={remove}><Icon name="Trash2" className="mm-action-glyph" aria-hidden /></button>
    <Menu.Root modal={false}><Menu.Trigger asChild><button className="mm-icon" aria-label={"Действия: " + title}>···</button></Menu.Trigger>
      <Menu.Portal><Menu.Content className="mm-open-menu mm-actions-menu" align="end" sideOffset={4}>{renameItem}</Menu.Content></Menu.Portal>
    </Menu.Root>
  </div>
    <WatchResult key={w.chat} watch={w} feedback={checkStatus} suppressSourceError={suppressSourceError} /></>}
    {layout && <WatchResult key={w.chat} compact watch={w}
      feedback={check.busy ? checkStatus : ""} suppressSourceError={suppressSourceError} />}
    {selected === "rename" && <form className="mm-sheet" onSubmit={event => {
      event.preventDefault();
      void rename.run(String(new FormData(event.currentTarget).get("alias")));
    }}>
      <label>Имя в BB<input name="alias" defaultValue={w.alias} placeholder={originalTitle} maxLength={80} autoFocus /></label>
      <small>Исходное название · {originalTitle}</small>
      <div className="mm-actions"><button disabled={rename.busy}>Сохранить</button>
        <button type="button" disabled={rename.busy} onClick={() => setDetail(null)}>Отмена</button></div>
      {rename.error && <p role="alert">{rename.error}</p>}
    </form>}
    {w.setup_pending && !w.paused && <FinishSetup watch={w} refresh={refresh} />}
    {selected === "remove" && <RemoveWatch watch={w} cancel={() => setDetail(null)}
      removed={close} />}
    {selected === "edit" && w.paused && <p>Наблюдение завершено · {w.rule}</p>}
    {selected === "edit" && !w.paused && <WatchEditor watch={w} close={close} />}
  </div>;
}
