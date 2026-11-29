import { useLayoutEffect } from "react";
import { experimental_useRpcQuery, useBbNavigate, useSettings } from "@get-bb/plugin-sdk/app";
import { contract } from "../contract";
import { preferredSourceTarget, sourceBase, sourceLink } from "./open-source";

export function MessageLinks() {
  const settings = useSettings();
  const target = preferredSourceTarget(settings.values?.openTarget);
  const { data: server, isLoading } = experimental_useRpcQuery({ contract, method: "sourceServer", input: null });
  const nav = useBbNavigate();
  const waiting = settings.isLoading || isLoading;
  useLayoutEffect(() => {
    const base = !waiting && server && URL.canParse(server) ? new URL(server) : null;
    if (!base) return;
    const trustedBase = base.href.replace(/\/$/, "");
    function follow(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== (event.type === "auxclick" ? 1 : 0)) return;
      const anchor = event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>("[data-message-column] [data-markdown-preview] a[href]") : null;
      if (!anchor || anchor.protocol !== "https:" || anchor.username || anchor.password) return;
      const origin = sourceBase(anchor.href);
      if (!origin || origin !== trustedBase) return;

      const link = sourceLink(nav, anchor.href, target);
      // BB's Markdown click handler closes over the original HTTPS permalink.
      event.stopPropagation();
      if (event.button === 0) link.onClick(event);
      if (event.defaultPrevented || link.href === anchor.href) return;

      // Keep the trusted native click when the host hands off to the OS.
      // Restore the shareable HTTPS address after the browser's default action.
      const href = anchor.getAttribute("href")!;
      const previousTarget = anchor.getAttribute("target");
      anchor.href = link.href;
      anchor.removeAttribute("target");
      window.setTimeout(() => {
        if (anchor.getAttribute("href") !== link.href) return;
        anchor.setAttribute("href", href);
        if (previousTarget !== null) anchor.setAttribute("target", previousTarget);
      }, 0);
    }
    document.addEventListener("click", follow, true);
    document.addEventListener("auxclick", follow, true);
    return () => {
      document.removeEventListener("click", follow, true);
      document.removeEventListener("auxclick", follow, true);
    };
  }, [nav, server, waiting, target]);
  return null;
}
