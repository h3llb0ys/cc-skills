import { z } from "zod";
export const keySchema = z.object({
  id: z.string().regex(/^starimg(?::[a-f0-9-]{36})?$/),
  name: z.string().trim().min(1).max(48),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  enabled: z.boolean(),
});
export const keyEditSchema = keySchema.extend({ accessCode: z.string().max(512).optional() });
export type KeyEdit = z.infer<typeof keyEditSchema>;
const interval = z.number().int().min(30).max(86400);
export const optionsSchema = z.object({
  historyEnabled: z.boolean().default(false),
  providerOrder: z.array(z.string().min(1).max(200)).optional(),
  starimgOrder: z.array(keySchema.shape.id).optional(),
  refreshSeconds: interval.default(1800),
  iconSize: z.number().int().min(28).max(44).default(36),
  onlyAuthenticated: z.boolean().default(true),
  providers: z
    .record(
      z.string().max(200),
      z.object({
        enabled: z.boolean(),
        refreshSeconds: interval.optional(),
        windows: z.array(z.string().max(200)).max(50).nullable(),
      }),
    )
    .default({}),
});
export const publicOptions = optionsSchema.extend({
  starimgKeys: z.array(keySchema).optional(),
  keyRevision: z.string().optional(),
});
export const saveSchema = optionsSchema.extend({
  historyEnabled: z.boolean().optional(),
  keyEdits: z.array(keyEditSchema).optional(),
  keyRevision: z.string().optional(),
});
export type Draft = z.infer<typeof saveSchema>;
export type Options = z.infer<typeof publicOptions>;
export const windowSchema = z.object({
  label: z.string(),
  tokens: z.object({ total: z.int().positive(), used: z.int().nonnegative() }).optional(),
  usedPercent: z.number().finite(),
  resetsAt: z.string().nullable(),
});
export type UsageWindow = z.infer<typeof windowSchema>;
export const rowSchema = z.object({
  account: keySchema.optional(),
  id: z.string(),
  status: z.enum([
    "ok",
    "not_installed",
    "unauthenticated",
    "expired",
    "error",
  ]),
  plan: z.string().nullable(),
  source: z.literal("cursor").optional(),
  observedAt: z.number().nullable().optional(),
  windows: z.array(windowSchema),
});
export type Row = z.infer<typeof rowSchema>;

export const statusText: Record<Row["status"], string> = {
  ok: "Данные получены",
  error: "Провайдер не вернул лимиты",
  expired: "Вход истёк",
  unauthenticated: "Требуется вход",
  not_installed: "Не установлен",
};

export const snapshotSchema = z.object({
  nextAt: z.record(z.string(), z.number()).optional(),
  rows: z.array(rowSchema),
  updatedAt: z.number().nullable(),
  error: z.string().nullable(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export function remaining(
  window: UsageWindow,
  now = Date.now(),
): number | null {
  if (window.resetsAt && Date.parse(window.resetsAt) <= now) return null;
  return Math.max(0, Math.min(100, 100 - window.usedPercent));
}
export function selectedWindows(row: Row, options: Options) {
  const selection = options.providers[row.id]?.windows;
  const windows = row.windows.filter(
    (w) => selection == null || selection.includes(w.label),
  );
  if (row.id === "claude-code") {
    const rank = (label: string) =>
      label === "Weekly limit" ? 0 : label === "Current session" ? 1 : 2;
    windows.sort((a, b) => rank(a.label) - rank(b.label));
  }
  return windows;
}
export function visibleRows(rows: Row[], options: Options) {
  return rows.filter((row) => {
    if (row.account && options.providers.starimg?.enabled === false) return false;
    if (options.providers[row.id]?.enabled === false || row.status === "not_installed")
      return false;
    return row.status === "ok"
      ? selectedWindows(row, options).length > 0
      : !options.onlyAuthenticated ||
        (row.status === "error" && selectedWindows(row, options).length > 0);
  });
}
