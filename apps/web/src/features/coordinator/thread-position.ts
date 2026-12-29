import { useLayoutEffect, useRef } from 'react';
import { watchNearRows } from '@/features/reader/near-rows';
import { onReadingMove } from '@/features/reader/reading-move';
import { isDisclosureClosing, isDisclosureMoving, onFoldSettled } from '@/components/ui/disclosure';
import { glideReading, makeRoomForWords, reducedMotion, roomClosingOver } from '@/lib/motion';
import { firstRead } from '@/lib/keep-reading';
import { layoutTop } from '@/lib/reading-scroll';
import { sizeObserver } from '@/lib/surface';
import { useConversation } from './coordinator';
import { arrive, stand, type Opening } from './read-boundary';

/** An exchange whose reply is yet to come: at work, waiting its turn, or on its way. */
const AWAITING = ['queued', 'sending', 'running'].map(status => `[data-coordinator-turn=${status}]`).join(', ')
  + ', [data-coordinator-local]:not([data-coordinator-local=refused], [data-coordinator-local=cancelled])';
const rows = '[data-earlier], [data-coordinator-message]';
/** Space over the latest words at the opening target. */
const OVER_MESSAGE = 8;
/** How long after the person's own scroll (a wheel's or a flick's run-on included) the thread still counts as in hand. */
const IN_HAND_AFTER = 400;
/** Read short of the end by less than this, the end is what is read. */
const AT_END = 48;
/** What opens or folds something in the thread itself, rather than over it (a menu, a card of help). */
const TURNS = '[aria-expanded]:not([aria-haspopup])';
// Kept whole as what is read: their inside is drawn anew as words and steps come in.
const blocks = '[data-sent-message], [data-ask-answer] :is(p,li,h1,h2,h3,h4,pre,table,img), [data-coordinator-answer-meta], [data-turn-work-line], [data-run-log]';
type Position = { update: () => void; end: (smooth?: boolean) => void; retain: () => void; newWords: (words: HTMLElement) => void; back: (closing: HTMLElement) => number; jump: (target: HTMLElement, options: ScrollIntoViewOptions, past?: number) => void };
const positions = new WeakMap<HTMLElement, Position>();
const positionOf = (thread: HTMLElement) => {
  const area = thread.closest<HTMLElement>('[data-card-scroll]');
  return area ? positions.get(area) : undefined;
};
/** Opening or folding the displayed history requests the current place, rather than following its height change. */
export function keepThreadPosition(thread: HTMLElement) { positionOf(thread)?.retain(); }
/** A reply's `words` were replaced by others, rather than gone on from: whoever read on in them did not in these. */
export function newThreadWords(words: HTMLElement) { positionOf(words)?.newWords(words); }
/**
 * As something long in the thread closes (`DisclosureBody`'s `scrollBack`): with its start out of sight above, the
 * thread goes back to what was said there. Returns how far it went.
 */
export const backToSaid = (closing: HTMLElement) => positionOf(closing)?.back(closing) ?? 0;
/**
 * Every explicit send entrance, including resending an old failure, asks the same owner for the latest place; so does
 * the way down from reading back (ToLatest), which glides there (`smooth`).
 */
export function scrollThreadToEnd(thread: HTMLElement, smooth = false) { positionOf(thread)?.end(smooth); }
/**
 * Reply navigation is an explicit position request, even before its native smooth scroll has started. `past`: how much
 * a target still unfolding is yet to grow; placed at its end, it is placed as it will stand, and the thread lends up to
 * that much room under it to get there.
 */
export function scrollThreadTo(thread: HTMLElement, target: HTMLElement, options: ScrollIntoViewOptions, past = 0) {
  const owner = positionOf(thread);
  if (owner) owner.jump(target, options, past);
  else target.scrollIntoView(options);
}

/**
 * One owner for the shown conversation's position: an opening is placed at its first drawing, a send asks for the end,
 * and otherwise the visible block stays put (or the end follows growth). An opening starts at what was said last, or at
 * what its unread reply answers; when its own read brings a later exchange to open at, it glides on there unless the
 * person has moved. Growth does not take it to the end until the person moves. Neither a late GET nor an
 * image acquiring its height can restore an old position.
 */
