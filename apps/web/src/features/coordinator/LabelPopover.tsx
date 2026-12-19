import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { sizeObserver, useSurfaceDocument } from '@/lib/surface';
import { useEscapeLayer, ESCAPE_LAYER } from '@/lib/escape-layer';
import { useCloseOnPhoneBack } from '@/lib/close-on-back';
import { Icon } from '@/components/ui/icon';
import { LabelFace } from './LabelFace';
import { onReaderMove } from '@/components/ui/hover-card';
import { cancelClipFramedBox, clipFramedBox, duration, easing, reducedMotion, syncStartTimes, type BoxRect } from '@/lib/motion';
import { unfoldTime } from '@/components/ui/fold-motion';

/** The × at a label's end in the input: it takes the label out without opening its card. */
export function LabelRemove({ name, remove }: { name: string; remove: () => void }) {
  return <button type="button" aria-label={name} onMouseDown={event => event.preventDefault()} onClick={remove}
    className="grid size-4 place-items-center rounded-full hover:bg-line"><Icon name="close" className="size-3" /></button>;
}

/** Task, project and reply labels share the same disclosure, surface, dismissal and placement. */
export function LabelPopover({ kind, name, face, faceStyle, tail, header, children, actions }: {
  kind: 'task' | 'project' | 'reply'; name: string; face: ReactNode; faceStyle?: CSSProperties; tail?: ReactNode; header: ReactNode;
  children: ReactNode; actions: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const close = () => setOpen(false);
  return <>
    <LabelFace kind={kind} ref={anchor} contentEditable={false} style={faceStyle}>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} className="inline-flex min-w-0 items-center gap-1"
        onMouseDown={event => event.preventDefault()} onClick={() => setOpen(!open)}>{face}</button>{tail}
    </LabelFace>
    {open && <LabelCard anchor={anchor} name={name} header={header} actions={actions(close)} close={close}>{children}</LabelCard>}
  </>;
}

/**
 * The card a label opens, and a task named in a text opens the same: above what opened it when there is room,
 * below otherwise. Esc, a press outside it or Back on a phone closes it. A card opened from inside another card is
 * drawn in it, so pressing it is not a press outside the first. Opened by what held the focus (a key, a press that
 * focuses), the focus goes to its first action and comes back when it closes; a label that leaves the focus in the
 * input keeps it there. What the card holds can arrive after it opens (a title, a check, a deliverable): its frame
 * glides from the box drawn last to the new one on the same unfold rule as DisclosureBody's swap, anchored by the
 * edge nearest the label, while its content moves with the top and is clipped as the frame uncovers it.
 */
