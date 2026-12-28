import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { key, question, revision, status } from "./model";

export const listTag = "research:list";
export const edit = z.strictObject({ id: z.uuid(), expectedRevision: revision });
const changeStatus = edit.extend({ projectId: key, status });
const board = z.strictObject({
  questions: z.array(question),
  projects: z.array(z.object({ id: key, name: z.string() })),
});
export const contract = defineRpcContract({
  list: { input: z.null(), output: board, tags: () => [listTag] },
  status: { input: changeStatus, output: question },
});
