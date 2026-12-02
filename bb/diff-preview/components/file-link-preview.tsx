import { experimental_usePluginId, useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";

import { filePreviewResultSchema } from "../contract";
import type { fileExcerpt } from "../file-link";
import { usePreviewPosition, type Anchor } from "../hooks/hover";
import { highlightExcerpt } from "../syntax";

export function FileLinkPreview({ anchor, lineNumbers, syntaxHighlighting, dismiss }: {
  anchor: Extract<Anchor, { kind: "link" }>;
  lineNumbers: boolean;
  syntaxHighlighting: boolean;
  dismiss: () => void;
}) {
  const sdk = useSdk();
  const pluginId = experimental_usePluginId();
  const position = usePreviewPosition(anchor, false, dismiss);
  const visible = position !== null;
  const [result, setResult] = useState<ReturnType<typeof fileExcerpt> | string>("Loading file…");
  const { threadId, link: { path, start, end } } = anchor;

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    setResult("Loading file…");
    const load = async () => {
      try {
        const response = await sdk.plugins.callRpc({
          pluginId,
          method: "readFileExcerpt",
          input: { threadId, path, start, end },
          outputSchema: filePreviewResultSchema,
          signal,
        });
        if (signal.aborted) return;
        if (response.status === "ok") setResult(response.lines);
        else if (response.status === "binary") setResult("Preview is available for text files.");
        else if (response.status === "too-large") setResult("This file is too large to preview.");
        else if (response.status === "out-of-range") setResult("The linked line is outside the file.");
        else if (response.status === "empty") setResult("The file is empty.");
        else setResult("File preview unavailable.");
      } catch {
        if (!signal.aborted) setResult("File preview unavailable.");
      }
    };
    void load();
    const unsubscribe = sdk.subscribe({
      event: "thread:changed",
      threadId,
      callback: event => {
        if (event.changes.includes("environment-changed")) dismiss();
      },
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [sdk, pluginId, threadId, path, start, end, dismiss, visible]);

  const tokens = useMemo(
    () => syntaxHighlighting && typeof result !== "string" ? highlightExcerpt(path, result) : undefined,
    [syntaxHighlighting, result, path],
  );
  if (!position) return null;
  const title = start === null ? path : `${path}:${start}${end !== start ? `–${end}` : ""}`;
  return (
    <section data-diff-preview="" className="bb-diff-preview" aria-label="File preview" style={position}>
      <header className="bb-diff-preview-path" title={title}>{title}</header>
      <div className="bb-diff-preview-content">
        {typeof result === "string"
          ? <div className="bb-diff-preview-notice" role="status">{result}</div>
          : <pre className="bb-file-preview-lines bb-code-highlight">{result.map((line, index) => (
              <span key={line.number} className="bb-file-preview-line" data-highlighted={line.highlighted || undefined}>
                {lineNumbers && <span className="bb-file-preview-number">{line.number}</span>}
                {tokens?.[index]?.map((token, tokenIndex) => (
                  <span
                    key={tokenIndex}
                    className={`sh__token--${token.type}`}
                    style={token.type === "identifier" ? undefined : { color: `var(--sh-${token.type}, inherit)` }}
                  >
                    {token.value}
                  </span>
                )) ?? line.text}
              </span>
            ))}</pre>}
      </div>
    </section>
  );
}
