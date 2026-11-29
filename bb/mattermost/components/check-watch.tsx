import { useState } from "react";
import { Markdown, useRpc } from "@get-bb/plugin-sdk/app";
import { contract, type Summary, type Watch } from "../contract";
import { useAsyncAction } from "../hooks/use-async-action";
import { checkTime } from "../time";
import { SummaryContent, type OpenSummary } from "./summary-content";

function resultLabel(w: Watch, suppressSourceError: boolean) {
  if (w.paused) return "Наблюдение завершено";
  if (w.suspended) return "На паузе";
  if (!w.schedule) return "Расписание не включено";
  const problem = (!suppressSourceError && w.source_problem) || w.dispatch_problem || w.delivery_problem;
  if (problem) return problem;
  if (w.review_stage === "reading") return "Читаем сообщения…";
  if (w.review_stage === "reviewing") return "Разбираем сообщения…";
  if (w.review_stage === "queued") return "Первый разбор в очереди";
  const checked = w.last_checked_at ?? 0;
  const processed = w.last_processed_at ?? 0;
  if (checked && (w.last_check_quiet ?? (processed > 0 && checked > processed))) return "Проверено " + checkTime.format(checked * 1000) + " · изменений нет";
  if (w.first_review_result && w.first_review_result.at === processed) {
    const result = w.first_review_result;
    return `Сообщений разобрано: ${result.count} · ${result.question ? "Ждут ответа" : "Личного вопроса нет"}`;
  }
  if (processed) {
    const when = checkTime.format(processed * 1000);
    if (w.last_review_notified && w.latest_summary) return "Сводка готова · " + when;
    return "Разобрано " + when + (w.last_review_notified === false ? " · без уведомления" : "");
  }
  return checked ? "Прочитано " + checkTime.format(checked * 1000) : "Ожидает проверки";
}

export function WatchResult({ watch, feedback, suppressSourceError = false, compact = false }: { watch: Watch; feedback: string; suppressSourceError?: boolean; compact?: boolean }) {
  const rpc = useRpc<typeof contract>();
  const [detail, setDetail] = useState<OpenSummary | null>(null);
  const [draft, setDraft] = useState<string>();
  const latest = watch.latest_summary;
  const [older, setOlder] = useState<{ rows: Summary[]; more: boolean }>();
  const history = useAsyncAction(async (before: number) => {
    const page = await rpc.call("inbox", { chat: watch.chat, watch: watch.id, before });
    setOlder(page);
  });
  const [searchedId, setSearchedId] = useState<number>();
  const [receipts, setReceipts] = useState<Record<number, { thread: string; seq: number }>>({});
  const delivered = detail ? receipts[detail.id] : undefined;
  const lookup = useAsyncAction(async (id: number) => {
    const { link } = await rpc.call("summaryLink", { chat: watch.chat, id });
    if (link) setReceipts(current => ({ ...current, [id]: link }));
    setSearchedId(id);
  });
  const open = useAsyncAction(async (id: number) => {
    const summary = await rpc.call("openSummary", { chat: watch.chat, id });
    setDraft(undefined);
    setDetail(summary);
    if (latest?.id === id && latest.thread && latest.seq) {
      const { thread, seq } = latest;
      setReceipts(current => ({ ...current, [id]: { thread, seq } }));
    } else if (summary.draft && !receipts[id]) {
      void lookup.run(id);
    }
  });
  const hasDrafts = latest?.has_draft || watch.older_drafts;
  const hasActivity = !watch.paused && !watch.suspended && (watch.first_review_result || watch.review_stage ||
    watch.source_problem || watch.dispatch_problem || watch.delivery_problem || feedback);
  if (compact && !detail && !older && !hasDrafts && !hasActivity) return null;
  return <>
    <div className="mm-result"><span role="status">{feedback || resultLabel(watch, suppressSourceError)}</span>
      {(latest || detail) && <button type="button" aria-expanded={!!detail} disabled={open.busy} onClick={() => { if (detail) setDetail(null); else if (latest) void open.run(latest.id); }}>
        {detail ? "Свернуть сводку" : latest?.has_draft ? "Открыть черновик" : "Открыть сводку в BB →"}</button>}
      {watch.older_drafts && latest && <button type="button" aria-expanded={!!older} disabled={history.busy}
        onClick={() => { if (older) setOlder(undefined); else void history.run(latest.id); }}>
        {older ? "Свернуть список черновиков" : "Старые черновики"}</button>}
    </div>
    {history.error && <small role="alert">{history.error}</small>}
    {older && <div className="mm-result-detail">
      {older.rows.map(item => <button type="button" key={item.id} disabled={open.busy}
        onClick={() => void open.run(item.id)}>{item.headline} · {checkTime.format(item.created * 1000)}</button>)}
      {older.more && <button type="button" disabled={history.busy}
        onClick={() => void history.run(older.rows.at(-1)!.id)}>Более ранние →</button>}
    </div>}
    {open.error && <small role="alert">{open.error}</small>}
    {detail && <article className="mm-event mm-result-detail"><strong>{detail.headline}</strong>
      {delivered && <Markdown content={`Сообщение в BB · @thread:${delivered.thread}#msg=${delivered.seq}`} />}
      {!delivered && detail.draft && <button type="button" disabled={lookup.busy}
        onClick={() => void lookup.run(detail.id)}>{lookup.busy ? "Ищем сообщение в BB…" : "Найти сообщение в BB"}</button>}
      {!delivered && !lookup.busy && searchedId === detail.id && <small role="status">Сообщение пока недоступно в BB.</small>}
      {lookup.error && <small role="alert">{lookup.error}</small>}
      <SummaryContent detail={detail} source={watch} draft={draft} update={setDraft} /></article>}
  </>;
}
