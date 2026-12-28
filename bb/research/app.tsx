import {
  definePluginApp, experimental_useRpcQuery, useBbNavigate, useComposer, experimental_useRpcMutation, useSdk,
} from "@get-bb/plugin-sdk/app";
import { Research } from "./components";
import { contract } from "./contract";
import { openInThread } from "./model";
import "./app.css";

function useList() {
  return experimental_useRpcQuery({ contract, method: "list", input: null });
}

function useBadge() {
  const count = useList().data?.questions.filter(q => q.status === "waiting").length;
  return count ? { count, label: `Ждут решения · ${count}` } : null;
}

function View({ threadId }: { threadId?: string }) {
  const { data, error, refetch } = useList();
  const change = experimental_useRpcMutation({ contract, method: "status" });
  const nav = useBbNavigate();
  const sdk = useSdk();
  if (!data) {
    if (threadId) return null;
    if (error) return <button type="button" onClick={() => void refetch()}>Не удалось загрузить исследования. Повторить</button>;
    return <p>Загружаю исследования…</p>;
  }
  const direct = threadId ? openInThread(data.questions, threadId) : undefined;
  if (direct?.length === 0) return null;
  return <Research {...data} direct={direct}
    busy={change.isPending} refreshError={error?.message}
    update={({ id, projectId, revision }, status) =>
      change.mutate({ id, projectId, expectedRevision: revision, status }).catch(e => {
        void refetch();
        throw e;
      })}
    navigate={async (q, link) => {
      if (link.kind === "report") {
        const { environmentId, path } = link;
        if (!nav.experimental_openFilePreview({ target: { kind: "workspace", environmentId, path }, location: null })) {
          throw new Error("Не удалось открыть отчёт.");
        }
      } else {
        const current = await sdk.threads.get({ threadId: link.threadId });
        if (current.deletedAt != null || current.projectId !== q.projectId) throw new Error("Тред недоступен.");
        nav.toThread(link.threadId, "messageSeq" in link ? { messageSeq: link.messageSeq } : undefined);
      }
    }}
  />;
}

function Banner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <View key={scope.threadId} threadId={scope.threadId} /> : null;
}

export default definePluginApp(app => {
  app.composer.customize({
    id: "research", scopes: ["thread"],
    banners: [{ id: "research", chrome: "bare", component: Banner }],
  });
  app.slots.navPanel({
    id: "research", path: "research", title: "Исследования", icon: "FlaskConical",
    component: () => <View />, experimental_useBadge: useBadge,
  });
});
