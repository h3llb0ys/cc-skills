import { z } from "zod";
import type { Row } from "./model";

const site = "https://ai.starimg.ru";
const count = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.int().nonnegative());
const telemetry = z.object({
  ok: z.literal(true),
  balance: z.object({ ok: z.literal(true), token_limit: count, used_tokens: count }),
});

// One in-memory session per configured key. Never send cookies across redirects.
export function starimgSession(getKey: () => Promise<string | undefined>) {
  const cookies = new Map<string, string>();

  async function request(path: string, signal: AbortSignal, body?: URLSearchParams) {
    const headers = { Cookie: [...cookies.values()].join("; "), Origin: site };
    const response = await fetch(site + path, {
      method: body ? "POST" : "GET", headers, body, signal, redirect: "error",
    });
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(";");
      cookies.set(pair.split("=")[0], pair);
    }
    return response;
  }

  return async (parent: AbortSignal): Promise<Row | null> => {
    const base = { id: "starimg", plan: null, windows: [] };
    const signal = AbortSignal.any([parent, AbortSignal.timeout(15000)]);
    try {
      let response = cookies.size ? await request("/telemetry", signal) : null;
      if (!response || response.status === 401) {
        cookies.clear();
        const accessCode = (await getKey())?.trim();
        if (!accessCode) return null;
        const page = await request("/", signal);
        const csrf = (await page.text()).match(/name="csrf_token" value="([^"]+)"/)?.[1];
        if (!page.ok || !csrf) throw new Error();
        const login = await request("/", signal, new URLSearchParams({
          csrf_token: csrf, access_code: accessCode, lang: "ru",
        }));
        await login.body?.cancel();
        response = login.ok ? await request("/telemetry", signal) : login;
      }
      if (response.status === 401) {
        cookies.clear();
        return { ...base, status: "unauthenticated" };
      }
      if (!response.ok) throw new Error();
      const { token_limit: total, used_tokens: used } = telemetry.parse(await response.json()).balance;
      if (!total) throw new Error();
      return { ...base, status: "ok", windows: [{
        label: "Токены", usedPercent: used * 100 / total, resetsAt: null, tokens: { total, used },
      }] };
    } catch {
      return { ...base, status: "error" };
    }
  };
}