export function useThreadPosition(body: HTMLElement, host: HTMLElement | null, active: boolean, surface: Window | boolean,
  local: readonly { id: string }[]) {
  const scope = useConversation(state => `${state.root}/${state.conversation?.id ?? ''}`);
  // One opening is placed for each exchange it opens at: any other snapshot or a history toggle does not place it again.
  const openingId = useConversation(state => state.opening?.id), openingAt = useConversation(state => state.opening?.latest);
  const localNow = useRef(local);
  localNow.current = local;
  const owner = useRef<Position | null>(null);
  useLayoutEffect(() => {
    const area = body.closest<HTMLElement>('[data-card-scroll]');
    if (!active || !area) return;
    let pending = true, following = false, stayOnQuestion = false;
    // What the opening was last placed at (targetOf), and whether where it stands is still the opening's to choose.
    let placedAt: string | null = null, placing = false;
    let localIds = new Set(localNow.current.map(turn => turn.id));
    let rememberedTop = area.scrollTop;
    let rememberedHeight = area.scrollHeight, rememberedRoom = area.clientHeight, rememberedWidth = area.clientWidth;
    // `short`: how much lower than `offset` the block is drawn, held at an end too near to keep it there.
    let anchor: { block: HTMLElement; offset: number; short?: number; text?: { range: Range; offset: number } } | null = null;
    const oldAnchoring = area.style.overflowAnchor, oldPadding = body.style.paddingBottom;
    let bottomRoom = 0, unfoldRoom = 0;
    // Where following stops (followStart), and where that was laid out when last noted: how far what came in above moved it.
    let followed: { start: HTMLElement; top: number } | null = null;
    // The exchange next to be replied to when last noted, and whether the person has read on in its words at work, past
    // their start, by their own move (a pane made shorter takes the start out of sight too): with other messages under
    // it, the end shows those instead.
    let next: HTMLElement | null = null, readingOn = false;
    // The messages in sight and where each was laid out when last noted: what moves between them is drawn from there (carry).
    let seen: { row: HTMLElement; top: number }[] = [];
    const releaseRoom = () => { bottomRoom = 0; unfoldRoom = 0; body.style.paddingBottom = oldPadding; };
    // Room lent for a jump to what is still unfolding (jump's `past`, never more) is taken back as far as it is out of
    // view, as what grows into it no longer needs it, and whatever is left once nothing unfolds any more (it opened
    // less far, or folded again), gliding down as far as the thread then shortens. Room kept for history opened above
    // stays until it is released.
    const setRoom = (room: number) => { bottomRoom = room; body.style.paddingBottom = room > 0 ? `${room}px` : oldPadding; };
    const takeBackRoom = () => {
      if (unfoldRoom <= 0) return;
      const give = Math.min(unfoldRoom, Math.floor(area.scrollHeight - area.scrollTop - area.clientHeight));
      if (give <= 0) return;
      unfoldRoom -= give; setRoom(bottomRoom - give);
    };
    const unfolding = () => isDisclosureMoving(body);
    const stopFolds = onFoldSettled(body, () => {
      // The fold has drawn all it moved: what is drawn next goes from where that left things, not from before it.
      seen = inSight();
      if (followed) followed.top = settledTop(followed.start);
      if (unfoldRoom <= 0 || unfolding()) return;
      const from = area.scrollTop;
      setRoom(bottomRoom - unfoldRoom); unfoldRoom = 0;
      glideReading(body, area.scrollTop - from, 'in-out');
      note();
    });
    area.style.overflowAnchor = 'none';
    const topIn = (element: HTMLElement) => layoutTop(element) - layoutTop(area);
    // How far a drawn point is below the area's drawn top, in layout pixels: the area may be drawn scaled while it comes in.
    const below = (drawnTop: number) => { const box = area.getBoundingClientRect(); return (drawnTop - box.top) * (box.height ? area.offsetHeight / box.height : 1); };
    // Anchors use layout positions. A newly inserted row may still be animating above the retained words;
    // its entrance transform must not become a reason to scroll those words on the next acknowledgement.
    const at = (element: HTMLElement) => topIn(element) - area.scrollTop;
    const textAt = (range: Range, block: HTMLElement) => at(block) + below(range.getBoundingClientRect().top) - below(block.getBoundingClientRect().top);
    const headHeight = () => area.querySelector<HTMLElement>('[data-coordinator-panel-head]')?.offsetHeight ?? 0;
    // How far the thread reaches as laid out: a glide draws it moved (glideReading), which the browser counts in its
    // scrollHeight while it lasts, and must not be taken for the thread having grown.
    const extent = () => Math.max(area.clientHeight, topIn(body) + body.offsetHeight);
    const atEnd = () => extent() - area.clientHeight - area.scrollTop < AT_END;
    // Whether what is read is short of the end, for the way down (ToLatest) to read.
    // Closing never takes the reading from the end: what it leaves past the new end is scrolled back as it goes.
    const markAway = () => area.toggleAttribute('data-thread-away', !atEnd() && (area.hasAttribute('data-thread-away') || !isDisclosureClosing(body)));
    // The person's hand on the reading: a finger or a mouse button held on it, or a scroll of theirs a moment ago.
    // Meanwhile growth at the end is not followed (owed), so nothing moves under the hand; once let go, it is followed.
    let holding = false, movedAt = -Infinity, later = 0, owed = false;
    // A move of the person's back up the thread leaves the end, and what was owed to it with it; a move on down (a
    // wheel's or a flick's run-on toward the end) keeps it owed.
    const forgoIfUp = (up: boolean) => { if (up) owed = false; else if (owed) settleLater(); };
    const view = area.ownerDocument.defaultView ?? window;
    const inHand = () => holding || performance.now() - movedAt < IN_HAND_AFTER;
    const settleLater = () => { view.clearTimeout(later); later = view.setTimeout(() => settle(), IN_HAND_AFTER); };
    const hold = (event: Event) => { if (!(event instanceof PointerEvent) || event.pointerType === 'mouse') holding = true; };
    const letGo = (event: Event) => {
      // A finger's pointer is cancelled once the browser scrolls under it; the finger is still there until it lifts.
      if (!holding || (event.type === 'pointercancel' && (event as PointerEvent).pointerType !== 'mouse')) return;
      // Only the window's own blur: a control in it losing the focus (as a press moves it) is no letting go.
      if (event.type === 'blur' && event.target !== view) return;
      holding = false; settleLater();
    };
    // The browser holds the reading at the end when what is below shrinks under it: that is not the reader's move, so
    // where it was read (and whether it followed the end) stays, and grown back, the same line is read where it was.
    // The end is the laid-out one: what is under may already be drawn moved from where it stood (makeRoomForWords).
    const held = () => { const end = extent() - area.clientHeight; return rememberedTop > end + 0.5 && area.scrollTop > end - 1 && area.scrollTop < rememberedTop; };
    const movedByReader = () => area.scrollTop !== rememberedTop && !held();
    // Held there, only where it stands is new; what is read and whether it follows are kept.
    const noteHeld = () => { rememberedTop = area.scrollTop; seen = inSight(); rememberedHeight = extent(); rememberedRoom = area.clientHeight; rememberedWidth = area.clientWidth; markAway(); };
    // What was said last in a row, or in the thread. An opening puts it at the top.
    const saidIn = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>('[data-coordinator-said]')].at(-1) ?? row;
    const exchanges = () => [...body.querySelectorAll<HTMLElement>('[data-coordinator-turn], [data-coordinator-local]')];
    const lastSaid = () => { const last = exchanges().at(-1); return last && saidIn(last); };
    // Where it will stand once the line of work that left over a reply has closed up: gone to at once, what moves goes one way.
    const settledTop = (element: HTMLElement) => topIn(element) - roomClosingOver(element.closest<HTMLElement>('[data-coordinator-reply]'));
    const atTop = (element: HTMLElement) => settledTop(element) - headHeight() - OVER_MESSAGE;
    // Following the end goes with one exchange: the next to be replied to, whatever waits under it, or else the last. It
    // goes no further than the start of its reply, so one that comes in long is read from its first line; until that has
    // any words, no further than what was said.
    const wordsIn = (row: HTMLElement) => row.querySelector<HTMLElement>('[data-coordinator-reply-words]');
    const followStart = () => {
      const row = next && body.contains(next) ? next : body.querySelector<HTMLElement>(AWAITING) ?? exchanges().at(-1);
      return row && (wordsIn(row) ?? saidIn(row));
    };
    // Its reply has come: the reading is taken to the start of it, back up from the messages under it too.
    const replyCame = () => following && !readingOn && !!next && body.contains(next) && !next.matches(AWAITING) && !!wordsIn(next);
    const followTop = () => { const start = followStart(), end = extent() - area.clientHeight; return start ? Math.min(end, atTop(start)) : end; };
    // Until a reply comes, following only goes on toward the end: a reader already past where it stops (reading on in
    // the words at work) keeps what they read, and what comes appears under it.
    const pastFollow = () => followTop() < area.scrollTop - 1;
    // Where it stands, as of now: cheap, read on every settle. `by`: the reader's own move, or a reply gone to while the
    // room over it still closes, which is followed until it has.
    const note = (by?: 'reader' | 'arrival') => {
      takeBackRoom();
      rememberedTop = area.scrollTop;
      rememberedHeight = extent(); rememberedRoom = area.clientHeight; rememberedWidth = area.clientWidth;
      // What is owed to the end keeps it followed: the growth it waits for took it further than "at the end".
      following = !stayOnQuestion && (atEnd() || owed || by === 'arrival');
      markAway();
      // A reply owed to the end has yet to be gone to.
      if (!owed && by !== 'arrival') {
        const before = next;
        next = body.querySelector<HTMLElement>(AWAITING);
        readingOn = (by === 'reader' || readingOn && next === before) && following && !!next && !!wordsIn(next) && exchanges().at(-1) === next && pastFollow();
      }
      const start = following ? followStart() : undefined;
      followed = start ? { start, top: settledTop(start) } : null;
      seen = inSight();
    };
    // Thread rows do not overlap: the first one reaching past `edge` is found without measuring all earlier opened history.
    const firstPast = (candidates: NodeListOf<HTMLElement>, edge: number) => {
      let low = 0, high = candidates.length;
      while (low < high) {
        const middle = (low + high) >>> 1, row = candidates[middle]!;
        if (topIn(row) + row.offsetHeight <= edge) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    const messages = () => body.querySelectorAll<HTMLElement>('[data-coordinator-message]');
    const inSight = () => {
      const candidates = messages(), found: typeof seen = [], foot = area.scrollTop + area.clientHeight;
      for (let index = firstPast(candidates, area.scrollTop); index < candidates.length; index++) {
        const row = candidates[index]!, top = topIn(row);
        if (top >= foot) break;
        found.push({ row, top });
      }
      return found;
    };
    // A message that grew or shrank in sight, with others under it (sent while it was at work): those go from where they
    // stood to their place, and it shows as far as they have made room. Returns how far the first in sight was moved, which
    // is how far all that is drawn was: the rest is a glide's to draw.
    const carry = () => {
      const still = seen.filter(({ row }) => body.contains(row)).map(({ row, top }) => ({ row, by: topIn(row) - top })), first = still[0];
      if (!first) return null;
      const from = still.findIndex(({ by }) => Math.abs(by - first.by) >= 1), over = still[from - 1], under = still[from];
      if (over && under && under.row.previousElementSibling === over.row) makeRoomForWords(over.row, still.slice(from).map(({ row }) => row), first.by - under.by);
      return first.by;
    };
    // Where it stands and what is read at its top. Following the end, nothing there is kept (the end is), so the words
    // in sight are looked for only when the reading stands somewhere else: a pane sized by the hand settles each frame.
    const remember = (by?: 'reader' | 'arrival') => {
      note(by);
      anchor = null;
      // Following, the words in sight are kept only when the reading is already past where following stops.
      if (!pending && (!following || pastFollow())) findAnchor();
    };
    const findAnchor = () => {
      const edge = area.scrollTop + headHeight();
      const candidates = messages(), row = candidates[firstPast(candidates, edge)];
      if (!row) return;
      // What is first in sight, whatever it is: anything passed over would leave something further down to be kept in
      // place, and what grows between the two would push what is read out of sight. The edge is taken to where the row
      // is drawn, which a glide moves from where it is laid out.
      const block = firstRead(row, row.getBoundingClientRect().top + edge - topIn(row), blocks) ?? row;
      anchor = { block, offset: at(block) };
      // A tall paragraph can contain an inline image above the line in sight. Remember the actual text there too.
      const box = area.getBoundingClientRect(), line = block.getBoundingClientRect();
      const range = area.ownerDocument.caretRangeFromPoint?.(Math.max(box.left + 40, line.left + 4), box.top + headHeight() + 12);
      if (range && range.startContainer.nodeType === Node.TEXT_NODE && block.contains(range.startContainer)) {
        range.setEnd(range.startContainer, Math.min(range.startOffset + 1, range.startContainer.textContent?.length ?? 0));
        const rect = range.getBoundingClientRect();
        if (rect.height > 0 && rect.top >= box.top + headHeight() && rect.bottom <= box.bottom)
          anchor.text = { range, offset: textAt(range, block) };
      }
    };
    const settle = () => {
      if (pending) return;
      // Explicit reply jumps, focus, and native scrolling can precede their scroll event. They choose a new anchor.
      if (movedByReader()) { forgoIfUp(area.scrollTop < rememberedTop); remember('reader'); return; }
      // The opening's own read brought a later exchange to open at, and it is drawn now.
      const { opening } = useConversation.getState();
      if (placing && opening && targetOf(opening) !== placedAt && rowOf(opening.latest)) { place(opening); return; }
      // A pane made shorter (the input grown under it, the keyboard up) is cut from its foot: with the end in sight, the
      // line at the foot stays there, whatever is otherwise held at the top.
      const cut = rememberedRoom - area.clientHeight, came = replyCame();
      if (cut > 0 && !came && rememberedHeight - rememberedTop - rememberedRoom < AT_END) {
        area.scrollTop = rememberedTop + cut;
        remember();
        return;
      }
      const sized = extent() !== rememberedHeight || area.clientHeight !== rememberedRoom;
      const resized = area.clientHeight !== rememberedRoom || area.clientWidth !== rememberedWidth;
      const moved = resized || unfolding() ? null : carry();
      // Following the end with nothing kept, a thread as long as before (one shorter than its pane always is) has nowhere to go.
      if (following && !anchor && !sized && !owed && !came) { note(); return; }
      // A disclosure moving in the thread (a turn's work, pressed by the person) is not new words to follow: what is read
      // stays where it is while it moves; still at the end once it has, the end is followed again.
      const follows = following && !unfolding() && (came || (sized || owed) && !(anchor && pastFollow()));
      // Read from where it was last noted: what shrank under the end, the browser has already pulled it back by.
      const above = followed && body.contains(followed.start) ? settledTop(followed.start) - followed.top : 0, kept = rememberedTop + above;
      const grown = came || extent() - rememberedHeight - above > 0 || resized || owed;
      // In the person's hand, what grew is owed rather than followed: what they read stays where it is, and the end is
      // followed once they let go.
      const waits = follows && grown && !resized && inHand();
      if (follows) { owed = waits; if (waits) settleLater(); }
      if (follows && !(waits && anchor)) {
        // What came in or went above the followed words (older history read in, an image above taking its height, the
        // line of a reply at work) moved them: the reading goes as far, so they stand where they were. Only what grew
        // under them, or a new size of the pane, is followed. Until a reply comes that only goes on toward the end, never
        // back; what it follows comes into sight by gliding there, as far as it moved on screen. A new size of the pane
        // (a hand on any of its edges, the pane gliding to its largest), and the words wrapping anew in a new width,
        // come on every frame and are drawn as they go: they are followed at once, without a glide, since a glide
        // started on each frame draws the words where they were and they shake under the edge.
        // Gone to already, a reply is not gone to again for the pixel its place is rounded by as the room over it closes.
        const start = followTop(), there = came && Math.abs(start - rememberedTop) <= 1;
        area.scrollTop = waits || !grown ? kept : there ? rememberedTop : came ? start : Math.max(kept, start);
        if (!resized) glideReading(body, area.scrollTop - rememberedTop - (moved ?? above));
        if (came && !waits && followed && roomClosingOver(followed.start.closest('[data-coordinator-reply]')) > 0) { remember('arrival'); return; }
      }
      else if (anchor && body.contains(anchor.block)) {
        const text = anchor.text;
        const shift = text && text.range.startContainer.nodeType === Node.TEXT_NODE && body.contains(text.range.startContainer)
          ? textAt(text.range, anchor.block) - text.offset : at(anchor.block) - anchor.offset;
        const wanted = area.scrollTop + shift;
        if (shift !== 0) area.scrollTop = wanted;
        // What the end lets go of, or gives back, moves on screen: it glides there, unless a pane or a disclosure is
        // drawing that movement itself.
        const short = Math.max(0, wanted - area.scrollTop);
        if (area.clientHeight === rememberedRoom && !unfolding()) glideReading(body, (anchor.short ?? 0) - short);
        anchor.short = short;
        // Kept where it was, the same words are still at the top: only where it stands is new (and where their block
        // now is, should the words be lost later). Held short of that (the
        // area could not scroll so far), what is at its top is looked for again.
        if (Math.abs(area.scrollTop - wanted) < 1) { anchor.offset = at(anchor.block); note(); if (!following) return; }
        // Held short of it at the end, the words stay what is read, to be read where they were once there is room.
        else if (wanted > area.scrollTop && area.scrollTop > extent() - area.clientHeight - 1) { noteHeld(); return; }
      }
      remember();
    };
    const changeOpening = (change: (taken: Opening) => Opening) =>
      useConversation.setState(state => { const opening = state.opening && change(state.opening); return opening === state.opening ? state : { opening }; });
    const leaveQuestion = () => {
      stayOnQuestion = false; placing = false;
      changeOpening(stand);
    };
    const takeOver = (down = false) => {
      pending = false; leaveQuestion(); forgoIfUp(!down);
      remember(movedByReader() ? 'reader' : undefined);
    };
    // A reply jump or scrollbar can choose a position before the browser delivers its scroll event.
    const takeOverIfMoved = () => { if (pending && movedByReader()) takeOver(); };
    const end = (smooth = false) => {
      releaseRoom();
      takeOver();
      area.scrollTo({ top: area.scrollHeight, behavior: smooth && !reducedMotion() ? 'smooth' : 'instant' });
      remember('reader');
    };
    const rowOf = (id: string | null) => id === null ? null : body.querySelector<HTMLElement>(`[data-coordinator-message="${CSS.escape(id)}"]`);
    const isReply = ({ latest, replies }: Opening) => latest !== null && replies.includes(latest);
    // An exchange is gone on to once more when its reply comes: with a request waiting, the end was shown until then.
    const targetOf = (opening: Opening) => isReply(opening) ? `reply ${opening.latest}` : opening.latest;
    /** Once no glide is on its way there, the thread has come to the message whose reply it opened at, unless the person has moved. */
    const arrived = () => {
      const glide = body.getAnimations?.().find(each => each.id === 'reading-glide');
      if (glide) { void glide.finished.then(arrived, arrived); return; }
      const { opening } = useConversation.getState(), row = placing && opening && isReply(opening) ? rowOf(opening.latest) : null;
      const message = row && saidIn(row).querySelector<HTMLElement>('[data-coordinator-origin]')?.dataset.coordinatorOrigin;
      if (message) changeOpening(taken => arrive(taken, message));
    };
    const place = (opening: Opening) => {
      const row = rowOf(opening.latest), replied = row && isReply(opening) ? saidIn(row) : null, said = replied ?? lastSaid(), from = area.scrollTop;
      // As far as it goes: a last exchange too short to reach the top stops at the thread's end, with no room added.
      if (!replied && body.querySelector('[data-coordinator-waiting]')) {
        stayOnQuestion = false;
        area.scrollTo({ top: area.scrollHeight });
      } else if (said) {
        stayOnQuestion = true;
        area.scrollTo({ top: atTop(said) });
      } else area.scrollTo({ top: 0 });
      // Only from an exchange already shown: the first one stands where it is.
      if (placedAt !== null) glideReading(body, area.scrollTop - from, 'in-out');
      placedAt = row ? targetOf(opening) : null; placing = true;
      remember();
      arrived();
    };
    const update = () => {
      const state = useConversation.getState();
      const nextLocalIds = new Set(localNow.current.map(turn => turn.id));
      // A send chooses the latest row from its first drawing, including the optional transport grace period.
      const sentHere = [...nextLocalIds].some(id => !localIds.has(id));
      localIds = nextLocalIds;
      takeOverIfMoved();
      if (sentHere) {
        end();
      } else if (pending && state.opening) {
        pending = false;
        place(state.opening);
      } else settle();
    };
    const scrolled = () => {
      takeOverIfMoved();
      // Its own keeping (settle, end) has already remembered where it put the reading. The browser's hold is not a move but
      // a new layout, whose size may be yet to be reported: settle takes both together. Noted here alone, a pane made
      // taller would look settled, and the words held at its end would glide there though the pane has drawn them there.
      if (!movedByReader()) { if (held()) settle(); return; }
      // A scrollbar moves no reading-move event: having left the question, the end follows growth again.
      movedAt = performance.now(); forgoIfUp(area.scrollTop < rememberedTop);
      leaveQuestion();
      remember('reader');
    };
    const stopMove = onReadingMove(area, event => {
      if (event.type === 'wheel') movedAt = performance.now();
      takeOver(event instanceof WheelEvent && event.deltaY > 0);
    });
    // Let go outside the window (or the window left), the hand is gone too; so is a press that opened the context menu,
    // whose release never comes.
    const handEvents = [['pointerup', letGo], ['pointercancel', letGo], ['touchend', letGo], ['touchcancel', letGo], ['blur', letGo],
      ['contextmenu', letGo]] as const;
    area.addEventListener('pointerdown', hold, { capture: true, passive: true });
    area.addEventListener('touchstart', hold, { capture: true, passive: true });
    for (const [type, listener] of handEvents) view.addEventListener(type, listener, { capture: true, passive: true });
    area.addEventListener('scroll', scrolled, { passive: true });
    const sizes = sizeObserver(area, settle);
    // The rows and blocks whose size is watched, kept by what each change puts in or takes out: the thread is long, and
    // it changes with every word that comes in.
    const watched = new Set<Element>();
    const measured = `${rows}, ${blocks}, [data-coordinator-reply]`;
    // By its border box: the room closing at a reply's top (closeRoomOver) moves what is read in it, and nothing else tells of it.
    const watch = (element: Element) => { if (!watched.has(element)) { watched.add(element); sizes.observe(element, { box: 'border-box' }); } };
    const watchIn = (node: Element) => { if (node.matches(measured)) watch(node); node.querySelectorAll(measured).forEach(watch); };
    // By what is watched, not by the selector: out of the thread, an element no longer matches what it matched in it.
    const unwatch = (element: Element) => { if (watched.delete(element)) sizes.unobserve(element); };
    const changes = new MutationObserver(records => {
      for (const { removedNodes, addedNodes } of records) {
        // A node moved within the thread is taken out and put back: it stays watched.
        for (const node of removedNodes) if (node instanceof Element && !node.isConnected) { unwatch(node); node.querySelectorAll('*').forEach(unwatch); }
        for (const node of addedNodes) if (node instanceof Element && node.isConnected) watchIn(node);
      }
      settle();
    });
    changes.observe(body, { childList: true, subtree: true, characterData: true });
    sizes.observe(area); sizes.observe(body);
    watchIn(body);
    // What is read stays where it is, rather than the end being followed.
    const stay = () => { takeOver(); following = false; if (!anchor) findAnchor(); };
    // A press that opens or folds something in the thread is the person's own move, as a scroll is.
    const turned = ({ target }: Event) => { if (target instanceof Element && target.closest(TURNS)) stay(); };
    body.addEventListener('click', turned, { capture: true, passive: true });
    const controller: Position = { update, end, retain: () => {
      // A short thread already has blank space below it. Keep that space scrollable when history is inserted above;
      // otherwise the browser clamps the requested position before the old message can stay at its original height.
      const room = area.clientHeight - below(body.getBoundingClientRect().bottom);
      if (room > 0) { bottomRoom += room; body.style.paddingBottom = `${bottomRoom}px`; }
      stay();
    }, newWords: words => { if (next && wordsIn(next) === words) readingOn = false; }, back: closing => {
      if (at(closing) >= headHeight()) return 0;
      const from = area.scrollTop;
      area.scrollTop = atTop(closing.closest<HTMLElement>('[data-coordinator-said]') ?? closing);
      remember();
      following = false; if (!anchor) findAnchor();
      return from - area.scrollTop;
    }, jump: (target, options, past = 0) => {
      takeOver();
      const from = area.scrollTop;
      if (options.behavior === 'smooth' || (options.block !== 'start' && options.block !== 'end')) target.scrollIntoView(options);
      else {
        // Placed by hand at its laid-out place (not where a glide draws it), at the height it is unfolding to (`past`).
        // What the thread cannot scroll to yet is lent as room under it, up to what unfolds (takeBackRoom); past that
        // it goes as far as it can, as a last exchange too short to reach the top stops at the thread's end.
        const margin = Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
        const want = Math.max(0, options.block === 'start' ? topIn(target) - margin : topIn(target) + target.offsetHeight + past - area.clientHeight);
        const lend = Math.min(past, Math.max(0, want - (area.scrollHeight - area.clientHeight)));
        if (lend > 0) { unfoldRoom += lend; setRoom(bottomRoom + lend); }
        area.scrollTop = want;
      }
      // Not asked to scroll smoothly, it still comes into sight by gliding there, on a disclosure's curve: what unfolds
      // under the target as it goes (a turn's steps) and what is under that then move as one.
      if (options.behavior !== 'smooth') glideReading(body, area.scrollTop - from, 'in-out');
      remember();
      // Kept where it jumped, not at the end: what is read there is what it keeps.
      following = false; if (!anchor) findAnchor();
    } };
    owner.current = controller;
    positions.set(area, controller);
    // Messages out of sight are skipped by the browser once drawn (reader.css); started here, where what they scroll in
    // is known.
    const near = watchNearRows(body, area);
    update();
    return () => {
      owner.current = null; placing = false;
      positions.delete(area);
      stopMove(); changes.disconnect(); sizes.disconnect(); area.removeEventListener('scroll', scrolled); body.removeEventListener('click', turned, true);
      area.removeEventListener('pointerdown', hold, true); area.removeEventListener('touchstart', hold, true);
      for (const [type, listener] of handEvents) view.removeEventListener(type, listener, true);
      view.clearTimeout(later);
      area.style.overflowAnchor = oldAnchoring; area.removeAttribute('data-thread-away');
      stopFolds();
      near?.stop();
      releaseRoom();
    };
  }, [body, host, active, surface, openingId, scope]);
  // DOM and size observers own content movement. Parent geometry commits do not move the thread.
  useLayoutEffect(() => { owner.current?.update(); }, [body, host, active, surface, scope, local, openingId, openingAt]);
}
