import { canonicalUrl, jiraKey } from "./task-integrations";

export function draftTask(raw: string, instance?: string) {
  const title = raw.trim();
  const url = canonicalUrl(title);
  const key = (url?.split("/").at(-1) ?? title).toUpperCase();
  if (jiraKey.test(key)) {
    if (url && (!instance || url.toUpperCase() !== (instance + "/browse/" + key).toUpperCase()))
      return { error: "Нужна ссылка из подключённой Jira или ключ задачи." };
    return { key, jira: true };
  }
  if (/^[a-z][\w+.-]*:\/\//i.test(title)) return { error: "Вставь ссылку Jira вида /browse/KEY-123." };
  const local = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60).replace(/^-|-$/g, "");
  return { key: local, jira: false };
}

export function firstMessage(project: string, key: string, existing: boolean) {
  const id = [project, key].filter(Boolean).join("/");
  return existing ? `Открой контекст задачи ${id} в Companion.` : `Зарегистрируй задачу ${id} в Companion. Без начала реализации.`;
}
