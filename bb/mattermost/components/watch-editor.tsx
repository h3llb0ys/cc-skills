import { useEffect, useState } from "react";
import { experimental_Icon as Icon, experimental_useRpcQuery, experimental_useSidebarThreads, useBbNavigate, useSdk, useBbContext, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { activeSummaryThread } from "./watch-action";
import { contract, type Watch, type WatchSettings } from "../contract";

function localDate(seconds: number | null) {
  if (seconds === null) return "";
  const date = new Date(seconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function SharedDestination({ chat, title }: { chat: string; title: string }) {
  const nav = useBbNavigate();
  const sdk = useSdk();
  const query = experimental_useRpcQuery({ contract, method: "inbox", input: { chat } });
  const child = query.data?.child;
  const [active, setActive] = useState<string>();
  useEffect(() => {
    let current = true;
    setActive(undefined);
    void activeSummaryThread(sdk, chat, child).then(id => { if (current) setActive(id); });
    return () => { current = false; };
  }, [chat, child, sdk]);
  if (active && active === child) return <button type="button" onClick={() => nav.toThread(active)}>Открыть «Сводки Mattermost» →</button>;
  return <small>{query.data && !child ? `Первая сводка создаст сабтред в «${title}».` : `Сводки придут в общий сабтред выбранного чата «${title}».`}</small>;
}

export function WatchEditor({ watch, threadId, close }: { watch?: Watch; threadId?: string; close(): void }) {
  const rpc = useRpc<typeof contract>();
  const nav = useBbNavigate();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { status, threads } = experimental_useSidebarThreads();
  const currentChat = watch?.chat || threadId;
  const context = useBbContext();
  const targets = threads.filter(t => !t.isArchived && !t.isHidden && t.environment?.id);
  const [selectedChat, setSelectedChat] = useState<string>();
  const chat = selectedChat ?? currentChat ?? targets.find(t => t.id === context.threadId)?.id ?? "";
  const titleCounts = new Map<string, number>();
  for (const t of targets) titleCounts.set(t.displayTitle, (titleCounts.get(t.displayTitle) ?? 0) + 1);
  const [destination, setDestination] = useState(watch?.destination ?? "chat");
  const chatTitle = targets.find(t => t.id === chat)?.displayTitle ?? chat;
  const [rule, setRule] = useState(watch?.rule ?? "Все новые сообщения");
  const [source, setSource] = useState("");
  const [lookupUrl, setLookupUrl] = useState("");
  const [lookupRevision, setLookupRevision] = useState(0);
  useRealtime("changed", () => { if (!watch && lookupUrl) setLookupRevision(revision => revision + 1); });
  const matches = experimental_useRpcQuery({ contract, method: "findWatches",
    input: { url: lookupUrl, revision: lookupRevision }, enabled: !watch && !!lookupUrl });
  const existing = source.trim() === lookupUrl && !matches.error ? matches.data ?? [] : [];
  const duplicate = existing.some(item => item.chat === chat && (item.ended || !item.setup_pending));
  const [until, setUntil] = useState(localDate(watch?.until ?? null));
  const [push, setPush] = useState(watch?.push ?? "");
  useEffect(() => {
    const url = source.trim();
    const timer = window.setTimeout(() => setLookupUrl(/^https:\/\//i.test(url) && URL.canParse(url) ? url : ""), 350);
    return () => window.clearTimeout(timer);
  }, [source]);
  const presets = ["Все новые сообщения", "Ждут моего ответа", "Блокеры и решения"];
  return <form aria-label={watch ? "Настройки подписки" : "Новая подписка"} className="mm-sheet" onSubmit={async event => {
    event.preventDefault();
    if (duplicate) return;
    const data = new FormData(event.currentTarget);
    const end = String(data.get("until"));
    setError("");
    setSaving(true);
    try {
      const settings: WatchSettings = { interval: Number(data.get("interval")), rule: String(data.get("rule")),
        destination,
        push: String(data.get("push")).trim() || null, draft: data.has("draft"),
        until: end ? Math.floor(new Date(end).getTime() / 1000) : null };
      if (watch) await rpc.call("edit", { ...settings, id: watch.id, ...(chat !== watch.chat && { chat }) });
      else await rpc.call("create", { ...settings, url: String(data.get("url")).trim(),
        chat, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      close();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setSaving(false); }
  }}>
    <fieldset disabled={saving} className="mm-fields">
      {!watch && <label className="wide">Ссылка на канал или ветку Mattermost<input name="url" type="url" value={source} onChange={e => setSource(e.target.value)} required autoFocus /></label>}
      {existing.length > 0 && <section className="wide mm-duplicate" aria-label="Эта ссылка уже отслеживается">
        <small>Эта ссылка уже отслеживается</small>
        {existing.map(item => <div className="mm-line" key={item.id}>
          <span className="mm-main"><strong>{targets.find(t => t.id === item.chat)?.displayTitle ?? item.chat}</strong>
            <small>{item.interval} мин{item.draft && " · с черновиком"}{item.ended ? " · завершено" : item.suspended && " · на паузе"}</small></span>
          <button type="button" className="mm-icon" aria-label="Открыть тред BB" title="Открыть тред BB"
            onClick={() => nav.toThread(item.chat)}><Icon name="ArrowUpRight" aria-hidden /></button>
        </div>)}
        {duplicate && <small>Выбери другой тред BB, чтобы добавить получателя.</small>}
      </section>}
      <label>Интервал, минуты<input name="interval" type="number" min="1" required defaultValue={watch?.interval ?? 10} /></label>
      <label className="wide">Куда присылать<select name="chat" required value={chat} onChange={e => setSelectedChat(e.target.value)}>
        {!currentChat && <option value="">Выбери тред BB</option>}
        {chat && !targets.some(t => t.id === chat) && <option value={chat}>{chat}</option>}
        {targets.map(t => <option key={t.id} value={t.id}>{t.displayTitle}{titleCounts.get(t.displayTitle)! > 1 && ` · ${t.environment?.name || t.projectId} · ${t.id}`}</option>)}
      </select></label>
      {status === "error" && <small className="wide" role="alert">Не удалось загрузить список тредов BB.</small>}
      {status === "loading" && <small className="wide" role="status">Загружаем треды BB…</small>}
      {status === "ready" && !targets.length && !currentChat && <small className="wide">Открой тред BB с рабочим окружением, чтобы получать сводки.</small>}
      <div className="wide mm-destination"><div className="mm-segment" role="group" aria-label="Место доставки">
        <button type="button" aria-pressed={destination === "chat"} onClick={() => setDestination("chat")}>В этот тред</button>
        <button type="button" aria-pressed={destination === "shared"} onClick={() => setDestination("shared")}>В сабтред сводок</button>
      </div>
        {chat && (destination === "shared" ? <SharedDestination key={chat} chat={chat} title={chatTitle} />
          : <small>Сводки придут прямо в «{chatTitle}».</small>)}
      </div>
      <label className="wide">Когда сообщать<select value={presets.includes(rule) ? rule : "custom"}
        onChange={e => setRule(e.target.value === "custom" ? "" : e.target.value)}>
        {presets.map(p => <option key={p}>{p}</option>)}<option value="custom">Своё правило</option>
      </select></label>
      {presets.includes(rule) ? <input type="hidden" name="rule" value={rule} /> :
        <label className="wide">Полное правило<textarea required name="rule" value={rule} onChange={e => setRule(e.target.value)} /></label>}
      <label className="mm-check wide"><input type="checkbox" name="draft" defaultChecked={watch?.draft} />Готовить черновик ответа</label>
      <details className="wide mm-advanced">
        <summary>Дополнительно <small>· {until ? "До " + until.replace("T", " ") : "Без срока"} · {push.trim() ? "Push: " + push.trim() : "Push выключен"}</small></summary>
        <label>Следить до (местное время)<input type="datetime-local" name="until" value={until} onChange={e => setUntil(e.target.value)} /></label>
        <label>Когда отправлять push<input name="push" placeholder="Выключен" value={push} onChange={e => setPush(e.target.value)} /></label>
      </details>
    </fieldset>
    {saving && !watch && <p role="status">Читаем сообщения из Mattermost, затем включаем проверки в BB.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="mm-actions"><button disabled={saving || duplicate || (!watch && !threadId && !targets.length)} type="submit">{saving ? (watch ? "Сохраняем…" : "Подключаем…") : watch ? "Сохранить" : "Создать подписку"}</button><button disabled={saving} type="button" onClick={close}>Отмена</button></div>
  </form>;
}
