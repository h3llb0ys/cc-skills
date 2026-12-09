import type {
  ComposerDraftSnapshot, ComposerMention, ExperimentalComposerActionContext, NewThreadRequest,
} from "@get-bb/plugin-sdk/app";

function promptMention({ from, to, ...mention }: ComposerMention) {
  if (mention.kind === "plugin") {
    const { provider, id, ...resource } = mention;
    return { start: from, end: to, resource: { ...resource, itemId: provider + ":" + id } };
  }
  return { start: from, end: to, resource: mention };
}

export function promptInput(draft: ComposerDraftSnapshot): NewThreadRequest["input"] {
  const { text, mentions, attachments } = draft;
  if (!text) return [...attachments];
  return [{ type: "text", text, mentions: mentions.map(promptMention) }, ...attachments];
}

export function childRequest(request: NewThreadRequest, parent: { id: string; projectId: string; environmentId: string }) {
  if (request.projectId !== parent.projectId || request.environment.type !== "reuse"
      || request.environment.environmentId !== parent.environmentId) {
    throw new Error("Select the parent thread’s project and environment to start this subthread.");
  }
  return { ...request, parentThreadId: parent.id };
}

const pending = new Set<string>();

export async function sendToSubthread({ composer, sdk, navigate }: ExperimentalComposerActionContext) {
  const scope = composer.scope;
  if (scope.kind !== "thread" || !scope.environmentId || composer.isSubmittingBlocked || pending.has(composer.key)) return;
  const draft = composer.draft;
  const { projectId, environment, ...selection } = composer.selection ?? {};
  pending.add(composer.key);
  try {
    const child = await sdk.threads.spawn({
      projectId: scope.projectId,
      parentThreadId: scope.threadId,
      environment: { type: "reuse", environmentId: scope.environmentId },
      ...selection,
      executionInputSources: Object.fromEntries(
        Object.entries(selection).filter(([, value]) => value != null).map(([key]) => [key, "explicit"]),
      ),
      input: promptInput(draft),
    });
    try {
      if (composer.draft === draft) composer.replace({ text: "", mentions: [], attachments: [] });
    } finally {
      navigate.toThread(child.id);
    }
  } finally {
    pending.delete(composer.key);
  }
}
