import { constants as fsConstants } from "node:fs";
import { open, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";

import { hostFilePreview, maxFileSize, type FilePreviewResult } from "./contract";
import { fileExcerpt, type FileLink } from "./file-link";

export async function readFileExcerptFromDisk(
  link: FileLink,
  signal?: AbortSignal,
): Promise<FilePreviewResult> {
  if (!isAbsolute(link.path) || signal?.aborted) return { status: "unavailable" };
  try {
    const pre = await stat(link.path);
    if (!pre.isFile()) return { status: "unavailable" };
    if (pre.size > maxFileSize) return { status: "too-large" };
    // Use O_NONBLOCK on POSIX so a path swapped for a FIFO between stat and open cannot block the worker.
    const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0);
    const handle = await open(link.path, openFlags);
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) return { status: "unavailable" };
      if (opened.size > maxFileSize) return { status: "too-large" };
      const chunks: Buffer[] = [];
      const chunkSize = 64 * 1024;
      let total = 0;
      while (true) {
        if (signal?.aborted) return { status: "unavailable" };
        const chunk = Buffer.allocUnsafe(Math.min(chunkSize, maxFileSize + 1 - total));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
        if (bytesRead === 0) break;
        total += bytesRead;
        if (total > maxFileSize) return { status: "too-large" };
        chunks.push(chunk.subarray(0, bytesRead));
      }
      if (total === 0) return { status: "empty" };
      const data = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
      if (data.includes(0)) return { status: "binary" };
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(data);
      } catch {
        return { status: "binary" };
      }
      const lines = fileExcerpt(content, link);
      return lines.length ? { status: "ok", lines } : { status: "out-of-range" };
    } finally {
      await handle.close();
    }
  } catch {
    return { status: "unavailable" };
  }
}

export default experimental_defineHostEntry({
  contract: hostFilePreview,
  handlers: {
    readExcerpt: (input, { signal }) => readFileExcerptFromDisk(input, signal),
  },
});
