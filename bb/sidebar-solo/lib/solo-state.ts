import { z } from 'zod';

const groupKeyPattern = /^(threads|(section|project|machine):.+)$/;

export const groupKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(groupKeyPattern, 'Некорректный ключ группы сайдбара');

export type GroupKey = z.infer<typeof groupKeySchema>;

export const groupItemSchema = z.object({
  key: groupKeySchema,
  name: z.string(),
  kind: z.enum(['section', 'project', 'machine', 'threads']),
});

export type GroupItem = z.infer<typeof groupItemSchema>;

export const storedSoloStateSchema = z.object({
  active: z.boolean(),
  soloGroups: z.array(groupKeySchema).max(500),
  savedHiddenGroups: z.array(groupKeySchema).max(10000).nullable(),
  lastSoloGroups: z.array(groupKeySchema).max(500).default([]),
});

export type StoredSoloState = z.infer<typeof storedSoloStateSchema>;

export const soloStateViewSchema = z.object({
  active: z.boolean(),
  soloGroups: z.array(groupKeySchema),
  lastSoloGroups: z.array(groupKeySchema),
  organizationMode: z.string(),
  availableGroups: z.array(groupItemSchema),
  hiddenGroups: z.array(groupKeySchema),
});

export type SoloStateView = z.infer<typeof soloStateViewSchema>;

export const emptyStoredState: StoredSoloState = {
  active: false,
  soloGroups: [],
  savedHiddenGroups: null,
  lastSoloGroups: [],
};

export function uniqueKeys(keys: readonly string[]): string[] {
  return [...new Set(keys)];
}

export function decodeStoredState(raw: unknown): StoredSoloState {
  const parsed = storedSoloStateSchema.safeParse(raw);
  if (!parsed.success) return { ...emptyStoredState };
  return {
    active: parsed.data.active,
    soloGroups: uniqueKeys(parsed.data.soloGroups),
    savedHiddenGroups: parsed.data.savedHiddenGroups ? uniqueKeys(parsed.data.savedHiddenGroups) : null,
    lastSoloGroups: uniqueKeys(parsed.data.lastSoloGroups),
  };
}

export function computeSoloHiddenGroups(
  allModeGroupKeys: readonly string[],
  soloGroups: readonly string[],
  baselineHiddenGroups: readonly string[],
): string[] {
  const soloSet = new Set(soloGroups);
  return uniqueKeys([
    ...baselineHiddenGroups.filter(key => !soloSet.has(key)),
    ...allModeGroupKeys.filter(key => !soloSet.has(key)),
  ]);
}

export function resolveBaselineHiddenGroups(
  stored: StoredSoloState,
  currentHiddenGroups: readonly string[],
): string[] {
  return uniqueKeys(stored.savedHiddenGroups !== null ? stored.savedHiddenGroups : currentHiddenGroups);
}

export function computeRestoredHiddenGroups(
  stored: StoredSoloState,
  currentHiddenGroups: readonly string[],
): string[] {
  return uniqueKeys(stored.savedHiddenGroups ?? currentHiddenGroups);
}
