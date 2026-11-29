import { z } from 'zod';

export const sidebarAppearanceSchema = z.object({
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
  revision: z.number().int().nonnegative().optional(),
}).strict();
export type SidebarAppearance = z.infer<typeof sidebarAppearanceSchema>;
