import { Fragment, useMemo, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/ui/copy-button";
import { Pre } from "@/components/ui/pre";
import { textClip } from "@/lib/clipboard";
import { useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { useDiffColours } from "./diff/diff-colours";
import type { CodeFile, DiffColours } from "./diff/diff-types";
import { FileLines } from "./viewer/FileLines";
import { paint } from "./viewer/LineRows";
import { WrapToggle } from "./WrapToggle";

/** A copy or wrap mark that stands in a line of a block's words: 28px, its reach the icon button's own. */
export const SMALL_MARK = "size-7 min-h-7";

/**
 * A code block's copy mark stands in the frame's top end corner, centred on the first line, and the code's first two
 * lines flow around it (a float), so it covers no letter and the lines under them keep the whole width. A finger's
 * reach runs past the mark, into the frame's padding and the gap it keeps from those two lines.
 */
export const CODE_COPY = cn(SMALL_MARK, "float-end -me-1 -mt-1 ms-2");

/**
 * A code block's frame: the place's look (Markdown's page or note) as `className`; `ref` is the frame's, and so are the
 * `data-` marks its caller sets on it. What stands in it is its caller's: the code as written (CodeBlock), or a diff's
 * files and rows (DiffBlock).
 */
export function CodeFrame({ className, ref, children, ...marks }: { className?: string; ref?: Ref<HTMLDivElement>; children: ReactNode; [mark: `data-${string}`]: string | undefined }) {
  return <Pre asChild data-code-block="" className={cn("my-0 flow-root", className)}><div ref={ref} {...marks}>{children}</div></Pre>;
}

/** The copy mark of a code block: the text as written, whatever the frame draws of it. */
export function CodeCopy({ text, className }: { text: string; className?: string }) {
  const { t } = useTranslation("reader");
  return <CopyButton clip={() => textClip(text)} label={t("markdownBody.copyCode")} className={className} />;
}

/** Resolves a caller's file path or fenced language name into a path `codeLanguage` understands. */
function codePath(path?: string, language?: string): string | null {
  if (path) return path;
  const token = language?.trim().split(/\s+/)[0];
  if (!token) return null;
  return token.includes(".") ? token : `code.${token}`;
}

/** Source lines as painted by Shiki (when colours have arrived) or plain text otherwise, keeping exact newlines. */
function PaintedText({ text, colours }: { text: string; colours: DiffColours | null }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  if (!colours) return text;
  return lines.map((raw, at) => {
    const cr = raw.endsWith("\r");
    const line = cr ? raw.slice(0, -1) : raw;
    const spans = colours[at];
    const end = `${cr ? "\r" : ""}${at < lines.length - 1 ? "\n" : ""}`;
    return <Fragment key={at}>{spans ? paint(line, spans, null, "", 0) : line}{end}</Fragment>;
  });
}

/**
 * Code in its frame with its copy mark: the text as written, painted with Shiki when `path` or `language` names a
 * grammar, and the code's look as `codeClassName`.
 */
export function CodeBlock({ text, path, language, className, codeClassName }: {
  text: string; path?: string; language?: string; className?: string; codeClassName?: string;
}) {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const target = codePath(path, language);
  const file = useMemo<CodeFile | null>(() => target ? { kind: "file", path: target, text } : null, [target, text]);
  const colours = useDiffColours(file, frame);
  return <CodeFrame ref={setFrame} className={className}>
    <CodeCopy text={text} className={CODE_COPY} />
    <Pre className={cn("m-0 border-0 bg-transparent p-0", codeClassName)}>
      <PaintedText text={text} colours={colours} />
    </Pre>
  </CodeFrame>;
}

/**
 * A framed code/diff block's corner marks (wrap toggle and copy button): 28px so the header keeps its height, lit on the
 * header tint where the page's hover ground would not show. Their row says how far each finger's reach may run
 * (CODE_CORNERS), so neither takes the other's press.
 */
export const CODE_CORNER = cn(SMALL_MARK, "shrink-0 hover:bg-surface");
export const CODE_CORNERS = "flex shrink-0 items-center gap-2 [--touch-room-x:--spacing(1)]";

/**
 * A framed source-code viewer with an integrated header bar (e.g. file tabs + wrap/copy controls), delegating line
 * layout and Shiki syntax highlighting to FileLines (LineRows).
 */
export function SourceCode({ text, path, language, copyKey, header, className }: {
  text: string; path?: string; language?: string; copyKey?: string; header?: ReactNode; className?: string;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [wrapped, setWrapped] = useState(false);
  const target = codePath(path, language);
  return <CodeFrame data-source-wrap={wrapped ? "" : undefined}
    className={cn("pane-menu overflow-hidden p-0 font-sans whitespace-normal", className)}>
    {/* A row of tabs (`data-tab-row`) keeps its own room above and below, for its tabs' finger reach: the head adds none. */}
    <div data-source-head="" className="flex min-h-9 items-center justify-between gap-2 border-b border-line bg-well px-2 py-1 has-data-tab-row:py-0">
      <div className="min-w-0 flex-1">{header}</div>
      <span className={CODE_CORNERS}>
        <WrapToggle wrapped={wrapped} onWrap={setWrapped} className={CODE_CORNER} />
        <CodeCopy key={`${copyKey ?? ""}\0${target ?? ""}\0${text}`} text={text} className={CODE_CORNER} />
      </span>
    </div>
    <div ref={setScroller} data-source-body="" data-more={useScrollMore(scroller)}
      className="overflow-x-auto scroll-more-x py-2">
      <FileLines path={target ?? undefined} text={text} wrap={wrapped} />
    </div>
  </CodeFrame>;
}
