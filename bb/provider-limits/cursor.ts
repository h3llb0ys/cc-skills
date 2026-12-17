import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import { z } from "zod";
import type { Row, UsageWindow } from "./model";

const amount = z.union([z.number(), z.string().regex(/^\d+$/)]).pipe(
  z.coerce.number<string | number>().int().nonnegative(),
);
const usageSchema = z.object({
  billingCycleEnd: amount.nullish(),
  planUsage: z.object({ totalPercentUsed: z.number().nonnegative().nullish() }).nullish(),
  spendLimitUsage: z.record(z.string(), z.unknown()).nullish(),
});

export function cursorWindows(raw: unknown): UsageWindow[] {
  const usage = usageSchema.parse(raw);
  const resetsAt = usage.billingCycleEnd == null
    ? null : new Date(usage.billingCycleEnd).toISOString();
  const windows: UsageWindow[] = [];
  const usedPercent = usage.planUsage?.totalPercentUsed;
  if (usedPercent != null) windows.push({ label: "Cursor plan", usedPercent, resetsAt });

  const spend = usage.spendLimitUsage;
  for (const scope of ["overall", "individual", "pooled"]) {
    const limit = amount.safeParse(spend?.[scope + "Limit"]);
    if (!limit.success) continue;
    const used = amount.safeParse(spend?.[scope + "Used"]);
    if (limit.data > 0 && used.success) {
      windows.push({
        label: `Cursor ${scope} spend`,
        usedPercent: used.data / limit.data * 100,
        resetsAt,
      });
    }
    break;
  }
  return windows;
}

export async function readCursorUsage(signal: AbortSignal): Promise<Row | null> {
  if (process.platform !== "darwin") return null;
  const base = { id: "acp-grok", plan: "Cursor", source: "cursor" as const, windows: [] };
  try {
    const { stdout } = await experimental_execHostFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", "cursor-access-token", "-a", "cursor-user", "-w"],
      { encoding: "utf8", timeout: 5000, signal },
    );
    if (!stdout.trim()) return null;
    const response = await fetch("https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${stdout.trim()}`,
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-cursor-client-type": "cli",
        "x-cursor-client-version": "cli-bb-provider-acp",
      },
      body: "{}",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (response.status === 401) return { ...base, status: "expired" };
    if (!response.ok) return { ...base, status: "error" };
    const windows = cursorWindows(await response.json());
    return { ...base, status: "ok", windows };
  } catch (error) {
    if ((error as { code?: number })?.code === 44) return null;
    return { ...base, status: "error" };
  }
}
