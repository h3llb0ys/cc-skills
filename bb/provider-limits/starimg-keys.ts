import { z } from "zod";
import { keySchema, type KeyEdit } from "./model";
import { starimgSession } from "./starimg";

const stored = z.array(keySchema.extend({ accessCode: z.string().trim().min(1) }));

export function readKeys(value?: string) {
  const raw = value?.trim();
  if (!raw) return [];
  if (!raw.startsWith("[")) {
    return [{ id: "starimg", name: "Neon", enabled: true, color: "#22c55e", accessCode: raw }];
  }
  try {
    return stored.parse(JSON.parse(raw));
  } catch {
    throw new Error("Не удалось прочитать список ключей Starimg");
  }
}

export function updateKeys(value: string | undefined, edits: KeyEdit[]) {
  const previous = new Map(readKeys(value).map(k => [k.id, k.accessCode]));
  const keys = edits.map(edit => {
    const accessCode = edit.accessCode?.trim() || previous.get(edit.id);
    if (!accessCode) throw new Error("Введите ключ доступа Starimg");
    return { ...edit, accessCode };
  });
  if (new Set(keys.map(k => k.id)).size !== keys.length ||
      new Set(keys.map(k => k.accessCode)).size !== keys.length) {
    throw new Error("Ключи Starimg не должны повторяться");
  }
  return keys.length ? JSON.stringify(keys) : null;
}

export function starimgAccounts(getSecret: () => Promise<string | undefined>) {
  const sessions = new Map<string, ReturnType<typeof starimgSession>>();
  return async (signal: AbortSignal) => {
    const keys = readKeys(await getSecret());
    return Promise.all(keys.filter(k => k.enabled).map(async key => {
      let session = sessions.get(key.id);
      if (!session) {
        session = starimgSession(async () => key.accessCode);
        sessions.set(key.id, session);
      }
      const row = await session(signal);
      return row && { ...row, id: key.id, account: keySchema.parse(key) };
    }));
  };
}
