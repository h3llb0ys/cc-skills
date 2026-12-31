import { z } from "zod";

export const DAY = 86_400_000;
export const historySeries = z.object({
  label: z.string(),
  points: z.array(z.object({ at: z.number(), value: z.number(), start: z.boolean() })),
  spent: z.number().nullable(),
  tokens: z.boolean(),
});
export type HistorySeries = z.infer<typeof historySeries>;
