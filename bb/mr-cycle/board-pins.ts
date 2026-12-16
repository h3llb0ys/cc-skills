import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { thread } from "./pipeline";

export const pinSchema = z.object({ threadId: thread, project: z.string(), title: z.string() });
export const pinInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pin"), threadId: thread, title: z.string().trim().max(200).optional() }),
  z.object({ action: z.literal("remove"), threadId: thread }),
  z.object({
    action: z.literal("spawn"),
    requestId: z.string().uuid(),
    project: z.string().min(1),
    base: thread,
    child: z.boolean(),
    title: z.string().trim().min(1).max(200),
    message: z.string().trim().min(1).max(12000),
  }),
]);
export const pinsTag = "board-pins";
export function boardPins(bb: BbPluginApi) {
  const { kv } = bb.storage;
  const { threads } = bb.sdk;
  const prefix = "board-pin:";
  let tail = Promise.resolve();
  async function available(id: string) {
    const t = await threads.get({ threadId: id });
    if (t.archivedAt || t.deletedAt) throw Error("Тред недоступен");
    return t;
  }
  async function change(input: z.infer<typeof pinInput>) {
    if (input.action === "remove") {
      await kv.delete(prefix + input.threadId);
      bb.rpc.experimental_invalidate([pinsTag]);
      return input.threadId;
    }
    let threadId: string, project: string;
    if (input.action === "spawn") {
      const parent = await available(input.base);
      if (parent.projectId !== input.project || !parent.environmentId)
        throw Error("Нужен тред с окружением в выбранном проекте");
      // A transport failure may leave a running thread. Do not send the same first message twice.
      const reservation = "board-spawn:" + input.requestId;
      const last = await kv.get<{ threadId?: string }>(reservation);
      if (last) {
        if (last.threadId) return last.threadId;
        throw Error("Проверь список тредов. Отправка не подтверждена.");
      }
      await kv.set(reservation, { pending: true });
      project = input.project;
      const t = await threads.spawn({
        projectId: project,
        originPluginId: bb.pluginId,
        title: input.title.slice(0, 100),
        input: [{ type: "text", mentions: [], text: input.message }],
        ...(input.child && { parentThreadId: parent.id }),
        providerId: parent.providerId,
        environment: { type: "reuse", environmentId: parent.environmentId },
      });
      threadId = t.id;
    } else {
      threadId = input.threadId;
      project = (await available(threadId)).projectId;
      if (await kv.get(prefix + threadId)) return threadId;
    }
    await kv.set(prefix + threadId, { threadId, project, title: input.title || "" });
    if (input.action === "spawn") await kv.set("board-spawn:" + input.requestId, { threadId });
    bb.rpc.experimental_invalidate([pinsTag]);
    return threadId;
  }
  return {
    pins: async () => {
      const values = await Promise.all(
        (await kv.list(prefix)).map((key) => kv.get<z.infer<typeof pinSchema>>(key)),
      );
      return values.filter((v) => v != null);
    },
    pin: (input: z.infer<typeof pinInput>) => {
      const next = tail.then(() => change(input));
      tail = next.then(
        () => {},
        () => {},
      );
      return next;
    },
  };
}
