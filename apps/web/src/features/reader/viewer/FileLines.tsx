import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { useColoursSettled, useDiffColours } from "../diff/diff-colours";
import { LineRows, paint, type Line } from "./LineRows";

/** A text's lines as read: a last newline ends the last line, starting no line of its own. */
export function linesOf(text: string) {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines.map(line => line.replace(/\r$/, ""));
}

/** Source lines rendered through LineRows with Shiki syntax highlighting and colour settling. */
export function FileLines({ path, text, wrap = true, className }: { path?: string; text: string; wrap?: boolean; className?: string }) {
  const letters = useMemo(() => linesOf(text), [text]);
  const file = useMemo(() => path ? { kind: "file" as const, path, text } : null, [path, text]);
  const colours = useDiffColours(file, null, true);
  const settled = useColoursSettled(colours);
  const shown = !file || settled;
  const rows = useMemo(() => letters.map((line, at): Line => ({ kind: "line", id: `l${at + 1}`, numbers: [at + 1], phone: at + 1,
    text: colours?.[at] ? paint(line, colours[at], null, "", 0) : line })), [letters, colours]);
  return <LineRows rows={rows} signs={false} wrap={wrap} className={cn(!shown && "invisible", className)} />;
}
