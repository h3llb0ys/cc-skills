import { useEffect, useState } from "react";
import { experimental_useRpcQuery, useRpc } from "@get-bb/plugin-sdk/app";
import { contract } from "../contract";

export function ConnectionSettings({ expectedUrl }: { expectedUrl?: string }) {
  const rpc = useRpc<typeof contract>();
  const connection = experimental_useRpcQuery({ contract, method: "connection", input: null });
  const [savedOverride, setSavedOverride] = useState<NonNullable<typeof connection.data> | null>(null);
  const [editedUrl, setUrl] = useState<string | null>(null);
  const [cookie, setCookie] = useState("");
  const [pending, setPending] = useState<"save" | "test" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (connection.data && savedOverride && connection.data.url === savedOverride.url &&
        connection.data.hasCookie === savedOverride.hasCookie) {
      setSavedOverride(null);
    }
  }, [connection.data, savedOverride]);
  const activeConnection = savedOverride ?? connection.data;
  const url = expectedUrl ?? editedUrl ?? activeConnection?.url ?? "";
  const reuse = !!activeConnection?.hasCookie && url.trim().replace(/\/+$/, "") === activeConnection.url;
  async function submit(action: "save" | "test") {
    setPending(action);
    setError("");
    setMessage("");
    try {
      if (action === "test") {
        const result = await rpc.call("testConnection", { url, cookie });
        setMessage("Соединение установлено · @" + result.username);
      } else {
        const saved = await rpc.call("saveConnection", { url, cookie });
        setSavedOverride(saved);
        setCookie("");
        setUrl(null);
        setMessage("Подключение сохранено");
        void connection.refetch();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось выполнить запрос");
    } finally { setPending(null); }
  }
  if (connection.error && !activeConnection) return <div role="alert">Не удалось загрузить настройки подключения. <button onClick={() => void connection.refetch()}>Повторить</button></div>;
  if (!activeConnection) return <p>Загрузка настроек…</p>;
  if (expectedUrl && (activeConnection.envUrl || activeConnection.url) && (activeConnection.envUrl || activeConnection.url) !== expectedUrl)
    return <small>Сохранённое подключение относится к другому серверу.</small>;
  return <form className="mm-ui mm-sheet" onSubmit={e => { e.preventDefault(); void submit("save"); }}>
    {activeConnection.envUrl && (
      <p role="status">
        Активный адрес задан через переменную MM_URL: <code>{activeConnection.envUrl}</code>.
        {activeConnection.envUrl !== activeConnection.url && " Ниже — сохранённый адрес в файле настроек."}
      </p>
    )}
    {activeConnection.envUrlInvalid && (
      <p role="alert">Переменная окружения MM_URL содержит некорректный адрес и блокирует подключение. Исправьте или уберите MM_URL в окружении.</p>
    )}
    {activeConnection.needsRepair && <p role="alert">Проверьте настройки подключения. Введите адрес сервера и cookie заново.</p>}
    <fieldset disabled={pending !== null} className="mm-fields">
      <label className="wide">Адрес сервера Mattermost<input type="url" required readOnly={!!expectedUrl} value={url} placeholder="https://mattermost.example.org"
        onChange={e => { setUrl(e.target.value); setMessage(""); setError(""); }} /></label>
      <label className="wide">Cookie<input type="password" autoComplete="new-password" spellCheck={false}
        placeholder={reuse ? "Сохранена · введите новую для замены" : "MMAUTHTOKEN=…"} value={cookie}
        onChange={e => { setCookie(e.target.value); setMessage(""); setError(""); }} /></label>
      <div className="mm-actions wide"><button type="submit" disabled={!url.trim() || (!cookie.trim() && !reuse)}>Сохранить</button>
        <button type="button" disabled={!url.trim() || (!cookie.trim() && !reuse)} onClick={() => void submit("test")}>
          {pending === "test" ? "Проверяем…" : "Проверить соединение"}</button></div>
    </fieldset>
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </form>;
}
