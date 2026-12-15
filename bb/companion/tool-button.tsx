import * as Tooltip from "@radix-ui/react-tooltip";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

type ToolProps = ComponentProps<"button"> & { icon: LucideIcon; label: string };
export function ToolButton({ icon: Icon, label, children, className = "", ...props }: ToolProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button type="button" className={"cb-icon " + className} aria-label={label} {...props}>
          <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="cb-tip" sideOffset={6} collisionPadding={8}>
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
