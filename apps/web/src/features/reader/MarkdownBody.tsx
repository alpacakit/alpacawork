import { openReaderFile } from "../inbox/state";
import { deliverableReference, inlineLinkSpans } from "@alpacawork/contract/report-media";
import { DeliverableFrame } from "./DeliverableFrame";
import { EntityReference, TaskReference } from "./EntityReference";
import { openView } from "./viewer/Viewer";
import { Message } from "@/components/ui/message";
import { markdownDocument, markdownMediumId, everyBlock, type InlineContent, type MarkdownBlock } from "@/domain/markdown";
import { CodeBlock } from "./CodeBlock";
import { CELL_FLOOR, TableFrame } from "./TableFrame";
import { FENCE_PARTS, FILE_PARTS, fenceLabel, type EmbedSource } from "./embeds";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createElement, memo, useCallback, useContext, useMemo, Fragment, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { fenceKind, fileKind, reportEmbed } from "@alpacawork/contract";
import type { TaskDetail } from "@/data/types";

import { splitText } from "./split-text";
import { entityReferences, parseEntityReference } from "@/domain/entity-references";
import { useTaskExists, useWorkspaceInfo } from "@/data/queries";
import { savedFileLink, taskFilesLink } from "@/data/task-file-url";
import { FileLinkAnchor } from "./FileLinkAnchor";
import { mediaKind } from "@/domain/task-files";
import { ExpandableTaskVideo, mediaUnavailable, TaskAudio, VideoPoster } from "./TaskMedia";
import { BARE_PATH, type LocalTarget } from "@/domain/local-path";
import { VOID_TAGS, addressTarget, codeTarget, nodeReading, pathTarget, writtenTarget, type Reading, type ReferenceScope } from "@/domain/file-references";
import { bareUrls, webTarget } from "@/domain/web-link";
import { openScreenLink, type FollowLink } from "@/state/bootstrap";
import { fileOpeningInReader } from "@/state/view-store";
import { textClip, writeClip } from "@/lib/clipboard";
import { bringToTop } from "@/lib/reading-scroll";
import { cn } from "@/lib/utils";
import { CONTAINERS, decodeEntities, htmlPieces, headingAnchor, htmlNodes, inlineNodes, nodeWords, type InlineNode } from "@/domain/markdown";
/** Where a Markdown text's blocks go inside an HTML block that leaves folds or sections open: one list per open one, outermost first. */
type Inners = ReactNode[][];
import { resources } from "@/data/resources";
import { PROSE_MEASURE } from "@/components/ui/prose";
import { CapCentred, OpensHereMark } from "@/components/ui/text-mark";
import { useImageViewer, useOpenUrlImage, type SliderImage } from "./ImageSlider";
import { resolveCachedDeliverableSlides } from "./deliverable-data";
import { fileMediaSlide, taskMediaSource, type FileMediaSource } from "./files/file-media";
import { settledSize } from "./media-size";
import { ShapedImage } from "./ViewportImage";
import { deliverableFrameKey, DeliverableOverrideStore, DeliverableOverrideStoreContext, MarkdownGallery } from "./markdown-gallery";

/** What Markdown reads of the Task it is written in: its ID, title and files. Narrow, so a row holding the same three
 * is not drawn again when anything else of its Task changes (ReportFeed). */
export type MarkdownTask = Pick<TaskDetail, "id" | "title" | "files">;

export type GalleryImage = SliderImage & { reportKey: string; rowKey?: string };
export type ReadGallery = () => GalleryImage[];

/** A managed file's display contract, independent of the Task or conversation that owns it. */
/** `src` is a managed file's address (a Task's or the coordinator's), `href` where its name leads on this screen. */
/** A published file a body names. `removed`: it was there and has been cleaned away (said so, with nothing to open). */
export type MarkdownFile = { path: string; name: string; src: string | null; href: string | null; size: number; readable?: false; removed?: true };

type EmbedScope = ReferenceScope & { root: string; report: boolean; files?: MarkdownFile[] };

