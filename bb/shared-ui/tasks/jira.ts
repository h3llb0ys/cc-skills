import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { jiraLinks } from "./task-integrations";

// sidebarLinks accepts at most 200 IDs. Only a visible board asks Jira to refresh its cache.
export async function readJiraLinks(
  plugins: Pick<BbPluginApi["sdk"]["plugins"], "callRpc">,
  ids: string[],
  refreshStatuses: boolean,
) {
  const links: ReturnType<typeof jiraLinks.parse> = {};
  for (let offset = 0; offset < ids.length; offset += 200) {
    const batch = await plugins
      .callRpc({
        pluginId: "jira-thread-links",
        method: "sidebarLinks",
        input: { threadIds: ids.slice(offset, offset + 200), refreshStatuses },
        outputSchema: jiraLinks,
      })
      .catch(() => null);
    if (!batch) return null;
    Object.assign(links, batch);
  }
  return links;
}
