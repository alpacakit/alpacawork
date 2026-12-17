import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/**
 * What an agent uses, drawn the same wherever one is named: a skill as an open book, an MCP server as a plug. A record
 * of what a Run read, a message's chip that asks for a skill and a task's totals all draw it, so a skill reads as one
 * thing across the app.
 */
export const UseMark = ({ kind, className }: { kind: "skill" | "mcp"; className?: string }) =>
  <span className={cn("inline-flex h-4.5 flex-none items-center text-option-param", className)}><Icon name={kind === "skill" ? "book" : "plug"} className="size-3.5" /></span>;