const EMPTY_CODE_ROOTS: readonly string[] = [];
const EMPTY_SLIDES: SliderImage[] = [];
const ABSOLUTE_PATH = /(?:^|[\s(\[`"'|>])(?:\/|file:\/\/)[^\s/]/;

/** A press that is the page's to take: a modified or other-button press stays the browser's. */
const plainPress = (event: React.MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function imageTarget(href: string, scope: EmbedScope): MarkdownFile | LocalTarget | null {
  const { task, report, files } = scope;
  const target = files?.find(file => file.path === href) ?? writtenTarget(href, scope);
  if (target || !report || !task) return target;
  const embed = reportEmbed(href);
  return embed ? { kind: "task", id: task.id, path: embed.path } : null;
}

function imageSource(target: MarkdownFile | LocalTarget | null): FileMediaSource | null {
  if (!target || !("kind" in target)) return target;
  return target.kind === "task" ? taskMediaSource(target.id, target.path, target.file) : null;
}

/**
 * The Task file a paragraph of only `![…](path)` embeds when its kind draws such a paragraph as one piece (FILE_PARTS'
 * ownParagraph: a diff card, an HTML page's frame), in a report, a body or a note alike. A Task file the Task does not hold is still its
 * source, so the piece says it is missing where it would be.
 */
function ownParagraphSource(text: string, scope: EmbedScope): { kind: keyof typeof FILE_PARTS; source: EmbedSource } | null {
  const { task } = scope;
  const [link] = inlineLinkSpans(text);
  if (!link?.image || link.at > 0 || link.end < text.length) return null;
  const { href, label: alt } = link, kind = fileKind(href);
  if (!kind || !FILE_PARTS[kind].ownParagraph) return null;
  const target = imageTarget(href, scope);
  if (target && "kind" in target) return target.kind === "task" ? { kind, source: { owner: target.id, path: target.path, alt } } : null;
  const embed = !target && task ? reportEmbed(href) : null;
  return embed && task ? { kind, source: { owner: task.id, path: embed.path, alt } } : null;
}

/**
 * The screen's own small Markdown,
 * written as React elements rather than HTML:
 * - `#` to `###` headings as h3 and `####` as h4, `- ` lists, `>` quotes (QUOTE), any block in a list's item or a quote;
 * - pipe tables without a header row (separator rows are dropped);
 * - fenced code with a copy mark in its top right corner (an unclosed fence stays ordinary code until closed); a
 *   closed ```diff or ```patch fence paints its rows once its colours come (DiffBlock);
 * - HTML as GitHub draws it, only its permitted tags and attributes (markdown-html), a block of it or tags in a line;
 *   its links and images found as the Markdown ones are, a `#heading` link scrolling to that heading;
 * - inline `**bold**`, `` `code` `` and task, deliverable and check references with cards that can open the named item;
 * - local paths (links, code, bare absolute paths) through `localTarget`, judged as file links in domain/file-references.ts (which the Files tab reads too);
 * - web addresses (links and bare `https://…`) through `webTarget`: another origin's open in a new tab, this
 *   screen's in the same tab (its tasks and files as references).
 * Every Markdown the app shows goes through it. Text written outside a task (the coordinator's answers)
 * has no `task`: it resolves explicitly published files through its owning conversation.
 */
export { parseMarkdown } from "@/domain/markdown";
/**
 * Each tag's look and its space above, in one place. A block keeps only a top margin, so the
 * gap between two blocks is always the lower one's. A heading stands far from what is above it and
 * near what it heads, so a section reads as one group: in the heading's and the block's own lines (styles.css, Text
 * spacing) a line above a heading, a quarter line under it to its text, half a line between two headings and
 * between blocks. In an item or a quote a heading has half a line above it.
 * In a list, lines of words stand a quarter line apart. What is set apart from them (a quote, a table, code…) keeps
 * the half line on both sides, and an item that holds one keeps it from the next item too, so the words under a
 * table are not read as the next item's.
 * Lines are the step's (14px on 22px, a 57% gap, in JLREQ's 50–100% for Japanese); inline code is text-sm (a
 * monospace face reads larger at one size; in a table it is the cells' own step); text lines stop at the prose
 * measure (components/ui/prose.ts).
 * An image and its caption are one figure in the code block's frame: in light the line parts a white
 * screenshot from the panel, in dark the ground does. An image written inside a sentence (`inlineFigure`) stands
 * on its own lines too: the words before it end above it and the words after it start under it, rather than the
 * picture sitting in one line with the sentence split to its sides.
 * A deliverable's frame is a box among the words: written inside a paragraph it starts half a line under the words
 * before it (`frameInText`; alone, it takes the block's own space), and the words after it start a full line under
 * it (`frameAfter`), so a bold line written over the next frame reads as heading that frame, not as the end of this one;
 * a frame the body ends on keeps none.
 * The time note (`note`) is the same in small.
 */
const BULLETS = ["list-disc", "list-[circle]", "list-[square]"];
const FLOW = {
  page: {
    root: "",
    heading: (level: number) => level < 4 ? `${PROSE_MEASURE} text-md font-semibold` : `${PROSE_MEASURE} text-base font-semibold`,
    headingSpace: "mt-type-section",
    close: "mt-type-close",
    block: "mt-type-block",
    prose: PROSE_MEASURE,
    list: "pl-5",
    table: "text-sm",
    code: "",
    codeFrame: "",
    caption: "mt-type-close text-xs text-muted",
    figure: "w-fit max-w-full",
    mediaFrame: "rounded-box border border-line bg-well p-2",
    inlineFigure: "my-2 flex w-fit max-w-full flex-col",
    frameInText: "mt-type-block",
    frameAfter: "mb-type-section",
    image: "[--picture-h:60vh]",
    diagram: "block h-auto max-h-[60vh] max-w-full object-contain object-left",
    video: "block max-h-[60vh] max-w-full object-contain",
    audio: "min-w-64",
  },
  note: {
    root: "text-ink",
    heading: () => "font-semibold",
    headingSpace: "mt-type-section",
    close: "mt-type-close",
    block: "mt-type-block",
    prose: "",
    list: "pl-5",
    table: "text-sm",
    code: "text-sm",
    codeFrame: "p-2",
    caption: "mt-type-close text-xs text-muted",
    figure: "",
    mediaFrame: "",
    inlineFigure: "my-2 flex w-fit max-w-full flex-col",
    frameInText: "mt-type-block",
    frameAfter: "mb-type-section",
    image: "[--picture-h:var(--note-image-h,10rem)] rounded-control outline outline-1 -outline-offset-1 outline-line",
    diagram: "block h-auto max-h-80 max-w-full object-contain object-left",
    video: "max-h-40 max-w-full rounded-control border border-line",
    audio: "min-w-56",
  },
};

/**
 * A word with no place to fold (a path or a call in code, an address) folds at any letter where it would outrun its
 * line, in every place the body is shown, a popover's too: the body owns this itself, whatever frame it is in,
 * and a word that fits keeps its normal folds.
 */
const FOLD = "[overflow-wrap:anywhere]";

/**
 * A quote is words set apart, not a state or a warning: its line is the reader's own edge grey (lit-line), so it takes
 * none of the colours that name a state (turn, working, done, stopped, error, changed).
 */
const QUOTE = "border-l-2 border-lit-line py-1 pl-3 text-sm";

/**
 * Whether a file written as an image in a sentence is drawn as its link (FILE_PARTS: a diff, an HTML page). A
 * deliverable is always drawn in its frame, whatever its part's name ends in.
 */
const isFileLink = (path: string): boolean => {
  const kind = deliverableReference(path) ? null : fileKind(path);
  return !!kind && FILE_PARTS[kind].inSentence === "link";
};
const IMAGE_ALONE = /^!\[([^\]]*)\]\(([^)]+)\)$/;
/** Whether a line is an image alone, drawn as a figure and not as words. */
const isFigure = (line: string): boolean => {
  const image = IMAGE_ALONE.exec(line);
  return !!image && !isFileLink(image[2]!);
};
/** Whether HTML is only comments, which draw nothing. */
const isOnlyComments = (html: string): boolean => !html.replace(/<!--[\s\S]*?-->/g, "").trim();
/** Whether a block is words and nothing set apart (a quote, table, code, picture…), in the lists' items under it too. */
const onlyWords = (block: MarkdownBlock): boolean => {
  switch (block.type) {
    case "list": return block.items.every(item => item.blocks.every(onlyWords));
    case "p": return !isFigure(block.text.text);
    case "html": return isOnlyComments(block.text);
    default: return false;
  }
};
/** Whether a block's first line is one of words; an item with nothing in it is its mark's line. */
const startsInWords = (block: MarkdownBlock | undefined): boolean => !block || (block.type === "list" ? startsInWords(block.items[0]?.blocks[0]) : onlyWords(block));
/** The space in a list between what stands above (a block, or a whole item) and the block under it (FLOW). */
const listSpace = (flow: { close: string; block: string }, above: readonly MarkdownBlock[], under: MarkdownBlock | undefined): string =>
  above.every(onlyWords) && startsInWords(under) ? flow.close : flow.block;

/** A cell's words as they read (the line's one tree, inlineNodes): its marks and tags left out, a link's and an image's label kept. */
const cellWords = (cell: string) => nodeWords(inlineNodes(cell, { markdown: true }));

export const MarkdownBody = memo(function MarkdownBody({ text, task, onFollow, underTitle = false, sourceFile, report = false, variant, gallery, galleryReportKey, files, inHistory }: {
  text: string; task: MarkdownTask | null; onFollow: FollowLink;
  /** Shown under the task's title (the reader's header): a first heading that only repeats the title is left out. */
  underTitle?: boolean; sourceFile?: string; report?: boolean; variant?: "note"; gallery?: ReadGallery; galleryReportKey?: string; inHistory?: boolean; files?: MarkdownFile[];
}) {
  const { t } = useTranslation("reader");
  const root = useWorkspaceInfo(info => info.root);
  const queryClient = useQueryClient();
  const feedOverrides = useContext(DeliverableOverrideStoreContext);
  const [standaloneOverrides] = useState(() => new DeliverableOverrideStore());
  const overrides = feedOverrides ?? standaloneOverrides;
  const { open: openViewer, viewer } = useImageViewer();
  const openUrl = useOpenUrlImage();
  const document = useMemo(() => markdownDocument(text), [text]);
  const hasAbsolute = useMemo(() => !!task && ABSOLUTE_PATH.test(text), [task, text]);
  // The places the task's words may name code files in (its projects' code locations and their worktrees): read once
  // per body that names an absolute path and distributed down to every inline block.
  const codeRootsQuery = useQuery({ ...resources.codeRoots(root, hasAbsolute ? task!.id : ""), enabled: hasAbsolute });
  const codeRoots = hasAbsolute ? (codeRootsQuery.data?.roots ?? EMPTY_CODE_ROOTS) : EMPTY_CODE_ROOTS;
  const key = galleryReportKey ?? "body";
  const origin = location.origin;
  const scope = useMemo(() => ({ task, root, sourceFile, origin, report, files }), [task, root, sourceFile, origin, report, files]);
  const readBodyImages = useCallback((): SliderImage[] => {
    if (!document.media.length) return EMPTY_SLIDES;
    const slides: SliderImage[] = [];
    for (const medium of document.media) {
      if ("source" in medium) {
        slides.push({ id: markdownMediumId(key, medium), path: "", src: "", source: medium.source, alt: fenceLabel(t, medium) });
        continue;
      }
      if (medium.kind === "file") {
        const ref = deliverableReference(medium.path);
        if (ref) {
          slides.push(...resolveCachedDeliverableSlides(ref, {
            key,
            occurrence: medium.occurrence,
            caption: medium.alt,
            root,
            queryClient,
            override: overrides.get(deliverableFrameKey(key, medium.occurrence)),
            t,
          }));
          continue;
        }
      }
      if (medium.kind === "link" && !sourceFile) continue;
      const source = imageSource(imageTarget(medium.path, scope));
      const slide = source && fileMediaSlide(markdownMediumId(key, medium), medium.alt, source);
      if (slide) slides.push(slide);
    }
    return slides.length ? slides : EMPTY_SLIDES;
  }, [key, scope, sourceFile, root, queryClient, overrides, t]);
  const open = useCallback((from: HTMLElement | null, medium: string | SliderImage) => {
    const images = typeof medium === "string" ? (gallery?.() ?? readBodyImages()) : [medium];
    const active = typeof medium === "string" ? images.findIndex(image => image.id === medium) : 0;
    if (active < 0) return false;
    if (typeof medium === "string" && gallery && from?.closest("[data-report-feed]")) openUrl(from, medium);
    else openViewer(from, images, active);
    return true;
  }, [gallery, readBodyImages, openUrl, openViewer]);
  const galleryValue = useMemo(() => ({ open, overrides }), [open, overrides]);
  const inline = (value: InlineContent, mediaBlockSpace?: string, html?: { inners: Inners }, endsBody?: boolean) => <InlineMarkdown inHistory={inHistory} content={value} html={html} endsBody={endsBody} mediaKey={key} galleryReportKey={galleryReportKey} scope={scope} codeRoots={ABSOLUTE_PATH.test(value.text) ? codeRoots : EMPTY_CODE_ROOTS} onFollow={onFollow} variant={variant} mediaBlockSpace={mediaBlockSpace} />;
  const blocks = document.blocks;
  const first = blocks[0];
  const shown = underTitle && first?.type === "heading" && first.text.text.trim() === task?.title.trim() ? blocks.slice(1) : blocks;
  const flow = FLOW[variant ?? "page"];
  // Each heading's anchor as GitHub names it, a repeated one numbered, for `#…` links to scroll to.
  const anchors = new Map<MarkdownBlock, string>();
  const seen = new Map<string, number>();
  for (const block of everyBlock(shown)) {
    if (block.type !== "heading") continue;
    const base = headingAnchor(cellWords(block.text.text)), count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.set(block, count ? `${base}-${count}` : base);
  }
  // Only the body's own lines draw a file as a piece: in a list or a quote it is a link, as a report's writer is told.
  const paragraphs = shown.map(block => block.type === "p" ? ownParagraphSource(block.text.text, scope) : null);
  // Code blocks a piece stands for (FILE_PARTS' standsFor: the git commands of the diffs under it), drawn in the piece
  // instead: the code right above the piece, in a list or a quote too unless that would leave its holder empty.
  const standing = new Map<MarkdownBlock, string[]>();
  const standsOver = (i: number): string[] | undefined => {
    let above = shown[i - 1];
    while (above?.type === "list" || above?.type === "quote") {
      const held: MarkdownBlock[] = above.type === "quote" ? above.blocks : above.items.at(-1)!.blocks;
      above = held.length > 1 ? held.at(-1) : undefined;
    }
    if (above?.type !== "code" || !above.closed) return undefined;
    const lines = FILE_PARTS[paragraphs[i]!.kind].standsFor?.(above.text) ?? undefined;
    if (lines) standing.set(above, lines);
    return lines;
  };
  const stoodFor = paragraphs.map((own, i) => own ? standsOver(i) : undefined);
  /**
   * The blocks of one place: the body's own, a quote's or a list item's, each kind drawn the same in all of them.
   * `depth`: how many lists hold it. The first block of a quote or an item starts where its holder does.
   */
  const draw = (blocks: readonly MarkdownBlock[], place: "body" | "quote" | "item", depth: number): ReactNode[] => {
    const spaceOf = (i: number) => {
      if (place !== "body" && i === 0) return "";
      const underHeading = blocks[i - 1]?.type === "heading";
      if (blocks[i]!.type === "heading") return underHeading || place !== "body" ? flow.block : flow.headingSpace;
      if (underHeading) return flow.close;
      return place === "item" ? listSpace(flow, [blocks[i - 1]!], blocks[i]) : flow.block;
    };
    return nest(blocks.flatMap((block, i) => block.type === "html"
      // An HTML block in pieces where it closes a fold an earlier one left open: one piece inside, the next outside.
      ? htmlPieces(block.text).map((piece, j) => ({ closes: piece.closes, opens: piece.opens, draw: (inners: Inners = []) =>
        isOnlyComments(piece.text) ? null
        : <div key={`${i}.${j}`} data-markdown-html="" className={spaceOf(i)}>{inline({ text: piece.text, media: [] }, undefined, { inners })}</div> }))
      : [{ closes: 0, opens: 0, draw: () => {
      const space = spaceOf(i), body = place === "body";
      // Files of one kind written one after another are one piece, drawn where the first is (where the code block it
      // stands for is, when it stands for one).
      const own = body ? paragraphs[i] : null;
      if (own) {
        if (paragraphs[i - 1]?.kind === own.kind) return null;
        const group: EmbedSource[] = [];
        for (let j = i; paragraphs[j]?.kind === own.kind; j++) group.push(paragraphs[j]!.source);
        const after = i + group.length < blocks.length ? flow.frameAfter : undefined;
        return <Fragment key={i}>{FILE_PARTS[own.kind].ownParagraph!(group, { space: standing.has(blocks[i - 1]!) ? spaceOf(i - 1) : space, after, standing: stoodFor[i] ?? [] })}</Fragment>;
      }
      if (standing.has(block)) return null;
      switch (block.type) {
        case "heading": {
          const Heading = block.level < 4 ? "h3" : "h4";
          return <Heading key={i} data-anchor={anchors.get(block)} className={cn(space, flow.heading(block.level))}>{inline(block.text)}</Heading>;
        }
        case "p": {
          const endsBody = body && i === blocks.length - 1;
          // An item's first words stand beside its mark.
          if (place === "item" && i === 0) return <Fragment key={i}>{inline(block.text)}</Fragment>;
          // The block holds the space, so the words shown for an image that cannot be drawn keep it too.
          if (isFigure(block.text.text)) return <div key={i} className={space}>{inline(block.text, "", undefined, endsBody)}</div>;
          return <p key={i} className={cn(space, flow.prose)}>{inline(block.text, undefined, undefined, endsBody)}</p>;
        }
        case "quote":
          // A ">" alone holds nothing to draw.
          return !block.blocks.length ? null : <blockquote key={i} className={cn(space, QUOTE)}>{draw(block.blocks, "quote", depth)}</blockquote>;
        case "list": {
          // A list under an item takes its bullets in the next shape (disc, circle, square) as GitHub draws them.
          const Tag = block.ordered ? "ol" : "ul";
          return <Tag key={i} start={block.ordered ? block.start : undefined}
            className={cn(space, flow.prose, flow.list, block.ordered ? "list-decimal" : BULLETS[Math.min(depth, 2)])}>
            {block.items.map((item, j) => <li key={j} className={j ? listSpace(flow, block.items[j - 1]!.blocks, item.blocks[0]) : undefined}>
              {draw(item.blocks, "item", depth + 1)}</li>)}
          </Tag>;
        }
        case "rule":
          return <hr key={i} className={cn(space, flow.prose, "border-0 border-t border-line")} />;
        case "table":
          return <TableFrame key={i} className={space}>
            <table className={cn("w-auto border-collapse", flow.table)}>
              <tbody>
                {block.rows.map((row, j) => (
                  <tr key={j}>
                    {row.map((cell, k) => (
                      <td key={k} data-fit={cellWords(cell.text)} className={cn("text-left align-top", CELL_FLOOR)}>
                        {inline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>;
        case "code": {
          // A frame's look is the place's; a figure's space is its own.
          const frame = (at?: string) => ({ className: cn(at, flow.codeFrame, flow.code), codeClassName: flow.code });
          const plain = (at?: string) => <CodeBlock text={block.text} language={block.closed ? block.language : undefined} {...frame(at)} />;
          // Only a closed fence is drawn as its kind: one still being written stays ordinary code until it closes.
          const kind = block.closed ? fenceKind(block.language) : null;
          if (!kind) return <Fragment key={i}>{plain(space)}</Fragment>;
          return <Fragment key={i}>{FENCE_PARTS[kind].draw({ text: block.text, medium: block.medium, space, frame, plain,
            figureClassName: flow.diagram, captionClassName: flow.caption, galleryReportKey,
            mediumId: medium => markdownMediumId(key, medium), open })}</Fragment>;
        }
      }
    } }]));
  };
  return (
    <MarkdownGallery.Provider value={galleryValue}><div data-markdown-body="" data-report-variant={variant} className={cn(flow.root, FOLD, "[&>:first-child]:mt-0")}>
      {draw(shown, "body", 0)}
    </div>{viewer}</MarkdownGallery.Provider>
  );
});

/**
 * The blocks as drawn, those under an HTML piece that leaves folds or sections open (`opens`) drawn inside the
 * innermost one still open, each closing tag before a later piece (`closes`) stepping out of one.
 */
function nest(pieces: { closes: number; opens: number; draw: (inners?: Inners) => ReactNode }[]): ReactNode[] {
  const out: ReactNode[] = [];
  const frames: { draw: (inners: Inners) => ReactNode; inners: Inners; level: number; key: number }[] = [];
  const add = (node: ReactNode, key: number) => {
    const frame = frames.at(-1);
    (frame ? frame.inners[frame.level - 1]! : out).push(<Fragment key={key}>{node}</Fragment>);
  };
  const close = () => { const frame = frames.pop()!; add(frame.draw(frame.inners), frame.key); };
  pieces.forEach(({ closes, opens, draw }, key) => {
    for (; closes > 0 && frames.length; closes--) if (--frames.at(-1)!.level === 0) close();
    if (opens) frames.push({ draw, inners: Array.from({ length: opens }, () => []), level: opens, key });
    else add(draw(), key);
  });
  while (frames.length) close();
  return out;
}

function MarkdownMedia({ file, alt, inline = false, variant, space, mediaId, galleryReportKey }: {
  file: FileMediaSource & Pick<MarkdownFile, "path" | "href">; alt: string; inline?: boolean; variant?: "note"; space?: string; mediaId?: string; galleryReportKey?: string;
}) {
  const { t } = useTranslation("reader");
  const [broken, setBroken] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const gallery = useContext(MarkdownGallery);
  const flow = FLOW[variant ?? "page"];
  const { path, src, href } = file;
  const kind = mediaKind(file.name);
  if (!src || !kind || file.readable === false || broken) {
    // A file this browser could not show or play leads to its own bytes; a missing or unreadable one to its folder.
    const content = <>{mediaUnavailable(t, kind, alt || path)}{" "}
      {broken && src ? <FileLinkAnchor link={savedFileLink(src)} /> : href && <a href={href}>{t("image.openFile")}</a>}</>;
    return inline ? <span className="text-sm text-muted">{content}</span> : <Message size="line" tone="info" icon="image" className={space} title={content} />;
  }
  const open = () => { if (mediaId) gallery?.open(trigger.current, mediaId); };
  const triggerProps = { "data-report-image-trigger": "", "data-report-key": galleryReportKey,
    "data-image-path": path, "data-image-alt": alt, "data-media-id": mediaId };
  const preview = kind === "audio"
    ? <TaskAudio src={src} label={alt || path} onError={() => setBroken(true)} className={flow.audio} />
    : kind === "video"
    ? variant === "note"
      ? <button ref={trigger} type="button" onClick={open} {...triggerProps} className="block max-w-full cursor-zoom-in">
          <VideoPoster src={src} onError={() => setBroken(true)} className={flow.video} />
        </button>
      : <ExpandableTaskVideo
          src={src}
          label={alt || path}
          onError={() => setBroken(true)}
          className={flow.video}
          onExpand={mediaId ? from => gallery?.open(from, mediaId) : undefined}
          triggerProps={triggerProps}
        />
    : <button ref={trigger} type="button" className="block max-w-full cursor-zoom-in" {...triggerProps} onClick={open}>
        <ShapedImage src={src} alt={alt} onError={() => setBroken(true)} className={flow.image} />
      </button>;
  const player = kind === "video" && variant !== "note";
  // The frame is as wide as what it shows, and its caption folds within that: only a small picture's is given more.
  const frame = cn(flow.figure, !player && flow.mediaFrame, alt && "min-w-[min(100%,12rem)]");
  const caption = cn("w-0 min-w-full", inline ? "mt-1 text-xs text-muted" : flow.caption);
  return <>
    {inline ? <span className={cn(flow.inlineFigure, frame)}>{preview}
      {alt && <span className={caption}>{alt}</span>}</span>
      : <figure className={cn(space, frame)}>{preview}{alt && <figcaption className={caption}>{alt}</figcaption>}</figure>}
  </>;
}

/** Task references keep Task ownership; loading another task's metadata uses the same resources as ReportBody. */
function TaskMarkdownMedia({ owner, path, knownFile, known, ...props }: {
  owner: string; path: string; knownFile?: TaskDetail["files"][number]; known: boolean;
  alt: string; inline?: boolean; variant?: "note"; space?: string; mediaId?: string; galleryReportKey?: string;
}) {
  const root = useWorkspaceInfo(info => info.root);
  const query = useQuery({ ...resources.taskFiles(root, owner), enabled: !known });
  const file = known ? knownFile : query.data?.files.find(file => file.name === path);
  const source = file ? taskMediaSource(owner, path, file) : { name: path, src: null };
  return <MarkdownMedia key={file?.revision ?? "unavailable"} {...props} file={{ ...source, path, href: taskFilesLink(owner, file ? path : "") }} />;
}

/**
 * Prose references and explicit links name entities by ID. Local paths (in a link, in
 * code, or bare) go through `localTarget`: a Task-folder path opens as it opens (fileOpening: a file in the viewer), any other place
 * shows its whole path with a copy button. Other code stays literal.
 */
const InlineMarkdown = memo(function InlineMarkdown({ content, html: block, scope, codeRoots, onFollow, variant, galleryReportKey, mediaBlockSpace, mediaKey, endsBody, inHistory }: {
  /** Set for an HTML block: its words are not read as Markdown; `inners` go in the folds or sections it leaves open. */
  content: InlineContent; html?: { inners: Inners }; scope: EmbedScope; codeRoots: readonly string[]; onFollow: FollowLink; variant: "note" | undefined; galleryReportKey: string | undefined; mediaBlockSpace: string | undefined; mediaKey: string;
  /** These words close the body: a frame they end with keeps no space after it. */
  endsBody?: boolean;
  inHistory?: boolean;
}) {
  const { t } = useTranslation("reader");
  const { task, files, origin } = scope;
  const tree = block ? htmlNodes(content.text) : inlineNodes(content.text, { markdown: true });
  // The node the body ends on, when it does: no words follow a frame drawn for it, so it keeps no space after it.
  const closing = endsBody ? [...tree].reverse().find(node => node.kind !== "text" || node.text.trim()) : undefined;
  const reference = (written: string, label?: ReactNode) => {
    const target = parseEntityReference(written);
    return target ? <EntityReference reference={target} task={task?.id ?? null} origin={origin} label={label} onFollow={onFollow} />
      : label === undefined ? written : label;
  };
  // An address of another origin opens in a new tab, shown as written (folding as the body folds). One of this origin
  // stays in this tab: a known task or its file as the reference to it, a state of the screen as a history step.
  const web = (href: string, label: ReactNode): ReactNode => {
    const target = webTarget(href, origin);
    if (target.kind === "away") return <a href={href} target="_blank" rel="noreferrer noopener">{label ?? href}</a>;
    const managed = addressTarget(href, scope);
    if (managed) return place(managed, label);
    if (target.task) return <WebTaskLink address={target.task.address} href={href} label={label} screen={target.screen} onFollow={onFollow} />;
    return <ScreenLink href={href} label={label} screen={target.screen} />;
  };
  const gallery = useContext(MarkdownGallery);
  const place = (target: LocalTarget, label: ReactNode, image = false, mediaId?: string): ReactNode => {
    // The place flows with the sentence: the path folds at any letter but keeps its copy beside its last one, and
    // on a phone the copy's 44px press reaches past its 20px mark instead of making its line taller.
    if (target.kind === "outside") {
      const copy = <CapCentred className="ms-0.5"><Button variant="quiet" size="icon" className="size-5 min-h-5" aria-label={`${t("files.copyPath")}: ${target.path}`} title={target.path}
        onClick={() => void writeClip(textClip(target.path))}><Icon name="copy" className="size-3" /></Button></CapCentred>;
      // A file in the task's code places opens in the viewer; any other place is its path to copy.
      const opens = !!task && !target.path.endsWith("/") && codeRoots.some(top => target.path.startsWith(top.endsWith("/") ? top : `${top}/`));
      const press = (inner: ReactNode, named: boolean) => opens ? <button type="button" onClick={() => openView(task!.id, target.path)}
        {...named ? { "data-code-path": target.path, "aria-label": target.path } : { tabIndex: -1, "aria-hidden": true }}
        className="inline cursor-pointer text-left [color:inherit] underline decoration-1 underline-offset-2">{inner}</button> : inner;
      // A path folds only after a "/", its file's name kept whole with its copy mark; a label folds as words do.
      const at = label ? -1 : target.path.lastIndexOf("/");
      const folders = target.path.slice(0, at + 1).split("/").slice(0, -1).flatMap((part, i) => [`${part}/`, <wbr key={i} />]);
      const text = <>{folders.length > 0 && press(folders, false)}<span className={cn(!label && "whitespace-nowrap")}>{press(label || target.path.slice(at + 1), true)}{copy}</span></>;
      return label ? <span title={target.path}>{text}</span>
        : <code title={target.path} className={cn("font-[monospace] text-sm [overflow-wrap:anywhere]", !opens && "text-muted")}>{text}</code>;
    }
    const { id: owner, path, file } = target;
    // Any image reference not drawn as its file's link is media.
    if (image && !isFileLink(path)) return <TaskMarkdownMedia owner={owner} path={path} knownFile={file} known={owner === task?.id}
      alt={typeof label === "string" ? label : ""} inline={mediaBlockSpace === undefined} space={mediaBlockSpace} variant={variant} mediaId={mediaId} galleryReportKey={galleryReportKey} />;
    const name = label || (path.endsWith("/") ? path : path.split("/").at(-1));
    const href = taskFilesLink(owner, path);
    // Keep the native inline hit box: a font's glyph box need not be 1em tall. Padding derived from
    // that assumption can reach into the next line on macOS and steal its link's press.
    return <a href={href} title={path}
      onClick={(event) => {
        if (!plainPress(event)) return;
        event.preventDefault();
        const from = event.currentTarget;
        if (gallery && fileOpeningInReader(owner, path).image) {
          if (mediaId && gallery.open(from, mediaId)) return;
          const slide = scope.sourceFile && fileMediaSlide(href, from.textContent || path, taskMediaSource(owner, path, file));
          if (slide && gallery.open(from, slide)) return;
        }
        openReaderFile(owner, path);
      }}>{name}<OpensHereMark /></a>;
  };
  // Words outside code read their character references (&amp;, &middot;) as GitHub does.
  const references = (value: string) => splitText(value, entityReferences, written => reference(written), decodeEntities);
  /** Where a written link leads, a Markdown one or an HTML one alike; `label` empty shows the address's own name. */
  const linkTo = (href: string, label: ReactNode, mediaId?: string): ReactNode => {
    const published = files?.find(file => file.path === href);
    if (published?.removed) return <Removed name={typeof label === "string" && label ? label : published.name} path={href} />;
    if (published) return published.href ? <a href={published.href} target="_blank" rel="noreferrer noopener"
      onClick={mediaId ? event => {
        if (plainPress(event) && gallery?.open(event.currentTarget, mediaId)) event.preventDefault();
      } : undefined}>{label || published.name}</a>
        : <span className="text-muted" title={href}>{t("files.unavailable", { name: typeof label === "string" && label ? label : published.name })}</span>;
    // A heading of the same text: scrolled to in place, the screen's own address kept.
    if (href.startsWith("#")) return <a href={href} onClick={event => {
      if (!plainPress(event)) return;
      event.preventDefault();
      const name = headingAnchor(safeDecode(href.slice(1)));
      const heading = event.currentTarget.closest("[data-markdown-body]")?.querySelector(`[data-anchor="${CSS.escape(name)}"]`);
      if (heading) bringToTop(heading);
    }}>{label || href}</a>;
    const target = writtenTarget(href, scope);
    if (target) return place(target, label || null, false, mediaId);
    // Only HTTP(S) and mail addresses open outside.
    if (/^https?:\/\//i.test(href)) return web(href, label || null);
    if (/^mailto:/i.test(href)) return <a href={href}>{label || href.slice(7)}</a>;
    return reference(href, label);
  };
  /** An HTML image's address, found as Markdown's image is: a Task's or a published file. A web image is not fetched
   * (no request leaves the screen for what a text names), so its words show instead. */
  const imageSrc = (src: string) => imageSource(imageTarget(src, scope))?.src ?? null;
  const paths = (value: string) => splitText(value, BARE_PATH, (path) => {
    const target = pathTarget(path, scope);
    return target ? place(target, null) : path;
  }, references);
  const urls = (value: string) => splitText(value, bareUrls, (href) => web(href, null), paths);
  /** A Markdown link or image, `label` its drawn words (HTML in it included). */
  const link = (node: Extract<InlineNode, { kind: "link" }>, label: ReactNode) => {
    const { image, href } = node;
    const medium = content.media.find(item => item.at === node.at)?.medium;
    const ref = image ? deliverableReference(href) : null;
    if (ref) {
      const flow = FLOW[variant ?? "page"];
      return <DeliverableFrame key={href} deliverable={ref.id} version={ref.version} part={ref.part} against={ref.against} show={ref.show}
        caption={node.label} size="inline" onFollow={onFollow} mediaKey={mediaKey} galleryReportKey={galleryReportKey} inHistory={inHistory}
        occurrence={medium?.kind === "file" ? medium.occurrence : undefined}
        className={cn(mediaBlockSpace ?? flow.frameInText, node !== closing && flow.frameAfter)} />;
    }
    const mediaId = medium && markdownMediumId(mediaKey, medium);
    if (image) {
      const target = imageTarget(href, scope);
      if (!target) return <span>{node.label}</span>;
      if (!("kind" in target) && target.removed) return <Removed name={node.label || target.name} path={href} />;
      if ("kind" in target) return place(target, node.label, true, mediaId);
      return isFileLink(target.name) ? linkTo(href, node.label, mediaId)
        : <MarkdownMedia file={target} alt={node.label} inline={mediaBlockSpace === undefined} space={mediaBlockSpace}
          variant={variant} mediaId={mediaId} galleryReportKey={galleryReportKey} />;
    }
    return linkTo(href, label, mediaId);
  };
  const code = (inner: string) => {
    const target = codeTarget(inner, scope);
    return target ? place(target, null) : <code className="font-[monospace] text-sm">{inner}</code>;
  };
  /**
   * The line's one tree (inlineNodes), drawn: HTML's elements with only their permitted attributes. Words go through
   * `urls` (addresses, paths, entity references), a link's and code's as written, an HTML block's as written too. `inners`: the
   * blocks for the folds or sections an HTML block leaves open, outermost first.
   */
  const draw = (tree: InlineNode[], { plain, inners = [] }: { plain: boolean; inners?: Inners }): ReactNode[] => {
    const open: InlineNode[] = [];
    const find = (nodes: InlineNode[]) => nodes.forEach(node => {
      if (node.kind !== "element") return;
      if (node.open && CONTAINERS.has(node.tag)) open.push(node);
      find(node.children);
    });
    find(tree);
    // What each node links to, how its words read and whether its children are drawn is nodeReading's: the Files tab
    // reads the Deliverables field's links by the same (file-references.ts). Here only the drawing.
    const nodes = (list: InlineNode[], parent: string, reading: Reading): ReactNode[] => list.map((node, key) => {
      const { link: address, words, children: under } = nodeReading(node, reading);
      const inner = (tag: string) => under && "children" in node ? nodes(node.children, tag, under) : [];
      switch (node.kind) {
        case "text": return TABLE_PARTS.has(parent) && !node.text.trim() ? null
          : <Fragment key={key}>{words === "addresses" ? urls(node.text) : decodeEntities(node.text)}</Fragment>;
        case "code": return <Fragment key={key}>{code(node.text)}</Fragment>;
        case "strong": return <strong key={key}>{inner("strong")}</strong>;
        // No link inside a link: an inner one is its words. An image's words are its label.
        case "link": {
          const label = inner("a");
          return <Fragment key={key}>{address === null ? label : link(node, label.length ? <>{label}</> : null)}</Fragment>;
        }
      }
      const { attrs, tag } = node;
      const children = inner(tag);
      if (tag === "a") return <Fragment key={key}>{address ? linkTo(address, children.length ? <>{children}</> : null) : children}</Fragment>;
      if (tag === "img") return <HtmlImage key={key} src={attrs.src ? imageSrc(attrs.src) : null} alt={attrs.alt ?? ""} width={attrs.width} height={attrs.height} align={attrs.align} title={attrs.title} />;
      if (tag === "picture") return <Fragment key={key}>{children}</Fragment>;
      const at = open.indexOf(node);
      const inside = tag === "table" ? wrapRows(node.children, children) : at >= 0 ? [...children, <Fragment key="inner">{inners[at]}</Fragment>] : children;
      // An HTML heading takes its anchor as a Markdown one does.
      const anchor = /^h[1-6]$/.test(tag) ? { "data-anchor": headingAnchor(nodeWords(node.children)) } : {};
      const element = createElement(tag, { key, ...htmlProps(attrs), ...anchor, className: HTML_LOOK[tag] }, ...(VOID_TAGS.has(tag) ? [] : inside));
      return tag === "table" ? <TableFrame key={key}>{element}</TableFrame> : element;
    });
    return nodes(tree, "", { asWritten: plain, inLink: false });
  };
  return <>{draw(tree, block ? { plain: true, inners: block.inners } : { plain: false })}</>;
});

const safeDecode = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };

/** Same-origin anchor that intercepts plain clicks for screen routes while preserving browser navigation otherwise. */
function ScreenLink({ href, label, screen }: { href: string; label: ReactNode; screen: boolean }) {
  return <a href={href} onClick={screen ? (event) => {
    if (!plainPress(event)) return;
    event.preventDefault();
    openScreenLink(href);
  } : undefined}>{label ?? href}</a>;
}

/** Subscribes only to the presence of one task address referenced by a same-origin URL. */
function WebTaskLink({ address, href, label, screen, onFollow }: {
  address: string; href: string; label: ReactNode; screen: boolean; onFollow: FollowLink;
}) {
  const exists = useTaskExists(address);
  if (exists) return <TaskReference id={address} label={label ?? address} onFollow={screen ? id => onFollow(id, href) : onFollow} />;
  return <ScreenLink href={href} label={label} screen={screen} />;
}

/** Parts of a table where the line breaks between its tags are no words. */
const TABLE_PARTS = new Set(["table", "thead", "tbody", "tfoot", "tr", "colgroup"]);
function wrapRows(nodes: InlineNode[], drawn: ReactNode[]): ReactNode[] {
  // A table's rows written straight under it are its body's, its columns its column group's, as the browser reads them.
  const out: ReactNode[] = [];
  let group: { tag: "tbody" | "colgroup"; items: ReactNode[] } | null = null;
  const flush = (key: number) => { if (group) out.push(createElement(group.tag, { key: `g${key}` }, ...group.items)); group = null; };
  nodes.forEach((node, i) => {
    const tag = node.kind === "element" && node.tag === "tr" ? "tbody" : node.kind === "element" && node.tag === "col" ? "colgroup" : null;
    if (tag && group?.tag !== tag) flush(i);
    if (tag) (group ??= { tag, items: [] }).items.push(drawn[i]);
    else { flush(i); out.push(drawn[i]); }
  });
  flush(nodes.length);
  return out;
}

/** The permitted attributes as React writes them. */
function htmlProps(attrs: Record<string, string>): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(attrs)) {
    if (name === "colspan") props.colSpan = Number(value);
    else if (name === "rowspan") props.rowSpan = Number(value);
    else if (name === "valign") props.vAlign = value;
    else if (name === "open") props.open = true;
    else if (name === "start" || name === "span") props[name] = Number(value);
    else props[name] = value;
  }
  return props;
}

/** What the page's reset takes from a tag, given back as a README reads (a list's marks, a table's lines, a heading's size). */
const HTML_LOOK: Record<string, string> = {
  h1: "mt-type-section text-xl font-semibold first:mt-0", h2: "mt-type-section text-lg font-semibold first:mt-0",
  h3: "mt-type-section text-md font-semibold first:mt-0", h4: "mt-type-section font-semibold first:mt-0",
  h5: "mt-type-section font-semibold first:mt-0", h6: "mt-type-section font-semibold first:mt-0",
  p: "mt-type-block first:mt-0", ul: "mt-type-block list-disc pl-5 first:mt-0", ol: "mt-type-block list-decimal pl-5 first:mt-0",
  blockquote: `mt-type-block first:mt-0 ${QUOTE}`, details: "mt-type-block first:mt-0", summary: "cursor-pointer",
  pre: "mt-type-block overflow-x-auto font-[monospace] text-sm whitespace-pre first:mt-0",
  code: "font-[monospace] text-sm", tt: "font-[monospace] text-sm", samp: "font-[monospace] text-sm",
  kbd: "rounded-control border border-line px-1 font-[monospace] text-sm", u: "underline", hr: "my-3 border-line",
  table: "w-auto border-collapse text-sm",
  dt: "font-semibold", dd: "pl-5",
};

/** An HTML image as GitHub draws it, in the line; its words (alt) where it cannot be shown. */
function HtmlImage({ src, alt, width, height, align, title }: { src: string | null; alt: string; width?: string; height?: string; align?: string; title?: string }) {
  const [broken, setBroken] = useState(false);
  const [come, setCome] = useState(false);
  if (!src || broken) return alt ? <span className="text-sm text-muted">{alt}</span> : null;
  // Its room before it has come, as it then stands: as wide as the text asks, or as it is, in its own shape,
  // and tinted so that it does not read as a gap in the text.
  const size = settledSize(src);
  return <img src={src} alt={alt} title={title} width={width ?? size?.w} height={height} {...{ align }} loading="lazy"
    style={size ? { aspectRatio: `${size.w} / ${size.h}` } : undefined}
    onLoad={() => setCome(true)} onError={() => setBroken(true)} className={cn("inline max-w-full align-middle", !come && "bg-well")} />;
}

/** A published file cleaned away: its name, said to be removed, in the words' place. */
function Removed({ name, path }: { name: string; path: string }) {
  const { t } = useTranslation("reader");
  return <span data-file-removed className="text-muted" title={path}>{t("files.removed", { name })}</span>;
}