export function LabelCard({ anchor, name, header, children, actions, close, cardRef, autoFocus = true, onPointerEnter, onPointerLeave }: {
  anchor: RefObject<HTMLElement | null>; name: string; header: ReactNode; children: ReactNode; actions: ReactNode; close: () => void;
  cardRef?: RefObject<HTMLDivElement | null>; autoFocus?: boolean;
  onPointerEnter?: HTMLAttributes<HTMLDivElement>["onPointerEnter"]; onPointerLeave?: HTMLAttributes<HTMLDivElement>["onPointerLeave"];
}) {
  const own = useRef<HTMLDivElement>(null);
  const card = cardRef ?? own;
  const inside = useRef<HTMLDivElement>(null);
  const at = useSurfaceDocument();
  useEscapeLayer(true, ESCAPE_LAYER.popup, () => { close(); return true; });
  useCloseOnPhoneBack(true, close);
  useLayoutEffect(() => {
    // The focus as the card's document holds it: an element of the conversation's own window is not this window's HTMLElement.
    if (!autoFocus) return;
    const active = at.activeElement as HTMLElement | null;
    const opener = active && anchor.current?.contains(active) ? active : null;
    if (!opener) return;
    // A reference belongs to the task it was read in. Another task taking its place retires that
    // focus destination before React removes its DOM. Labels in the input keep their own destination.
    let restore = true;
    const stop = opener.closest('[data-reader-content]') ? onReaderMove(() => { restore = false; }) : undefined;
    card.current?.querySelector<HTMLElement>('button, a[href]')?.focus({ preventScroll: true });
    return () => {
      stop?.();
      if (restore && opener.isConnected && (!at.activeElement || at.activeElement === at.body || card.current?.contains(at.activeElement))) opener.focus({ preventScroll: true });
    };
  }, [at, autoFocus]);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (!card.current?.contains(event.target as globalThis.Node) && !anchor.current?.contains(event.target as globalThis.Node)) close();
    };
    at.addEventListener('pointerdown', away, true);
    return () => at.removeEventListener('pointerdown', away, true);
  }, [at]);
  useLayoutEffect(() => {
    if (!card.current || !anchor.current || !inside.current) return;
    const view = at.defaultView!, popup = card.current, content = inside.current;
    const rectOf = (element: HTMLElement): BoxRect => {
      const box = element.getBoundingClientRect();
      return { left: box.left, top: box.top, width: box.width, height: box.height };
    };
    const lerpBox = (from: BoxRect, to: BoxRect, progress: number): BoxRect => ({
      left: from.left + (to.left - from.left) * progress, top: from.top + (to.top - from.top) * progress,
      width: from.width + (to.width - from.width) * progress, height: from.height + (to.height - from.height) * progress,
    });
    const progressOf = (animation: Animation | null) => {
      if (!animation || animation.playState === 'finished' || animation.playState === 'idle') return 1;
      const progress = animation.effect?.getComputedTiming().progress;
      return typeof progress === 'number' && Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
    };
    type Motion = { frame: Animation; body: Animation; from: BoxRect; to: BoxRect; scrollTop: number };
    type ContentMeasure = { natural: BoxRect; styles: CSSStyleDeclaration; scrollTop: number };
    let active: Motion | null = null;
    let drawn: BoxRect | null = null;
    let scrollable = false;
    const setOverflow = (value: '' | 'auto') => { if (popup.style.overflowY !== value) popup.style.overflowY = value; };
    const restoreScroll = (scrollTop: number) => { if (scrollTop > 0) popup.scrollTop = scrollTop; };
    const stop = () => {
      if (!active) return;
      const current = active;
      active = null;
      cancelClipFramedBox(popup);
      current.body.cancel();
      setOverflow(scrollable ? 'auto' : '');
      restoreScroll(current.scrollTop);
    };
    const sameBox = (a: BoxRect, b: BoxRect) => Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5
      && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
    const measureContent = (): ContentMeasure => ({ natural: rectOf(content), styles: getComputedStyle(popup), scrollTop: popup.scrollTop });
    // Read everything before writing the new position, so one content change costs no extra synchronous layout.
    function layout(measure: true): { box: BoxRect; content: ContentMeasure };
    function layout(measure?: false): { box: BoxRect };
    function layout(measure = false): { box: BoxRect; content?: ContentMeasure } {
      const label = anchor.current!.getBoundingClientRect();
      const room = { width: view.innerWidth, height: view.innerHeight };
      popup.style.maxHeight = `${Math.max(0, room.height - 16)}px`;
      const measured = popup.getBoundingClientRect();
      scrollable = popup.scrollHeight > popup.clientHeight + 0.5;
      const contentMeasure = measure ? measureContent() : undefined;
      const above = label.top - 6 - measured.height;
      const below = label.bottom + 6;
      const preferred = above >= 8 ? above : below;
      const left = Math.max(8, Math.min(label.left, room.width - measured.width - 8));
      const top = Math.max(8, Math.min(preferred, room.height - measured.height - 8));
      popup.style.left = `${left}px`;
      popup.style.top = `${top}px`;
      const box = { left, top, width: measured.width, height: measured.height };
      return contentMeasure ? { box, content: contentMeasure } : { box };
    };
    const move = (from: BoxRect, to: BoxRect, measure: ContentMeasure) => {
      stop();
      drawn = to;
      const { natural, styles, scrollTop } = measure;
      const chrome = (Number.parseFloat(styles.borderTopWidth) || 0) + (Number.parseFloat(styles.borderBottomWidth) || 0)
        + (Number.parseFloat(styles.paddingTop) || 0) + (Number.parseFloat(styles.paddingBottom) || 0);
      const distance = Math.max(Math.abs(to.height - from.height), Math.abs(to.top - from.top), Math.abs(to.left - from.left));
      if (reducedMotion() || distance < 0.5) { setOverflow(scrollable ? 'auto' : ''); return; }
      const visible = (box: BoxRect) => Math.min(natural.height, Math.max(0, box.height - chrome));
      const clip = (height: number) => {
        const inset = Math.max(0, natural.height - height);
        return inset < 0.5 ? 'inset(0px 0px 0px 0px)' : `inset(0px 0px ${inset}px 0px)`;
      };
      const dx = from.left - to.left, dy = from.top - to.top;
      const radius = styles.borderRadius;
      const time = unfoldTime(distance, duration('unfold'), duration('slow')), curve = easing('unfold');
      const frame = clipFramedBox(popup, from, to, { fromRadius: radius, toRadius: radius, duration: time, easing: curve, hostRect: to });
      if (!frame) { setOverflow(scrollable ? 'auto' : ''); return; }
      // The card's own scroll container is lifted while the painted frame moves; cards that never scroll keep no inline overflow.
      setOverflow('');
      const body = content.animate([
        { transform: `translate3d(${dx}px, ${dy}px, 0px)`, clipPath: clip(visible(from)) },
        { transform: 'translate3d(0px, 0px, 0px)', clipPath: clip(visible(to)) },
      ], { duration: time, easing: curve });
      syncStartTimes([body], frame.startTime);
      active = { frame, body, from, to, scrollTop };
      const motion = active;
      void Promise.allSettled([frame.finished, body.finished]).then(() => {
        if (active !== motion) return;
        active = null;
          setOverflow(scrollable ? 'auto' : '');
        restoreScroll(scrollTop);
      });
    };
    const place = () => {
      if (active) stop();
      drawn = layout().box;
      setOverflow(scrollable ? 'auto' : '');
    };
    const sized = () => {
      if (active) {
        const next = layout().box;
        if (sameBox(next, active.to)) { drawn = next; return; }
        const from = lerpBox(active.from, active.to, progressOf(active.frame));
        stop();
        if (Math.abs(next.width - from.width) > 0.5 || sameBox(next, from)) { drawn = next; setOverflow(scrollable ? 'auto' : ''); return; }
        move(from, next, measureContent());
        return;
      }
      const measured = layout(true);
      const next = measured.box;
      if (!drawn) { drawn = next; setOverflow(scrollable ? 'auto' : ''); return; }
      if (Math.abs(next.width - drawn.width) > 0.5 || sameBox(next, drawn)) { drawn = next; setOverflow(scrollable ? 'auto' : ''); return; }
      move(drawn, next, measured.content!);
    };
    place();
    const resize = sizeObserver(popup, sized);
    resize.observe(popup);
    view.addEventListener('resize', place);
    // Scrolling inside the card itself keeps where it was read; only the page around it moves the card away from its label.
    const follow = (event: Event) => { if (!popup.contains(event.target as Node)) place(); };
    at.addEventListener('scroll', follow, true);
    return () => { stop(); resize.disconnect(); view.removeEventListener('resize', place); at.removeEventListener('scroll', follow, true); };
  }, [at]);
  return createPortal(<div ref={card} data-badge-card onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} role="dialog" aria-label={name}
    className="fixed z-(--layer-popover) w-72 max-w-[calc(100vw-16px)] overflow-visible rounded-md border border-lit-line bg-raised p-3 text-sm text-ink shadow-float"
    style={{ left: 8, top: 8 }}>
    <div ref={inside} className="flow-root">
      <div data-badge-head className="flex items-center gap-1.5 text-xs text-muted">{header}</div>
      {children}<div className="mt-2 flex gap-2">{actions}</div>
    </div>
  </div>, anchor.current?.closest<HTMLElement>('[data-badge-card]') ?? at.body);
}
