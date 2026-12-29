import { useCallback, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { create } from 'zustand';
import { cn } from '@/lib/utils';
import { sizeObserver, useSurfaceDocument } from '@/lib/surface';
import { useConversation } from './coordinator';

/** How many of its words the row's tools have room for (useRowWords): all of them (never on a phone), only the one a tool
 * keeps while the row can hold it (Done, while a question waits), or none: marks alone. */
type RowWords = 'none' | 'kept' | 'all';
/** Until a row has measured itself, the tool that keeps a word says it. */
const UNMEASURED: RowWords = 'kept';

/** The visible conversation controls' DOM anchor, and the document it is drawn in (the conversation's own window, when it
 * has gone into one: the same element moves there). The reader keeps ownership of its task action. `words`: what the row
 * the tools stand in now has room to say beside their marks. */
export const useTaskActionSlot = create<{ element: HTMLSpanElement | null; page: Document | null; words: RowWords }>(() => ({ element: null, page: null, words: UNMEASURED }));

/** The coordinator input's quiet square tools (#, /, a recording's cancel): 32px under a pointer, the 44px a finger takes on a
 * phone or a touch screen (`narrow` or `pointer-coarse`, the same for every part of the row: inputFinger). Its “+” (AttachButton), model, microphone and send keep the same height and centre. */
export const inputTool = 'grid size-8 flex-none place-items-center rounded-control text-md text-muted hover:bg-hover hover:text-ink active:bg-line disabled:opacity-38 narrow:size-11 pointer-coarse:size-11';
/** A finger's 44px face for the coordinator input's round parts, on a phone or a touch screen. */
export const inputFinger = 'narrow:size-11 pointer-coarse:size-11';
/** The microphone while nothing is written, open or folded: the round tool with its edge, as the one line's other round
 * tools are (the way into the conversation, its moves); Send, once there are words, keeps the filled ink. */
export const inputSpeak = 'border-lit-line bg-raised text-ink hover:border-lit-line hover:bg-hover hover:text-ink';

/** What every button in the conversation's rows shares (its end row, the folded row over the input, the queue's toggle):
 * a control's height and corner, no shadow, and a finger's 44px round it: a mark, narrower than that, reaches half the
 * gap to its neighbours on each side. */
const ROW_BUTTON = "inline-flex h-(--control) flex-none cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-control px-3 text-sm tabular-nums text-muted transition-[background-color,border-color,color,translate] duration-(--motion-fast) ease-out hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-38 touch-target [--frame-line:1px] [--touch-room-x:--spacing(0.5)] narrow:[--touch-room-x:--spacing(1)]";

/** A tool of the open conversation itself (back to a reply, a parked draft, to the end): a hairline round it. */
export const conversationTool = cn(ROW_BUTTON, "border border-lit-line bg-raised");
/** A tool of the folded row over the input: quiet on a computer, framed on a phone. */
export const quietTool = cn(ROW_BUTTON, "border-0 narrow:border narrow:border-lit-line narrow:bg-raised narrow:hover:bg-hover");

/**
 * A task action in either row: the quiet tool, except Done, which closes the task and so is the one outline button on
 * every screen, told apart from the actions beside it without a second filled block next to Send. A pin left on
 * (auto swipe) stands on the tint.
 */
const rowTool = cn(quietTool,
  "data-task-done:border data-task-done:border-lit-line data-task-done:bg-raised data-task-done:font-medium data-task-done:text-ink data-task-done:hover:bg-hover data-task-done:active:enabled:translate-y-px",
  "data-task-done:data-accepted:border-done data-task-done:data-accepted:text-done data-task-done:data-accepted:opacity-100",
  "data-auto-swipe:aria-pressed:bg-tint data-auto-swipe:aria-pressed:text-ink data-auto-swipe:aria-pressed:active:bg-tint-strong");

/** How a task action is drawn: with its words, or on a phone and in a short row with its mark alone, named for what it
 * does (TaskActions). */
export type ActionLook = 'tool' | 'mark';
/** A row's tool reduced to its mark (ActionLook 'mark'): a square, as every icon button is. */
export const markTool = "w-(--control) justify-center px-0";

/** The look of a task action where the task actions stand now. */
export function useRowTool() {
  return rowTool;
}

/** Where the conversation's own tools stand now: its folded row while it is folded here, else the open conversation
 * (or its own window). Each tool is drawn in that one place. */
export function useToolsHere(folded: boolean) {
  const expanded = useConversation(state => state.expanded);
  const own = useSurfaceDocument() !== document;
  return folded ? !expanded && !own : expanded || own;
}

/** What gives way in the conversation's row to what stands in it (the last words): it may shrink, so the
 * row never spills, cut with an ellipsis. Where the row wraps (`data-row-split`), it takes what its line leaves, so its
 * long words never send it to a line of its own. */
export const ROW_GIVES_WAY = 'min-w-0 shrink [[data-row-split]>&]:max-w-max [[data-row-split]>&]:grow [[data-row-split]>&]:basis-30';
/** The width a giving-way item keeps readable (its mark and a few words), counted for it when the tools ask for room. */
const ROW_LEAST = 120;

/** The ways back standing in the conversation's row (to a reply, to a parked draft). In one line they are the row's own
 * items; where the line cannot hold them whole beside the tools, they take a line of their own above (useRowWords). */
export function RowReturns({ children }: { children: ReactNode }) {
  return <div data-row-returns className="contents [[data-row-split]>&]:order-first [[data-row-split]>&]:flex [[data-row-split]>&]:basis-full [[data-row-split]>&]:flex-wrap [[data-row-split]>&]:gap-2">{children}</div>;
}

const ROW_WORDS: readonly RowWords[] = ['none', 'kept', 'all'];

/**
 * The one rule for how the conversation's row (folded over the input, or the open conversation's foot) holds what stands
 * in it, so that nothing covers anything else. The tools (`group`) say as many words as the row has room for beside what
 * stands whole, the ways back (RowReturns) read whole, and ROW_LEAST for each item giving way: all their words (a
 * computer), else only the one a tool keeps (RowWords), else none. Where even the marks leave a way back no room to be
 * read whole, the ways back take a line of their own above (`data-row-split` on the row), and the words are fitted to the
 * line under it.
 * The room is counted from those widths, not from where things stand now, so what a mark leaves free never changes the
 * answer: the words come back as soon as the row is as wide as they were with them. `on`: this row is the one on screen
 * (only one measures at a time).
 */
export function useRowWords(row: RefObject<HTMLElement | null>, group: RefObject<HTMLElement | null>, on: boolean, phone: boolean) {
  const page = useSurfaceDocument();
  useLayoutEffect(() => {
    const line = row.current, tools = group.current;
    const set = (words: RowWords) => { if (useTaskActionSlot.getState().words !== words) useTaskActionSlot.setState({ words }); };
    if (!on) return;
    if (!line || !tools) { set(UNMEASURED); return; }
    // How wide the tools were when they last did not fit saying as much as that.
    let wanted: Partial<Record<RowWords, number>> = {};
    const gap = (element: Element) => parseFloat(getComputedStyle(element).columnGap || '0') || 0;
    // How much smaller than laid out the row is drawn while its conversation opens (it grows into place, which changes no
    // size a size observer sees): a width is read as laid out, so that opening at a width answers as being dragged to it.
    let drawnAt = 1;
    const width = (box: Element | Range) => box.getBoundingClientRect().width / drawnAt;
    // What stands beside the tools, the ways back one by one.
    const beside = () => [...line.children].filter(child => child !== tools).flatMap(child => child.matches('[data-row-returns]')
      ? [...child.children].map(element => ({ element, back: true })) : [{ element: child, back: false }]);
    // How wide the tools are as drawn: each stands whole (flex-none), so their sum is what they need, wherever the row
    // would push them (right-aligned, they spill out at the left, which no scroll width counts).
    const drawnWidth = () => {
      const shown = [...tools.children].filter(child => width(child) > 0);
      return shown.reduce((sum, child) => sum + width(child), 0) + Math.max(0, shown.length - 1) * gap(tools);
    };
    // The same as marks alone: a mark is as wide as it is high (markTool).
    const marksWidth = () => [...tools.querySelectorAll('button')].reduce((sum, button) => {
      const box = button.getBoundingClientRect();
      return sum - Math.max(0, box.width - box.height) / drawnAt;
    }, drawnWidth());
    const fit = () => {
      const style = getComputedStyle(line);
      drawnAt = line.getBoundingClientRect().width / parseFloat(style.width) || 1;
      const inner = width(line) - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // What gives way may have been left no width at all: it still stands there and wants its room back.
      const items = beside().filter(item => item.element.getClientRects().length > 0);
      // A way back counts for its whole words, cut now or not: read from the text itself and to the fraction (a scroll
      // width is rounded), so that they are the same wide either way and a width of the row has one answer.
      const whole = (element: Element) => [...element.querySelectorAll('span')].reduce((sum, span) => {
        const words = page.createRange();
        words.selectNodeContents(span);
        return sum + Math.max(0, width(words) - width(span));
      }, width(element));
      const taken = (list: typeof items) => list.reduce((sum, { element, back }) => sum + gap(line)
        + (back ? whole(element) : getComputedStyle(element).flexShrink !== '0' ? ROW_LEAST : width(element)), 0);
      // Read back from the drawn size within a hair, less than the least step of a layout's widths (1/64px).
      const holds = (wide: number, room: number) => wide <= room + 0.01;
      const split = items.some(item => item.back) && !holds(marksWidth(), inner - taken(items));
      line.toggleAttribute('data-row-split', split);
      const room = inner - taken(split ? items.filter(item => !item.back) : items);
      const most = ROW_WORDS.indexOf(phone ? 'kept' : 'all');
      const at = Math.min(ROW_WORDS.indexOf(useTaskActionSlot.getState().words), most);
      const need = drawnWidth(), more = ROW_WORDS[at + 1];
      if (at > 0 && !holds(need, room)) { wanted[ROW_WORDS[at]!] = need; set(ROW_WORDS[at - 1]!); }
      else if (at < most && more && holds(wanted[more] ?? 0, room)) set(more);
      else set(ROW_WORDS[at]!);
    };
    const view = page.defaultView ?? window;
    const sizes = sizeObserver(line, fit);
    // The slot stands as wide as its tools (flex-none), so each step of words given up or taken back is measured again;
    // the group round it may be held to the room left, and stays as wide through a step that is not enough.
    const slot = tools.matches('[data-task-action-slot]') ? tools : tools.querySelector('[data-task-action-slot]');
    const watch = () => { sizes.disconnect(); sizes.observe(line); if (slot) sizes.observe(slot); for (const { element } of beside()) sizes.observe(element); };
    watch();
    // What else stands in the row coming or going, or its words changing (the last words): measured again.
    const around = new view.MutationObserver(records => { if (records.some(record => !tools.contains(record.target))) { watch(); fit(); } });
    around.observe(line, { childList: true, subtree: true, characterData: true });
    // The tools themselves changing (a task action coming or going): tried with words again.
    const changed = new view.MutationObserver(() => { wanted = {}; fit(); });
    changed.observe(tools, { childList: true });
    if (slot && slot !== tools) changed.observe(slot, { childList: true });
    fit();
    return () => { sizes.disconnect(); around.disconnect(); changed.disconnect(); line.removeAttribute('data-row-split'); set(UNMEASURED); };
  }, [row, group, on, phone, page]);
}

/** Only the visible controls register a slot: the folded row, or the conversation in its current document. */
export function TaskActionSlot({ className, ref }: { className?: string; ref?: RefObject<HTMLSpanElement | null> } = {}) {
  const page = useSurfaceDocument();
  const anchor = useCallback((element: HTMLSpanElement | null) => {
    if (!element) return;
    if (ref) ref.current = element;
    useTaskActionSlot.setState({ element, page });
    return () => {
      if (ref?.current === element) ref.current = null;
      if (useTaskActionSlot.getState().element === element) useTaskActionSlot.setState({ element: null, page: null });
    };
  }, [page, ref]);
  // Change state and Done side by side (TaskActions); what else stands in the row gives way to them.
  return <span ref={anchor} data-task-action-slot className={cn("pointer-events-auto flex flex-none items-center gap-1 narrow:gap-2 empty:hidden", className)} />;
}
