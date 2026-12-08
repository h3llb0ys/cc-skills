import { z } from 'zod';

export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const statusIdSchema = z.string().min(1).max(200);
export const statusColorsSchema = z.record(statusIdSchema, hexColorSchema);
export const jiraStatusSchema = z.object({
  id: statusIdSchema,
  name: z.string().min(1),
  category: z.string().optional(),
});
export const sidebarAppearanceInputSchema = z.object({
  color: hexColorSchema.nullable(),
  revision: z.number().int().nonnegative().optional(),
}).strict();
export const sidebarAppearanceSchema = sidebarAppearanceInputSchema.extend({
  instance: z.string().optional(),
  statusColors: statusColorsSchema.optional(),
});
export type SidebarAppearance = z.infer<typeof sidebarAppearanceSchema>;
export type JiraStatus = z.infer<typeof jiraStatusSchema>;

export function statusColor(status: JiraStatus, override?: string): string {
  if (override && hexColorSchema.safeParse(override).success) return override;
  switch (status.category) {
    case 'new': return '#8290A2';
    case 'in-flight':
    case 'indeterminate': return '#579AFF';
    case 'completed':
    case 'done': return '#45B886';
    default: return 'var(--muted-foreground)';
  }
}

export function statusOverride(appearance: SidebarAppearance | undefined, instance: string, statusId: string) {
  const colors = appearance?.instance === instance ? appearance.statusColors : undefined;
  return colors && Object.hasOwn(colors, statusId) ? colors[statusId] : undefined;
}

export function issueInstance(url: string, key: string): string | null {
  const { origin, pathname } = new URL(url);
  const path = pathname.replace(/\/+$/, '');
  const suffix = `/browse/${key}`;
  return path.endsWith(suffix) ? origin + path.slice(0, -suffix.length) : null;
}

export function issueStatusColor(appearance: SidebarAppearance | undefined, status: JiraStatus, url: string, key: string) {
  const instance = issueInstance(url, key);
  return statusColor(status, instance ? statusOverride(appearance, instance, status.id) : undefined);
}
