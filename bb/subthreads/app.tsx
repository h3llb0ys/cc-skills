import {
  definePluginApp, experimental_NewThreadComposer as NewThreadComposer,
  experimental_THREAD_ACTION_GROUPS as groups, experimental_useThread as useThread,
  ThreadTitle, useBbNavigate, useSdk,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { childRequest, sendToSubthread } from "./subthreads";

const title = "New subthread";
const path = "compose";

function ChildEditor({ subPath }: { subPath: string }) {
  const { thread, status } = useThread(subPath);
  const sdk = useSdk();
  const navigate = useBbNavigate();
  if (status === "loading") return <p>Loading parent thread…</p>;
  if (!thread?.environmentId || thread.archivedAt) {
    return <p>This thread cannot start a subthread.</p>;
  }

  const environmentId = thread.environmentId;
  return <main style={{ width: "100%", maxWidth: 800, minWidth: 0, boxSizing: "border-box", margin: "2rem auto", padding: "0 1rem" }}>
    <p>Parent · <ThreadTitle threadId={thread.id} /></p>
    <NewThreadComposer key={thread.id} draftKey={"subthreads:" + thread.id}
      defaultProjectId={thread.projectId} defaultEnvironment={{ type: "reuse", environmentId }}
      defaultProviderId={thread.providerId} focusRequest={1}
      onSubmit={async request => {
        const child = await sdk.threads.spawn(childRequest(request, { ...thread, environmentId }));
        navigate.toThread(child.id);
      }} />
  </main>;
}

export default definePluginApp(app => {
  app.slots.navPanel({
    id: path, path, title, icon: "ChildThread", component: ChildEditor, experimental_hideFromNavigation: true,
  });
  app.slots.experimental_threadAction({
    id: "new-subthread", title, icon: "ChildThread", group: groups.open,
    item: ({ thread, navigate }) => thread.archivedAt || !thread.environment ? null : {
      label: title, icon: "ChildThread",
      run: () => navigate.toPluginPanel(path, { subPath: thread.id }),
    },
  });
  app.composer.customize({
    id: "subthreads", scopes: ["thread"],
    sendMenu: [{
      id: "send", label: "Send to new subthread", icon: "ChildThread",
      disabled: composer => composer.scope.kind !== "thread" || !composer.scope.environmentId || composer.isSubmittingBlocked,
      run: async context => {
        try { await sendToSubthread(context); }
        catch (error) { toast.error(String(error)); }
      },
    }],
  });
});
