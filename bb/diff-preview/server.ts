import type { BbPluginApi } from "@get-bb/plugin-sdk";

import { diffPreviewRpc, hostFilePreview } from "./contract";
import { defaults, delayOptions, placementOptions } from "./settings";

export default function diffPreview(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostFilePreview });
  bb.rpc.register(diffPreviewRpc, {
    async readFileExcerpt({ threadId, path, start, end }, { experimental_signal: signal }) {
      try {
        const thread = await bb.sdk.threads.get({ threadId, signal });
        if (!thread.environmentId) return { status: "unavailable" as const };
        const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
        if (!environment.hostId) return { status: "unavailable" as const };
        return await host.call(
          "readExcerpt",
          { path, start, end },
          { hostId: environment.hostId, signal, timeoutMs: 10_000 },
        );
      } catch {
        return { status: "unavailable" as const };
      }
    },
  });

  bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Preview changed files on hover",
      default: defaults.enabled,
    },
    fileLinks: {
      type: "boolean",
      label: "Preview file links in chat",
      default: defaults.fileLinks,
    },
    delay: {
      type: "select",
      label: "Hover delay",
      options: [...delayOptions],
      default: defaults.delay,
    },
    placement: {
      type: "select",
      label: "Preview placement",
      options: [...placementOptions],
      default: defaults.placement,
    },
    syntaxHighlighting: {
      type: "boolean",
      label: "Syntax highlighting in chat previews",
      default: defaults.syntaxHighlighting,
    },
    lineNumbers: {
      type: "boolean",
      label: "Show line numbers",
      default: defaults.lineNumbers,
    },
  });
}
