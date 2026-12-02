import { ColorPalette } from "../../shared-ui/color-palette";
import { ThreadPicker } from "../../shared-ui/thread-picker";
import { threadIdentity, type PickerThread } from "../../shared-ui/thread-tree";
import { useEffect, useId, useRef, useState } from "react";
import { experimental_Icon as Icon, experimental_useRpcQuery, experimental_useSidebarThreads, useBbNavigate, useSdk, useBbContext, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { activeSummaryThread } from "./watch-action";
import { contract, watchTitle, type Watch, type WatchSettings } from "../contract";

function canReceive(thread: PickerThread) {
  return !thread.isArchived && !thread.isHidden && !!thread.environment?.id;
}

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
  const initial = useRef(watch).current;
  const rpc = useRpc<typeof contract>();
  const nav = useBbNavigate();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { projects = [], status, threads } = experimental_useSidebarThreads();
  const currentChat = initial?.chat || threadId;
  const context = useBbContext();
  const targets = threads.filter(canReceive);
  const [choosingThread, setChoosingThread] = useState(false);
  const targetLabel = useId();
  const [selectedChat, setSelectedChat] = useState<string>();
  const chat = selectedChat ?? currentChat ?? targets.find(t => t.id === context.threadId)?.id ?? "";
  const [destination, setDestination] = useState(watch?.destination ?? "chat");
  const target = targets.find(t => t.id === chat);
  const chatTitle = target?.displayTitle ?? chat;
  const targetHint = target && targets.some(t => t.id !== target.id && t.displayTitle === chatTitle)
    ? threadIdentity(target) : "";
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
  const [accentDraft, setAccent] = useState<string | null>();
  const accent = accentDraft === undefined ? watch?.accent ?? null : accentDraft;
  useEffect(() => {
    const url = source.trim();
    const timer = window.setTimeout(() => setLookupUrl(/^https:\/\//i.test(url) && URL.canParse(url) ? url : ""), 350);
    return () => window.clearTimeout(timer);
  }, [source]);
  const presets = ["Все новые сообщения", "Ждут моего ответа", "Блокеры и решения"];
  return <><form aria-label={watch ? "Настройки подписки" : "Новая подписка"} className="mm-sheet" onSubmit={async event => {
    event.preventDefault();
    if (duplicate || !chat) return;
    const data = new FormData(event.currentTarget);
    const end = String(data.get("until"));
    setError("");
    setSaving(true);
    try {
      const settings: WatchSettings = { interval: Number(data.get("interval")), rule: String(data.get("rule")),
        destination, ...(accentDraft !== undefined && { accent: accentDraft }),
        push: initial && push === (initial.push ?? "") ? initial.push : push.trim() || null, draft: data.has("draft"),
        until: initial && end === localDate(initial.until) ? initial.until : end ? Math.floor(new Date(end).getTime() / 1000) : null };
      const colorOnly = initial && accentDraft !== undefined && chat === initial.chat
        && destination === (initial.destination ?? "chat") && settings.interval === initial.interval
        && settings.rule === initial.rule && settings.draft === initial.draft
        && push === (initial.push ?? "") && end === localDate(initial.until);
      if (watch && colorOnly) await rpc.call("setWatchAccent", { id: watch.id, accent: accentDraft });
      else if (watch) await rpc.call("edit", { ...settings, id: watch.id, ...(chat !== initial?.chat && { chat }) });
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
      <label>Интервал, минуты<input name="interval" type="number" min="1" required defaultValue={initial?.interval ?? 10} /></label>
      <div className="wide mm-thread-target">
        <span id={targetLabel}>Куда присылать</span>
        <button type="button" aria-labelledby={targetLabel} aria-describedby={targetLabel + "-value"} aria-haspopup="dialog" aria-expanded={choosingThread}
          title={targetHint ? chatTitle + " · " + targetHint : chatTitle}
          onClick={() => setChoosingThread(true)}>
          <span id={targetLabel + "-value"}>{chatTitle || "Выбери тред BB"}{targetHint && <small> · {targetHint}</small>}</span>
          <Icon name="ChevronDown" aria-hidden />
        </button>
      </div>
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
      <label className="mm-check wide"><input type="checkbox" name="draft" defaultChecked={initial?.draft} />Готовить черновик ответа</label>
      <div className="wide mm-accent-field" role="group" aria-label="Цвет подписки">
        <span>Цвет подписки</span>
        <ColorPalette color={accent} onChange={setAccent} resetLabel="Без цвета" />
        <div className="mm-accent-preview" aria-label="Предпросмотр цвета подписки">
          <div className="mm-watch-accent" style={{ borderInlineStartColor: accent ?? undefined }}>
            {watch?.kind === "channel" ? "#" : "↳"} {watch ? watchTitle(watch) : "Новая подписка"}
          </div>
        </div>
      </div>
      <details className="wide mm-advanced">
        <summary>Дополнительно <small>· {until ? "До " + until.replace("T", " ") : "Без срока"} · {push.trim() ? "Push: " + push.trim() : "Push выключен"}</small></summary>
        <label>Следить до (местное время)<input type="datetime-local" name="until" value={until} onChange={e => setUntil(e.target.value)} /></label>
        <label>Когда отправлять push<input name="push" placeholder="Выключен" value={push} onChange={e => setPush(e.target.value)} /></label>
      </details>
    </fieldset>
    {saving && !watch && <p role="status">Читаем сообщения из Mattermost, затем включаем проверки в BB.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="mm-actions"><button disabled={saving || duplicate || !chat} type="submit">{saving ? (watch ? "Сохраняем…" : "Подключаем…") : watch ? "Сохранить" : "Создать подписку"}</button><button disabled={saving} type="button" onClick={close}>Отмена</button></div>
  </form>
  {choosingThread && <ThreadPicker title="Куда присылать" threads={threads} projects={projects} status={status}
    selectedId={chat} eligible={canReceive} onClose={() => setChoosingThread(false)}
    onChoose={id => { setSelectedChat(id); setChoosingThread(false); }} />}
  </>;
}
