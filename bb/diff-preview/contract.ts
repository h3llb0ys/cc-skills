import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const maxFileSize = 1024 * 1024;

export const excerptLineSchema = z.object({
  number: z.number().int().positive(),
  text: z.string(),
  highlighted: z.boolean(),
});

export const filePreviewResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), lines: z.array(excerptLineSchema) }),
  z.object({ status: z.literal("too-large") }),
  z.object({ status: z.literal("binary") }),
  z.object({ status: z.literal("empty") }),
  z.object({ status: z.literal("out-of-range") }),
  z.object({ status: z.literal("unavailable") }),
]);

export type FilePreviewResult = z.infer<typeof filePreviewResultSchema>;

const excerptInputSchema = z.object({
  path: z.string().min(1),
  start: z.number().int().positive().nullable(),
  end: z.number().int().positive().nullable(),
});

export const hostFilePreview = defineRpcContract({
  readExcerpt: {
    input: excerptInputSchema,
    output: filePreviewResultSchema,
    experimental_retryable: true,
  },
});

export const diffPreviewRpc = defineRpcContract({
  readFileExcerpt: {
    input: excerptInputSchema.extend({ threadId: z.string().min(1) }),
    output: filePreviewResultSchema,
  },
});
