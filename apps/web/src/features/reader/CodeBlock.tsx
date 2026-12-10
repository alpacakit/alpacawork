import { Fragment, useMemo, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/ui/copy-button";
import { Pre } from "@/components/ui/pre";
import { textClip } from "@/lib/clipboard";
import { useScrollMore } from "@/lib/scroll-more";
import { cn } from "@/lib/utils";
import { useDiffColours } from "./diff/diff-colours";
import type { CodeFile, DiffColours } from "./diff/diff-types";
import { paint } from "./viewer/LineRows";
import { WrapToggle } from "./WrapToggle";

/**
 * A code block's copy mark stands in the frame's top end corner, centred on the first line, and the code's first two
 * lines flow around it (a float), so it covers no letter and the lines under them keep the whole width. On a phone its
 * press reaches 44px past its 28px mark, into the frame's padding and the gap it keeps from those two lines.
 */
export const CODE_COPY = "relative float-end -me-1 -mt-1 ms-2 size-7 min-h-7 narrow:size-7 narrow:min-h-7 narrow:after:absolute narrow:after:-inset-2 narrow:after:content-['']";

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

const CORNER_PRESS = "relative size-7 min-h-7 shrink-0 hover:bg-lit narrow:size-7 narrow:min-h-7 narrow:after:absolute narrow:after:-inset-x-1 narrow:after:-inset-y-2 narrow:after:content-['']";

/**
 * A framed source-code viewer with an integrated header bar (e.g. file tabs + wrap/copy controls), non-selectable
 * line numbers, horizontal scroll by default (or line wrapping via WrapToggle), and Shiki syntax highlighting via the
 * shared diff/file worker.
 */
export function SourceCode({ text, path, language, header, className }: {
  text: string; path?: string; language?: string; header?: ReactNode; className?: string;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [wrapped, setWrapped] = useState(false);
  const target = codePath(path, language);
  const file = useMemo<CodeFile | null>(() => target ? { kind: "file", path: target, text } : null, [target, text]);
  const colours = useDiffColours(file, null, true);
  const lines = useMemo(() => {
    const split = text.split("\n");
    if (split.length > 1 && split.at(-1) === "") split.pop();
    return split.map(line => line.replace(/\r$/, ""));
  }, [text]);
  const digits = String(Math.max(1, lines.length)).length;
  return <CodeFrame data-source-wrap={wrapped ? "" : undefined}
    className={cn("overflow-hidden rounded-md p-0 font-sans whitespace-normal", className)}>
    <div data-source-head="" className="flex min-h-9 items-center justify-between gap-2 border-b border-rule bg-well/60 px-2 py-1">
      <div className="min-w-0 flex-1">{header}</div>
      <span className="flex shrink-0 items-center gap-1">
        <WrapToggle wrapped={wrapped} onWrap={setWrapped} className={CORNER_PRESS} />
        <CodeCopy text={text} className={CORNER_PRESS} />
      </span>
    </div>
    <div ref={setScroller} data-source-body="" data-more={useScrollMore(scroller)}
      className="overflow-x-auto scroll-more-x py-2.5">
      <div style={{ "--digits": `${digits}ch` } as CSSProperties}
        className={cn(
          "grid grid-cols-[calc(var(--digits)+1.5rem)_minmax(0,1fr)] font-mono text-xs",
          wrapped ? "w-full" : "w-max min-w-full",
        )}>
        {lines.map((line, at) => (
          <div key={at} className="col-span-full grid grid-cols-subgrid">
            <span aria-hidden="true" className="select-none pe-3 ps-3 text-end text-aside tabular-nums">{at + 1}</span>
            <span className={cn("min-w-0 pe-3.5", wrapped ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre")}>
              {colours?.[at] ? paint(line, colours[at], null, "", 0) : line || "\u00a0"}
            </span>
          </div>
        ))}
      </div>
    </div>
  </CodeFrame>;
}
