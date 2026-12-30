import { z } from "zod";

const text = z.string();
export const issue = z.object({
  key: text,
  url: text,
  summary: text.optional(),
  workflowStatus: z.object({ id: text, name: text, category: text.optional() }).optional(),
});
export const jiraDetail = z.object({
  issue: z.object({
    key: text,
    url: text,
    summary: text.optional(),
    status: text.min(1),
    statusId: text.min(1),
  }),
  fields: z
    .object({ status: z.object({ statusCategory: z.object({ key: text }).nullish() }).nullish() })
    .optional(),
});
export type JiraIssue = z.infer<typeof issue>;
export const jiraKey = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;

export function canonicalUrl(raw: string) {
  if (!URL.canParse(raw)) return;
  const url = new URL(raw);
  if (url.protocol === "https:" && !url.username && !url.password)
    return url.origin + url.pathname.replace(/\/$/, "");
}

export function matchesJira(links: string[], key: string, url: string) {
  const suffix = "/browse/" + key;
  return (
    url.endsWith(suffix) &&
    links.every(raw => {
      const link = canonicalUrl(raw);
      return !link?.endsWith(suffix) || link === url;
    })
  );
}
export const jiraLinks = z.record(text, z.array(issue));
